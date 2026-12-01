import {
    App,
    MarkdownView,
    Notice,
    TFile,
    WorkspaceLeaf,
    moment,
    normalizePath,
} from "obsidian";
import { AssistantDotModule, focusMainObsidianWindow } from "../assistantDot/assistantDot";
import { safeNoteTitle } from "../../utils/vaultPaths";
import type { DotActivityState, DotQueueItem } from "../assistantDot/types";
import { TranscribePipelineRunner } from "./pipeline";
import { TranscriptReviewView } from "./reviewView";
import type { TranscribeSettings } from "./settings";
import {
    CachedTranscriptPayload,
    TranscribeJob,
    VIEW_TYPE_TRANSCRIPT_REVIEW,
} from "./types";

interface TranscribePluginApi {
    app: App;
    settings: {
        transcribe: TranscribeSettings;
    };
    registerView: (type: string, creator: (leaf: WorkspaceLeaf) => TranscriptReviewView) => void;
    addCommand: (command: { id: string; name: string; callback: () => void }) => unknown;
    registerEvent: (eventRef: unknown) => void;
    assistantDot?: AssistantDotModule;
}

const MAX_HISTORY_JOBS = 50;
const MAX_ACTIVE_QUEUED_JOBS = 5;
const SUBMIT_COOLDOWN_MS = 2000;
const RETRY_COOLDOWN_MS = 3000;
const CACHE_FOLDER = ".obsidian/transcripts-cache";

/**
 * Normalizes video URLs (especially YouTube watch/youtu.be/shorts variants)
 * so cached transcripts match even when tracking params differ.
 */
