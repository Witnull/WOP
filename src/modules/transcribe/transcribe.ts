import type * as FsPromisesMod from "fs/promises";
import {
    App,
    MarkdownView,
    Notice,
    TFile,
    WorkspaceLeaf,
    moment,
    normalizePath,
} from "obsidian";
import { lazyNodeModule } from "../../utils/nodeModules";

const fs = lazyNodeModule<typeof FsPromisesMod>("fs/promises");
import { AssistantDotModule } from "../assistantDot/assistantDot";
import { safeNoteTitle } from "../../utils/vaultPaths";
import type { DotActivityState, DotQueueItem } from "../assistantDot/types";
import {
    CapturedFrameResult,
    formatTimestamp,
    generateTranscriptSummaryWithLlm,
    isPipelineCancelledError,
    TranscribePipelineRunner,
} from "./pipeline";
import { TranscriptReviewView } from "./reviewView";
import { detachNonMainReviewLeaves, findMainNoteLeaf, openReviewInMainWindow } from "./mainWindowReview";
import type { LlmSettings } from "../llm/settings";
import type { TranscribeSettings } from "./settings";
import {
    CachedTranscriptPayload,
    TranscribeJob,
    TranscriptFrame,
    TranscriptSegment,
    VIEW_TYPE_TRANSCRIPT_REVIEW,
} from "./types";

interface TranscribePluginApi {
    app: App;
    settings: {
        transcribe: TranscribeSettings;
        llm: LlmSettings;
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
        if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com") {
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
        u.protocol = u.protocol.toLowerCase();
        u.hostname = u.hostname.toLowerCase();
        return u.toString().replace(/\/+$/, "");
    } catch {
        return trimmed;
    }
}

export class TranscribeModule {
    private readonly plugin: TranscribePluginApi;
    private readonly runner = new TranscribePipelineRunner();
    private readonly jobs: TranscribeJob[] = [];
    private readonly inflightUrlKeys = new Set<string>();
    private readonly lastRetryAtByJobId = new Map<string, number>();
    private readonly openingReviewNotePaths = new Set<string>();
    private readonly dismissedNotePaths = new Set<string>();
    private lastSubmitAt = 0;
    private isWorkerRunning = false;
    private isDestroyed = false;

    constructor(plugin: TranscribePluginApi) {
        this.plugin = plugin;
    }

