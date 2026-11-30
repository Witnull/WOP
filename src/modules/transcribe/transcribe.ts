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
    assistantDot?: AssistantDotModule;
}

const MAX_RECENT_JOBS = 5;
const CACHE_FOLDER = ".obsidian/transcripts-cache";

export class TranscribeModule {
    private readonly plugin: TranscribePluginApi;
    private readonly runner = new TranscribePipelineRunner();
    private readonly jobs: TranscribeJob[] = [];
    private readonly pairedLeavesByNotePath = new Map<string, WorkspaceLeaf>();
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
            },
        });

        this.syncDotActivity();
    }

    destroy(): void {
        this.runner.killAll();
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
        };

        this.jobs.unshift(job);
        if (this.jobs.length > MAX_RECENT_JOBS) {
            this.jobs.length = MAX_RECENT_JOBS;
        }

        this.syncDotActivity();
        void this.processQueue();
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
            new Notice(`Transcribe failed: ${job.errorMessage}`);
        }
    }

    async openDualPaneReview(jobId: string): Promise<void> {
        const job = this.jobs.find((j) => j.id === jobId);
        if (!job) {
            return;
        }

        if (job.status === "error") {
            new Notice(`Job failed: ${job.errorMessage ?? "Unknown error"}`);
            return;
        }
        if (job.status !== "ready") {
            new Notice(`Still ${job.status} (${Math.round(job.progress)}%)...`);
            return;
        }

        job.unread = false;
        this.syncDotActivity();

        // 1. Bring main Obsidian window to foreground on Windows/macOS/Linux.
        focusMainObsidianWindow();

        // 2. Create or reuse the synthesis note in the configured folder.
        const noteFile = await this.ensureSynthesisNote(job);
        job.notePath = noteFile.path;

        // 3. Left Pane: native MarkdownView leaf.
        const leftLeaf = this.plugin.app.workspace.getLeaf("tab");
        await leftLeaf.openFile(noteFile, { active: true });
        this.pairedLeavesByNotePath.set(noteFile.path, leftLeaf);

        // 4. Right Pane: vertical split running our custom Ephemeral Highlight Viewer.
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

    private async ensureSynthesisNote(job: TranscribeJob): Promise<TFile> {
        if (job.notePath) {
            const existing = this.plugin.app.vault.getAbstractFileByPath(job.notePath);
            if (existing instanceof TFile) {
                return existing;
            }
        }

        const cfg = this.plugin.settings.transcribe;
        const folderPath = normalizePath(cfg.targetFolder);
        if (folderPath && !this.plugin.app.vault.getAbstractFileByPath(folderPath)) {
            await this.plugin.app.vault.createFolder(folderPath);
        }

        const safeTitle = job.title.replace(/[\\/:*?"<>|]+/g, "-").trim().slice(0, 80) || "Transcript";
        const dateStamp = moment().format("YYYY-MM-DD");
        let targetPath = normalizePath(`${folderPath}/${dateStamp} ${safeTitle}.md`);
        let suffix = 1;
        while (this.plugin.app.vault.getAbstractFileByPath(targetPath)) {
            targetPath = normalizePath(`${folderPath}/${dateStamp} ${safeTitle} (${suffix}).md`);
            suffix += 1;
        }

        const created = await this.plugin.app.vault.create(targetPath, "\n## Synthesis\n\n");

        // Reuse Obsidian's built-in frontmatter manager for clean YAML serialization.
        await this.plugin.app.fileManager.processFrontMatter(created, (fm: Record<string, unknown>) => {
            fm.source = job.url;
            fm.created = moment().format("YYYY-MM-DD HH:mm");
            fm.type = "video-distillation";
            fm.stt_engine = cfg.sttEngine;
            fm.llm_engine = cfg.llmMode;
        });

        return created;
    }

    private resolvePairedNoteLeaf(notePath: string): WorkspaceLeaf | null {
        const cached = this.pairedLeavesByNotePath.get(notePath);
        if (cached && cached.view instanceof MarkdownView && cached.view.file?.path === notePath) {
            return cached;
        }

        // Fallback: search open MarkdownView leaves for this note.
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

        const idx = this.jobs.findIndex((j) => j.id === jobId);
        if (idx >= 0) {
            const removed = this.jobs.splice(idx, 1)[0];
            if (removed?.notePath) {
                this.pairedLeavesByNotePath.delete(removed.notePath);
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

        const items: DotQueueItem[] = this.jobs.slice(0, MAX_RECENT_JOBS).map((j) => ({
            id: j.id,
            title: j.title,
            subtitle: j.status,
            status: j.status,
            progress: j.progress,
            timestamp: j.timestamp,
            errorMessage: j.errorMessage,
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