function normalizeVideoUrl(rawUrl: string): string {
    const trimmed = rawUrl.trim();
    try {
        const u = new URL(trimmed);
        const host = u.hostname.toLowerCase().replace(/^www\./, "");
        if (host === "youtu.be") {
            const vid = u.pathname.replace(/^\/+/, "").split("/")[0];
            if (vid) {
                return `youtube:${vid}`;
            }
        }
        if (host === "youtube.com" || host === "m.youtube.com") {
            const v = u.searchParams.get("v");
            if (v) {
                return `youtube:${v}`;
            }
            const shortsMatch = u.pathname.match(/^\/(?:shorts|embed|live)\/([^/?#]+)/);
            if (shortsMatch?.[1]) {
                return `youtube:${shortsMatch[1]}`;
            }
        }
        // Strip common tracking query params for generic URLs.
        ["si", "feature", "pp", "utm_source", "utm_medium", "utm_campaign"].forEach((k) =>
            u.searchParams.delete(k),
        );
        return u.toString().replace(/\/+$/, "").toLowerCase();
    } catch {
        return trimmed.toLowerCase();
    }
}

export class TranscribeModule {
    private readonly plugin: TranscribePluginApi;
    private readonly runner = new TranscribePipelineRunner();
    private readonly jobs: TranscribeJob[] = [];
    private readonly pairedLeavesByNotePath = new Map<string, WorkspaceLeaf>();
    private readonly inflightUrlKeys = new Set<string>();
    private readonly lastRetryAtByJobId = new Map<string, number>();
    private lastSubmitAt = 0;
    private isWorkerRunning = false;

    constructor(plugin: TranscribePluginApi) {
        this.plugin = plugin;
    }

    register(): void {
        this.plugin.registerView(
            VIEW_TYPE_TRANSCRIPT_REVIEW,
            (leaf) =>
                new TranscriptReviewView(leaf, {
                    getPairedNoteLeaf: (notePath) => this.resolvePairedNoteLeaf(notePath),
                    onPurgeJob: (jobId, cachePath) => this.purgeJobCache(jobId, cachePath),
                }),
        );

        this.plugin.addCommand({
            id: "wop-transcribe-open-latest",
            name: "Transcribe: Open latest ready transcript review",
            callback: () => {
                const latestReady = this.jobs.find((j) => j.status === "ready");
                if (!latestReady) {
                    new Notice("No completed transcripts ready for review.");
                    return;
                }
                void this.openDualPaneReview(latestReady.id);
            },
        });

        this.plugin.addCommand({
            id: "wop-transcribe-retry-failed",
            name: "Transcribe: Retry latest failed job",
            callback: () => {
                const failed = this.jobs.find((j) => j.status === "error");
                if (!failed) {
                    new Notice("No failed transcribe jobs to retry.");
                    return;
                }
                this.retryJob(failed.id);
            },
        });

        this.plugin.addCommand({
            id: "wop-transcribe-reopen-for-note",
            name: "Transcribe: Reopen cached transcript for active note",
            callback: () => {
                const active = this.plugin.app.workspace.getActiveFile();
                if (!active) {
                    new Notice("Open a synthesis note first.");
                    return;
                }
                void this.reopenCachedTranscriptForNote(active, true);
            },
        });

        this.plugin.registerEvent(
            this.plugin.app.workspace.on("file-open", (file) => {
                if (!file || !this.plugin.settings.transcribe.enabled || !this.plugin.settings.transcribe.autoReopenCachedTranscript) {
                    return;
                }
                void this.reopenCachedTranscriptForNote(file, false);
            }),
        );

        this.plugin.assistantDot?.registerMode({
            id: "transcribe",
            label: "Transcribe",
            icon: "◎",
            order: 20,
            panel: {
                inputPlaceholder: "Paste video URL...",
                submitLabel: "Transcribe",
                emptyListText: "No recent transcripts in this session.",
                onSubmit: (url) => this.enqueueUrl(url),
                onItemClick: (jobId) => this.openDualPaneReview(jobId),
                onItemRetry: (jobId) => this.retryJob(jobId),
            },
        });

        this.syncDotActivity();
        this.plugin.app.workspace.onLayoutReady(() => {
            void this.loadCachedHistoryOnStartup();
        });
    }

    destroy(): void {
        void this.runner.killAll();
        this.plugin.assistantDot?.unregisterMode("transcribe");
        this.plugin.app.workspace.detachLeavesOfType(VIEW_TYPE_TRANSCRIPT_REVIEW);
        this.pairedLeavesByNotePath.clear();
    }

    enqueueUrl(rawUrl: string): void {
        const url = rawUrl.trim();
        if (!url) {
            return;
        }
        if (!this.plugin.settings.transcribe.enabled) {
            new Notice("Transcribe module is disabled in WOP settings.");
            return;
        }
        if (!/^https?:\/\//i.test(url)) {
            new Notice("Please enter a valid http(s) video URL.");
            return;
        }

        const now = Date.now();
        if (now - this.lastSubmitAt < SUBMIT_COOLDOWN_MS) {
            new Notice("Please wait a moment before submitting another URL.");
            return;
        }
        this.lastSubmitAt = now;

        const targetKey = normalizeVideoUrl(url);
        if (this.inflightUrlKeys.has(targetKey)) {
            new Notice("This URL is already queued or running.");
            return;
        }

        const alreadyActive = this.jobs.find(
            (j) =>
                normalizeVideoUrl(j.url) === targetKey &&
                (j.status === "queued" ||
                    j.status === "downloading" ||
                    j.status === "transcribing" ||
                    j.status === "highlighting"),
        );
        if (alreadyActive) {
            new Notice(`Already in progress: ${alreadyActive.title}`);
            return;
        }

        this.inflightUrlKeys.add(targetKey);
        void this.enqueueOrReuseCache(url, targetKey).finally(() => {
            this.inflightUrlKeys.delete(targetKey);
        });
    }

    retryJob(jobId: string): void {
        const job = this.jobs.find((j) => j.id === jobId);
        if (!job) {
            return;
        }
        if (
            job.status === "queued" ||
            job.status === "downloading" ||
            job.status === "transcribing" ||
            job.status === "highlighting"
        ) {
            new Notice("This job is already queued or running.");
            return;
        }

        const now = Date.now();
        const lastRetry = this.lastRetryAtByJobId.get(jobId) ?? 0;
        if (now - lastRetry < RETRY_COOLDOWN_MS) {
            new Notice("Please wait a moment before retrying again.");
            return;
        }
        this.lastRetryAtByJobId.set(jobId, now);

        job.status = "queued";
        job.progress = 0;
        job.errorMessage = undefined;
        job.timestamp = now;
        job.isSession = true;
        this.syncDotActivity("Retrying...");
        new Notice(`Retrying: ${job.title}`);
        void this.processQueue();
    }

    private async enqueueOrReuseCache(url: string, targetKey: string): Promise<void> {
        // 1. Check active session list first.
        const existingInSession = this.jobs.find(
            (j) => normalizeVideoUrl(j.url) === targetKey && j.status === "ready",
        );
        if (existingInSession) {
            existingInSession.unread = true;
            existingInSession.isSession = true;
            existingInSession.timestamp = Date.now();
            this.syncDotActivity("Cached");
            new Notice(`Reused cached transcript: ${existingInSession.title}`);
            return;
        }

        // 2. Scan disk cache (.obsidian/transcripts-cache/*.json) for matching URL.
        const diskMatch = await this.findCachedTranscriptByUrl(targetKey);
        if (diskMatch) {
            const restoredJob: TranscribeJob = {
                id: diskMatch.payload.jobId || `cached-${Date.now().toString(36)}`,
                url: diskMatch.payload.url || url,
                title: diskMatch.payload.title || url,
                status: "ready",
                progress: 100,
                timestamp: Date.now(),
                cachePath: diskMatch.cachePath,
                unread: true,
                isSession: true,
            };
            this.jobs.unshift(restoredJob);
            if (this.jobs.length > MAX_HISTORY_JOBS) {
                this.jobs.length = MAX_HISTORY_JOBS;
            }
            this.syncDotActivity("Cached");
            new Notice(`Loaded cached transcript: ${restoredJob.title}`);
            return;
        }

        // 3. Enforce max active queue size before starting a new download/GPU job.
        const activeCount = this.jobs.filter(
            (j) =>
                j.status === "queued" ||
                j.status === "downloading" ||
                j.status === "transcribing" ||
                j.status === "highlighting",
        ).length;
        if (activeCount >= MAX_ACTIVE_QUEUED_JOBS) {
            new Notice(`Transcribe queue is full (${MAX_ACTIVE_QUEUED_JOBS} active jobs). Wait for one to finish.`);
            return;
        }

        // 4. No cache hit — queue fresh transcription run.
        const id = `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const cachePath = normalizePath(`${CACHE_FOLDER}/${id}.json`);

        const job: TranscribeJob = {
            id,
            url,
            title: url.replace(/^https?:\/\//i, "").slice(0, 56),
            status: "queued",
            progress: 0,
            timestamp: Date.now(),
            cachePath,
            unread: false,
            isSession: true,
        };

        this.jobs.unshift(job);
        if (this.jobs.length > MAX_HISTORY_JOBS) {
            this.jobs.length = MAX_HISTORY_JOBS;
        }

        this.syncDotActivity();
        void this.processQueue();
    }

    private async loadCachedHistoryOnStartup(): Promise<void> {
        const adapter = this.plugin.app.vault.adapter;
        if (!(await adapter.exists(CACHE_FOLDER))) {
            return;
        }

        try {
            const listing = await adapter.list(CACHE_FOLDER);
            const loaded: TranscribeJob[] = [];
            const existingCachePaths = new Set(this.jobs.map((j) => j.cachePath));

            for (const filePath of listing.files) {
                if (!filePath.endsWith(".json") || existingCachePaths.has(filePath)) {
                    continue;
                }
                try {
                    const raw = await adapter.read(filePath);
                    const payload = JSON.parse(raw) as CachedTranscriptPayload;
                    if (!payload?.url && !payload?.title) {
                        continue;
                    }
                    loaded.push({
                        id: payload.jobId || `hist-${filePath}`,
                        url: payload.url || "",
                        title: payload.title || payload.url || "Transcript",
                        status: "ready",
                        progress: 100,
                        timestamp: Number(payload.createdAt) || Date.now(),
                        cachePath: filePath,
                        unread: false,
                        isSession: false,
                    });
                } catch {
                    // Skip unreadable cache files.
                }
            }

            if (loaded.length === 0) {
                return;
            }

            loaded.sort((a, b) => b.timestamp - a.timestamp);
            for (const item of loaded) {
                if (this.jobs.length >= MAX_HISTORY_JOBS) {
                    break;
                }
                this.jobs.push(item);
            }
            this.syncDotActivity();
        } catch {
            // Ignore cache directory scan errors on startup.
        }
    }

    private async findCachedTranscriptByUrl(
        normalizedUrl: string,
    ): Promise<{ cachePath: string; payload: CachedTranscriptPayload } | null> {
        const adapter = this.plugin.app.vault.adapter;
        if (!(await adapter.exists(CACHE_FOLDER))) {
            return null;
        }

        try {
            const listing = await adapter.list(CACHE_FOLDER);
            for (const filePath of listing.files) {
                if (!filePath.endsWith(".json")) {
                    continue;
                }
                try {
                    const raw = await adapter.read(filePath);
                    const payload = JSON.parse(raw) as CachedTranscriptPayload;
                    if (payload?.url && normalizeVideoUrl(payload.url) === normalizedUrl) {
                        return { cachePath: filePath, payload };
                    }
                } catch {
                    // Skip unreadable/corrupt cache files.
                }
            }
        } catch {
            // Ignore directory list errors.
        }
        return null;
    }

    private async processQueue(): Promise<void> {
        if (this.isWorkerRunning) {
            return;
        }
        this.isWorkerRunning = true;

        try {
            while (true) {
                const nextJob = [...this.jobs].reverse().find((j) => j.status === "queued");
                if (!nextJob) {
                    break;
                }
                await this.executeJob(nextJob);
            }
        } finally {
            this.isWorkerRunning = false;
            this.syncDotActivity();
        }
    }

    private async executeJob(job: TranscribeJob): Promise<void> {
        const cfg = this.plugin.settings.transcribe;
        let stageLabel = "Starting";

        try {
            const result = await this.runner.runJob(job.url, cfg, (evt) => {
                job.status = evt.status;
                job.progress = evt.progress;
                stageLabel = evt.stageLabel;
                if (evt.title) {
                    job.title = evt.title;
                }
                this.syncDotActivity(stageLabel);
            });

            const payload: CachedTranscriptPayload = {
                jobId: job.id,
                url: job.url,
                title: result.title,
                createdAt: Date.now(),
                sttEngine: cfg.sttEngine,
                llmEngine: cfg.llmMode,
                segments: result.segments,
            };

            const adapter = this.plugin.app.vault.adapter;
            if (!(await adapter.exists(CACHE_FOLDER))) {
                await adapter.mkdir(CACHE_FOLDER);
            }
            await adapter.write(job.cachePath, JSON.stringify(payload, null, 2));

            job.title = result.title;
            job.status = "ready";
            job.progress = 100;
            job.unread = true;
            this.syncDotActivity("Ready");
            new Notice(`Transcript ready: ${job.title}`);
        } catch (err) {
            job.status = "error";
            job.errorMessage = err instanceof Error ? err.message : String(err);
            this.syncDotActivity("Failed");
            new Notice(`Transcribe failed: ${job.errorMessage}`, 10000);
        }
    }

    async openDualPaneReview(jobId: string): Promise<void> {
        const job = this.jobs.find((j) => j.id === jobId);
        if (!job) {
            return;
        }

        if (job.status === "error") {
            new Notice(`Job failed: ${job.errorMessage ?? "Unknown error"} (Click Retry to run again)`, 9000);
            return;
        }
        if (job.status !== "ready") {
            new Notice(`Still ${job.status} (${Math.round(job.progress)}%)...`);
            return;
        }

        job.unread = false;
        this.syncDotActivity();

        focusMainObsidianWindow();

        const noteFile = await this.ensureSynthesisNote(job);
        job.notePath = noteFile.path;

        const leftLeaf = this.plugin.app.workspace.getLeaf("tab");
        await leftLeaf.openFile(noteFile, { active: true });
        this.pairedLeavesByNotePath.set(noteFile.path, leftLeaf);

        const rightLeaf = this.plugin.app.workspace.getLeaf("split", "vertical");
        await rightLeaf.setViewState({
            type: VIEW_TYPE_TRANSCRIPT_REVIEW,
            active: false,
            state: {
                jobId: job.id,
                cachePath: job.cachePath,
                notePath: noteFile.path,
            },
        });
        this.plugin.app.workspace.setActiveLeaf(leftLeaf, { focus: true });
    }


    async reopenCachedTranscriptForNote(noteFile: TFile, notifyIfMissing: boolean): Promise<void> {
        const cache = this.plugin.app.metadataCache.getFileCache(noteFile);
        const fm = cache?.frontmatter as Record<string, unknown> | undefined;
        if (!fm) {
            if (notifyIfMissing) {
                new Notice("This note does not have transcript metadata.");
            }
            return;
        }

        const adapter = this.plugin.app.vault.adapter;
        let cachePath = typeof fm.transcript_cache === "string" ? normalizePath(fm.transcript_cache) : "";
        let jobId = typeof fm.transcript_job_id === "string" ? fm.transcript_job_id : "";

        // Fallback: match by frontmatter source URL in .obsidian/transcripts-cache/
        if (!cachePath || !(await adapter.exists(cachePath))) {
            const sourceUrl = typeof fm.source === "string" ? fm.source.trim() : "";
            if (sourceUrl) {
                const found = await this.findCachedTranscriptByUrl(normalizeVideoUrl(sourceUrl));
                if (found) {
                    cachePath = found.cachePath;
                    jobId = found.payload.jobId || jobId || `cached-${Date.now().toString(36)}`;
                }
            }
        }

        if (!cachePath || !(await adapter.exists(cachePath))) {
            if (notifyIfMissing) {
                new Notice("No cached transcript remains for this note (already purged).");
            }
            return;
        }

        // Skip if a TranscriptReviewView is already open for this exact note & cache.
        for (const leaf of this.plugin.app.workspace.getLeavesOfType(VIEW_TYPE_TRANSCRIPT_REVIEW)) {
            const st = leaf.view.getState() as { notePath?: string; cachePath?: string };
            if (st.notePath === noteFile.path && st.cachePath === cachePath) {
                return;
            }
        }

        const leftLeaf = this.resolvePairedNoteLeaf(noteFile.path) ?? this.plugin.app.workspace.getMostRecentLeaf();
        if (leftLeaf) {
            this.pairedLeavesByNotePath.set(noteFile.path, leftLeaf);
        }

        const rightLeaf = this.plugin.app.workspace.getLeaf("split", "vertical");
        await rightLeaf.setViewState({
            type: VIEW_TYPE_TRANSCRIPT_REVIEW,
            active: false,
            state: {
                jobId: jobId || `cached-${Date.now().toString(36)}`,
                cachePath,
                notePath: noteFile.path,
            },
        });
        if (leftLeaf) {
            this.plugin.app.workspace.setActiveLeaf(leftLeaf, { focus: true });
        }
    }

    private async ensureSynthesisNote(job: TranscribeJob): Promise<TFile> {
        if (job.notePath) {
            const existing = this.plugin.app.vault.getAbstractFileByPath(job.notePath);
            if (existing instanceof TFile) {
                return existing;
            }
        }

        const cfg = this.plugin.settings.transcribe;
        const folderPath = cfg.targetFolder ? normalizePath(cfg.targetFolder) : "";
        if (folderPath && !this.plugin.app.vault.getAbstractFileByPath(folderPath)) {
            await this.plugin.app.vault.createFolder(folderPath);
        }

        const safeTitle = safeNoteTitle(job.title, "Transcript").slice(0, 100);
        const dateStamp = moment().format("YYYY-MM-DD");
        const buildPath = (name: string): string =>
            folderPath ? normalizePath(`${folderPath}/${name}.md`) : normalizePath(`${name}.md`);

        let targetPath = buildPath(`${dateStamp} ${safeTitle}`);
        let suffix = 1;
        while (this.plugin.app.vault.getAbstractFileByPath(targetPath)) {
            targetPath = buildPath(`${dateStamp} ${safeTitle} (${suffix})`);
            suffix += 1;
        }

        const created = await this.plugin.app.vault.create(targetPath, "\n## Synthesis\n\n");

        await this.plugin.app.fileManager.processFrontMatter(created, (fm: Record<string, unknown>) => {
            fm.source = job.url;
            fm.created = moment().format("YYYY-MM-DD HH:mm");
            fm.type = "video-distillation";
            fm.stt_engine = cfg.sttEngine;
            fm.llm_engine = cfg.llmMode;
            fm.transcript_cache = job.cachePath;
            fm.transcript_job_id = job.id;
        });

        return created;
    }

    private resolvePairedNoteLeaf(notePath: string): WorkspaceLeaf | null {
        const cached = this.pairedLeavesByNotePath.get(notePath);
        if (cached && cached.view instanceof MarkdownView && cached.view.file?.path === notePath) {
            return cached;
        }

        for (const leaf of this.plugin.app.workspace.getLeavesOfType("markdown")) {
            if (leaf.view instanceof MarkdownView && leaf.view.file?.path === notePath) {
                this.pairedLeavesByNotePath.set(notePath, leaf);
                return leaf;
            }
        }
        return null;
    }

    private async purgeJobCache(jobId: string, cachePath: string): Promise<void> {
        const adapter = this.plugin.app.vault.adapter;
        if (await adapter.exists(cachePath)) {
            await adapter.remove(cachePath);
        }

        let purgedNotePath: string | undefined;
        const idx = this.jobs.findIndex((j) => j.id === jobId);
        if (idx >= 0) {
            const removed = this.jobs.splice(idx, 1)[0];
            purgedNotePath = removed?.notePath;
            if (purgedNotePath) {
                this.pairedLeavesByNotePath.delete(purgedNotePath);
            }
        }
        if (purgedNotePath) {
            const noteFile = this.plugin.app.vault.getAbstractFileByPath(purgedNotePath);
            if (noteFile instanceof TFile) {
                await this.plugin.app.fileManager.processFrontMatter(noteFile, (fm: Record<string, unknown>) => {
                    delete fm.transcript_cache;
                    delete fm.transcript_job_id;
                });
            }
        }

        this.syncDotActivity();
        new Notice("Transcript cache purged. Synthesis note saved.");
    }

    private syncDotActivity(stageLabel = ""): void {
        const runningJob = this.jobs.find(
            (j) => j.status === "downloading" || j.status === "transcribing" || j.status === "highlighting",
        );
        const unreadCount = this.jobs.filter((j) => j.status === "ready" && j.unread).length;
        const hasError = this.jobs.some((j) => j.status === "error");

        let state: DotActivityState = "idle";
        let progress = 0;

        if (runningJob) {
            state = "running";
            progress = runningJob.progress;
        } else if (unreadCount > 0) {
            state = "ready";
            progress = 100;
        } else if (hasError) {
            state = "error";
        }

        const items: DotQueueItem[] = this.jobs.slice(0, MAX_HISTORY_JOBS).map((j) => ({
            id: j.id,
            title: j.title,
            subtitle: j.status,
            status: j.status,
            progress: j.progress,
            timestamp: j.timestamp,
            errorMessage: j.errorMessage,
            isSession: j.isSession !== false,
        }));

        this.plugin.assistantDot?.updateActivity("transcribe", {
            state,
            progress,
            unreadCount,
            stageLabel,
            items,
        });
    }
}