    register(): void {
        this.plugin.registerView(
            VIEW_TYPE_TRANSCRIPT_REVIEW,
            (leaf) =>
                new TranscriptReviewView(leaf, {
                    getPairedNoteLeaf: (notePath) => this.resolvePairedNoteLeaf(notePath),
                    onPurgeJob: (jobId, cachePath, notePath) => this.purgeJobCache(jobId, cachePath, notePath),
                    onUserClose: (notePath) => {
                        if (!this.isDestroyed) {
                            this.dismissedNotePaths.add(notePath);
                        }
                    },
                    onGenerateSummary: (title, segments) =>
                        generateTranscriptSummaryWithLlm(title, segments, this.plugin.settings.llm),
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
                if (
                    this.isDestroyed ||
                    !file ||
                    !this.plugin.settings.transcribe.enabled ||
                    !this.plugin.settings.transcribe.autoReopenCachedTranscript
                ) {
                    return;
                }
                // Never auto-open or show Transcribe when opening notes inside Insta Note or any popout window.
                const workspace = this.plugin.app.workspace;
                const activeMarkdownLeaf = workspace.getActiveViewOfType(MarkdownView)?.leaf ?? null;
                if (
                    !activeMarkdownLeaf ||
                    activeMarkdownLeaf.getRoot() !== workspace.rootSplit ||
                    !(activeMarkdownLeaf.view instanceof MarkdownView) ||
                    activeMarkdownLeaf.view.file?.path !== file.path
                ) {
                    return;
                }
                void this.reopenCachedTranscriptForNote(file, false);
            }),
        );

        this.plugin.registerEvent(
            this.plugin.app.workspace.on("layout-change", () => {
                if (this.isDestroyed) {
                    return;
                }
                detachNonMainReviewLeaves(this.plugin.app.workspace);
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
            detachNonMainReviewLeaves(this.plugin.app.workspace);
            void this.loadCachedHistoryOnStartup();
        });
    }

    destroy(): void {
        this.isDestroyed = true;
        void this.runner.cancelAll();
        this.plugin.assistantDot?.unregisterMode("transcribe");
        this.plugin.app.workspace.detachLeavesOfType(VIEW_TYPE_TRANSCRIPT_REVIEW);
        this.dismissedNotePaths.clear();
    }

    private isActiveJobStatus(status: TranscribeJob["status"]): boolean {
        return (
            status === "queued" ||
            status === "downloading" ||
            status === "transcribing" ||
            status === "highlighting"
        );
    }

    private trimHistoryJobs(): void {
        while (this.jobs.length > MAX_HISTORY_JOBS) {
            let evictIdx = -1;
            for (let i = this.jobs.length - 1; i >= 0; i--) {
                const candidate = this.jobs[i];
                if (candidate && !this.isActiveJobStatus(candidate.status)) {
                    evictIdx = i;
                    break;
                }
            }
            if (evictIdx < 0) {
                break;
            }
            this.jobs.splice(evictIdx, 1);
        }
    }

    private upsertJobFront(job: TranscribeJob): void {
        const existingIdx = this.jobs.findIndex((j) => j.id === job.id);
        if (existingIdx >= 0) {
            this.jobs.splice(existingIdx, 1);
        }
        this.jobs.unshift(job);
        this.trimHistoryJobs();
    }

    enqueueUrl(rawUrl: string): void {
        if (this.isDestroyed) {
            return;
        }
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

        const targetKey = normalizeVideoUrl(url);
        if (this.inflightUrlKeys.has(targetKey)) {
            new Notice("This URL is already queued or running.");
            return;
        }

        const alreadyActive = this.jobs.find(
            (j) => normalizeVideoUrl(j.url) === targetKey && this.isActiveJobStatus(j.status),
        );
        if (alreadyActive) {
            new Notice(`Already in progress: ${alreadyActive.title}`);
            return;
        }

        this.lastSubmitAt = now;
        this.inflightUrlKeys.add(targetKey);
        void this.enqueueOrReuseCache(url, targetKey).finally(() => {
            this.inflightUrlKeys.delete(targetKey);
        });
    }

    retryJob(jobId: string): void {
        if (this.isDestroyed) {
            return;
        }
        if (!this.plugin.settings.transcribe.enabled) {
            new Notice("Transcribe module is disabled in WOP settings.");
            return;
        }
        const jobIdx = this.jobs.findIndex((j) => j.id === jobId);
        if (jobIdx < 0) {
            return;
        }
        const job = this.jobs[jobIdx];
        if (!job) {
            return;
        }
        if (job.status !== "error") {
            if (this.isActiveJobStatus(job.status)) {
                new Notice("This job is already queued or running.");
            }
            return;
        }

        const targetKey = normalizeVideoUrl(job.url);
        if (this.inflightUrlKeys.has(targetKey)) {
            new Notice("This URL is already queued or running.");
            return;
        }
        const alreadyActive = this.jobs.find(
            (j) =>
                j.id !== job.id &&
                normalizeVideoUrl(j.url) === targetKey &&
                this.isActiveJobStatus(j.status),
        );
        if (alreadyActive) {
            new Notice(`Already in progress: ${alreadyActive.title}`);
            return;
        }

        const activeCount = this.jobs.filter((j) => this.isActiveJobStatus(j.status)).length;
        if (activeCount >= MAX_ACTIVE_QUEUED_JOBS) {
            new Notice(`Transcribe queue is full (${MAX_ACTIVE_QUEUED_JOBS} active jobs). Wait for one to finish.`);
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
        this.jobs.splice(jobIdx, 1);
        this.jobs.unshift(job);
        this.trimHistoryJobs();

        this.syncDotActivity("Retrying...");
        new Notice(`Retrying: ${job.title}`);
        void this.processQueue();
    }

    private async enqueueOrReuseCache(url: string, targetKey: string): Promise<void> {
        if (this.isDestroyed) {
            return;
        }
        // 1. Check active session list first.
        const existingInSession = this.jobs.find(
            (j) => normalizeVideoUrl(j.url) === targetKey && j.status === "ready",
        );
        if (existingInSession) {
            if (existingInSession.notePath) {
                this.dismissedNotePaths.delete(existingInSession.notePath);
            }
            existingInSession.unread = true;
            existingInSession.isSession = true;
            existingInSession.timestamp = Date.now();
            this.upsertJobFront(existingInSession);
            this.syncDotActivity("Cached");
            new Notice(`Reused cached transcript: ${existingInSession.title}`);
            return;
        }

        // 2. Scan disk cache (.obsidian/transcripts-cache/*.json) for matching URL.
        const diskMatch = await this.findCachedTranscriptByUrl(targetKey);
        if (this.isDestroyed) {
            return;
        }
        if (diskMatch) {
            if (diskMatch.payload.notePath) {
                this.dismissedNotePaths.delete(diskMatch.payload.notePath);
            }
            const restoredJob: TranscribeJob = {
                id: diskMatch.payload.jobId || `cached-${Date.now().toString(36)}`,
                url: diskMatch.payload.url || url,
                title: diskMatch.payload.title || url,
                status: "ready",
                progress: 100,
                timestamp: Date.now(),
                cachePath: diskMatch.cachePath,
                notePath: diskMatch.payload.notePath,
                unread: true,
                isSession: true,
            };
            this.upsertJobFront(restoredJob);
            this.syncDotActivity("Cached");
            new Notice(`Loaded cached transcript: ${restoredJob.title}`);
            return;
        }

        // 3. Enforce max active queue size before starting a new download/GPU job.
        const activeCount = this.jobs.filter((j) => this.isActiveJobStatus(j.status)).length;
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

        this.upsertJobFront(job);
        this.syncDotActivity();
        void this.processQueue();
    }

    private async loadCachedHistoryOnStartup(): Promise<void> {
        if (this.isDestroyed) {
            return;
        }
        const adapter = this.plugin.app.vault.adapter;
        if (!(await adapter.exists(CACHE_FOLDER))) {
            return;
        }

        try {
            const listing = await adapter.list(CACHE_FOLDER);
            const loaded: TranscribeJob[] = [];
            const existingCachePaths = new Set(this.jobs.map((j) => j.cachePath));
            const existingIds = new Set(this.jobs.map((j) => j.id));

            for (const filePath of listing.files) {
                if (this.isDestroyed) {
                    return;
                }
                if (!filePath.endsWith(".json") || existingCachePaths.has(filePath)) {
                    continue;
                }
                try {
                    const raw = await adapter.read(filePath);
                    const payload = JSON.parse(raw) as CachedTranscriptPayload;
                    if (!payload?.url && !payload?.title) {
                        continue;
                    }
                    const id = payload.jobId || `hist-${filePath}`;
                    if (existingIds.has(id)) {
                        continue;
                    }
                    existingIds.add(id);
                    loaded.push({
                        id,
                        url: payload.url || "",
                        title: payload.title || payload.url || "Transcript",
                        status: "ready",
                        progress: 100,
                        timestamp: Number(payload.createdAt) || Date.now(),
                        cachePath: filePath,
                        notePath: payload.notePath,
                        unread: false,
                        isSession: false,
                    });
                } catch {
                    // Skip unreadable cache files.
                }
            }

            if (this.isDestroyed || loaded.length === 0) {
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
        if (this.isWorkerRunning || this.isDestroyed) {
            return;
        }
        this.isWorkerRunning = true;

        try {
            while (!this.isDestroyed) {
                const nextJob = [...this.jobs].reverse().find((j) => j.status === "queued");
                if (!nextJob) {
                    break;
                }
                await this.executeJob(nextJob);
            }
        } finally {
            this.isWorkerRunning = false;
            if (!this.isDestroyed) {
                this.syncDotActivity();
            }
        }
    }

    private async persistFramesAndAttach(
        jobId: string,
        segments: TranscriptSegment[],
        frames: CapturedFrameResult[],
    ): Promise<void> {
        if (frames.length === 0 || segments.length === 0 || this.isDestroyed) {
            return;
        }

        const adapter = this.plugin.app.vault.adapter;
        if (!(await adapter.exists(CACHE_FOLDER))) {
            await adapter.mkdir(CACHE_FOLDER);
        }

        const framesFolder = normalizePath(`${CACHE_FOLDER}/${jobId}-frames`);
        if (!(await adapter.exists(framesFolder))) {
            await adapter.mkdir(framesFolder);
        }

        for (let idx = 0; idx < frames.length; idx++) {
            if (this.isDestroyed) {
                return;
            }
            const frame = frames[idx];
            if (!frame) {
                continue;
            }

            try {
                const fileBuf = await fs.readFile(frame.tempFilePath);
                const arrayBuf = Uint8Array.from(fileBuf).buffer;
                const framePath = normalizePath(`${framesFolder}/frame-${idx + 1}.jpg`);
                await adapter.writeBinary(framePath, arrayBuf);

                const transcriptFrame: TranscriptFrame = {
                    id: `frame-${idx + 1}`,
                    path: framePath,
                    timestampSec: frame.timestampSec,
                    timestamp: formatTimestamp(frame.timestampSec),
                    kind: frame.kind,
                    caption: frame.caption,
                };

                // Attach frame to the nearest segment by |seg.startSec - frame.timestampSec|.
                let bestSeg = segments[0];
                let bestDist = bestSeg ? Math.abs(bestSeg.startSec - frame.timestampSec) : Number.POSITIVE_INFINITY;
                for (const seg of segments) {
                    const dist = Math.abs(seg.startSec - frame.timestampSec);
                    if (dist < bestDist) {
                        bestDist = dist;
                        bestSeg = seg;
                    }
                }
                if (bestSeg) {
                    if (!bestSeg.images) {
                        bestSeg.images = [];
                    }
                    bestSeg.images.push(transcriptFrame);
                }
            } catch {
                // Skip unreadable temp frame without failing transcript persistence.
            }
        }
    }

    private async executeJob(job: TranscribeJob): Promise<void> {
        const cfg = this.plugin.settings.transcribe;
        const llmCfg = this.plugin.settings.llm;
        let stageLabel = "Starting";

        try {
            const result = await this.runner.runJob(
                job.url,
                cfg,
                llmCfg,
                (evt) => {
                    if (this.isDestroyed) {
                        return;
                    }
                    job.status = evt.status;
                    job.progress = evt.progress;
                    stageLabel = evt.stageLabel;
                    if (evt.title) {
                        job.title = evt.title;
                    }
                    this.syncDotActivity(stageLabel);
                },
                async (pendingResult) => {
                    await this.persistFramesAndAttach(job.id, pendingResult.segments, pendingResult.frames);
                },
            );

            if (this.isDestroyed) {
                return;
            }

            const payload: CachedTranscriptPayload = {
                jobId: job.id,
                url: job.url,
                title: result.title,
                createdAt: Date.now(),
                sttEngine: cfg.sttServerKind,
                llmEngine: "llama-server",
                notePath: job.notePath,
                summary: result.summary,
                segments: result.segments,
            };

            const adapter = this.plugin.app.vault.adapter;
            if (!(await adapter.exists(CACHE_FOLDER))) {
                await adapter.mkdir(CACHE_FOLDER);
            }
            await adapter.write(job.cachePath, JSON.stringify(payload, null, 2));

            if (this.isDestroyed) {
                return;
            }

            job.title = result.title;
            job.status = "ready";
            job.progress = 100;
            job.unread = true;
            this.syncDotActivity("Ready");
            new Notice(`Transcript ready: ${job.title}`);
        } catch (err) {
            if (this.isDestroyed || isPipelineCancelledError(err)) {
                return;
            }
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

        const noteFile = await this.ensureSynthesisNote(job);
        job.notePath = noteFile.path;
        this.dismissedNotePaths.delete(noteFile.path);

        await this.openMainWindowReview(noteFile, job.id, job.cachePath);
    }

    async reopenCachedTranscriptForNote(noteFile: TFile, notifyIfMissing: boolean): Promise<void> {
        if (!notifyIfMissing && this.dismissedNotePaths.has(noteFile.path)) {
            return;
        }
        if (notifyIfMissing) {
            this.dismissedNotePaths.delete(noteFile.path);
        }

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
        const hasTranscriptMetadata = Boolean(cachePath || jobId);

        // Fallback: match by frontmatter source URL in .obsidian/transcripts-cache/
        if (
            (!cachePath || !(await adapter.exists(cachePath))) &&
            fm.type === "video-distillation" &&
            (notifyIfMissing || hasTranscriptMetadata)
        ) {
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

        await this.openMainWindowReview(
            noteFile,
            jobId || `cached-${Date.now().toString(36)}`,
            cachePath,
            notifyIfMissing,
        );
    }

    private async openMainWindowReview(note: TFile, jobId: string, cachePath: string, focus = true): Promise<void> {
        if (this.openingReviewNotePaths.has(note.path)) {
            return;
        }
        this.openingReviewNotePaths.add(note.path);
        try {
            await openReviewInMainWindow(
                this.plugin.app,
                note,
                {
                    jobId,
                    cachePath,
                    notePath: note.path,
                },
                focus,
            );
        } finally {
            this.openingReviewNotePaths.delete(note.path);
        }
    }

    private findExistingSynthesisNote(job: TranscribeJob): TFile | null {
        const normalizedJobCache = normalizePath(job.cachePath);
        for (const file of this.plugin.app.vault.getMarkdownFiles()) {
            const fm = this.plugin.app.metadataCache.getFileCache(file)?.frontmatter as
                | Record<string, unknown>
                | undefined;
            if (!fm) {
                continue;
            }
            if (typeof fm.transcript_job_id === "string" && fm.transcript_job_id === job.id) {
                return file;
            }
            if (
                typeof fm.transcript_cache === "string" &&
                normalizePath(fm.transcript_cache) === normalizedJobCache
            ) {
                return file;
            }
        }
        return null;
    }

    private async persistNotePathToCache(cachePath: string, notePath: string): Promise<void> {
        const adapter = this.plugin.app.vault.adapter;
        if (!(await adapter.exists(cachePath))) {
            return;
        }
        try {
            const raw = await adapter.read(cachePath);
            const payload = JSON.parse(raw) as CachedTranscriptPayload;
            if (payload.notePath !== notePath) {
                payload.notePath = notePath;
                await adapter.write(cachePath, JSON.stringify(payload, null, 2));
            }
        } catch {
            // Ignore cache update errors.
        }
    }

    private async ensureSynthesisNote(job: TranscribeJob): Promise<TFile> {
        if (job.notePath) {
            const existing = this.plugin.app.vault.getAbstractFileByPath(job.notePath);
            if (existing instanceof TFile) {
                await this.persistNotePathToCache(job.cachePath, existing.path);
                return existing;
            }
        }

        const matchedNote = this.findExistingSynthesisNote(job);
        if (matchedNote) {
            job.notePath = matchedNote.path;
            await this.persistNotePathToCache(job.cachePath, matchedNote.path);
            return matchedNote;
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
            fm.stt_engine = cfg.sttServerKind;
            fm.llm_engine = "llama-server";
            fm.transcript_cache = job.cachePath;
            fm.transcript_job_id = job.id;
        });

        job.notePath = created.path;
        await this.persistNotePathToCache(job.cachePath, created.path);
        return created;
    }

    private resolvePairedNoteLeaf(notePath: string): WorkspaceLeaf | null {
        return findMainNoteLeaf(this.plugin.app.workspace, notePath);
    }

    private async removeFolderRecursive(folderPath: string): Promise<void> {
        const adapter = this.plugin.app.vault.adapter;
        if (!(await adapter.exists(folderPath))) {
            return;
        }
        try {
            const listing = await adapter.list(folderPath);
            for (const filePath of listing.files) {
                await adapter.remove(filePath).catch(() => undefined);
            }
            for (const subFolder of listing.folders) {
                await this.removeFolderRecursive(subFolder);
            }
            await adapter.rmdir(folderPath, true).catch(() => undefined);
        } catch {
            // Ignore cleanup errors on already-removed folders.
        }
    }

    private async purgeJobCache(jobId: string, cachePath: string, notePath?: string): Promise<void> {
        const adapter = this.plugin.app.vault.adapter;
        if (await adapter.exists(cachePath)) {
            await adapter.remove(cachePath);
        }

        const framesFolder = normalizePath(`${CACHE_FOLDER}/${jobId}-frames`);
        await this.removeFolderRecursive(framesFolder);

        let purgedNotePath = notePath;
        const idx = this.jobs.findIndex((j) => j.id === jobId);
        if (idx >= 0) {
            const removed = this.jobs.splice(idx, 1)[0];
            if (!purgedNotePath) {
                purgedNotePath = removed?.notePath;
            }
        }
        if (purgedNotePath) {
            this.dismissedNotePaths.delete(purgedNotePath);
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
        const runningJob =
            this.jobs.find(
                (j) => j.status === "downloading" || j.status === "transcribing" || j.status === "highlighting",
            ) ?? this.jobs.find((j) => j.status === "queued");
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
