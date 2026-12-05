import { ItemView, MarkdownView, Notice, TFile, WorkspaceLeaf, normalizePath, setIcon } from "obsidian";
import {
    CachedTranscriptPayload,
    TranscriptFrame,
    TranscriptSegment,
    TranscriptSummary,
    VIEW_TYPE_TRANSCRIPT_REVIEW,
} from "./types";

export interface TranscriptReviewViewState {
    jobId: string;
    cachePath: string;
    notePath: string;
}

export interface TranscriptReviewCallbacks {
    getPairedNoteLeaf: (notePath: string) => WorkspaceLeaf | null;
    onPurgeJob: (jobId: string, cachePath: string, notePath: string) => Promise<void>;
    onUserClose?: (notePath: string) => void;
    onGenerateSummary?: (title: string, segments: TranscriptSegment[]) => Promise<TranscriptSummary | null>;
}

type FilterMode = "all" | "highlights" | "frames";
type SummaryViewMode = "abstract" | "points" | "critique";

export class TranscriptReviewView extends ItemView {
    private readonly callbacks: TranscriptReviewCallbacks;
    private viewState: TranscriptReviewViewState | null = null;
    private payload: CachedTranscriptPayload | null = null;
    private filterMode: FilterMode = "all";
    private summaryViewMode: SummaryViewMode = "abstract";
    private summaryCollapsed = false;
    private isGeneratingSummary = false;
    private pendingJumpTimestamp: string | null = null;
    private floatingQuoteBtn: HTMLButtonElement | null = null;
    private renderSeq = 0;
    private isPurging = false;
    private isDisallowedPopout = false;

    constructor(leaf: WorkspaceLeaf, callbacks: TranscriptReviewCallbacks) {
        super(leaf);
        this.callbacks = callbacks;
    }

    getViewType(): string {
        return VIEW_TYPE_TRANSCRIPT_REVIEW;
    }

    getDisplayText(): string {
        return this.payload?.title ? `Transcript: ${this.payload.title}` : "Transcript review";
    }

    getIcon(): string {
        return "highlighter";
    }

    async setState(state: unknown, result: { history: boolean }): Promise<void> {
        const candidate = state as Partial<TranscriptReviewViewState> | null | undefined;
        if (candidate?.jobId && candidate?.cachePath && candidate?.notePath) {
            this.viewState = {
                jobId: candidate.jobId,
                cachePath: candidate.cachePath,
                notePath: candidate.notePath,
            };
            if (this.leaf.getRoot() !== this.app.workspace.rootSplit) {
                this.isDisallowedPopout = true;
                window.setTimeout(() => this.leaf.detach(), 0);
                await super.setState(state, result);
                return;
            }
            await this.loadAndRender();
        }
        await super.setState(state, result);
    }

    getState(): Record<string, unknown> {
        return this.viewState ? { ...this.viewState } : {};
    }

    async onOpen(): Promise<void> {
        if (this.leaf.getRoot() !== this.app.workspace.rootSplit) {
            this.isDisallowedPopout = true;
            window.setTimeout(() => this.leaf.detach(), 0);
            return;
        }

        this.registerDomEvent(this.contentEl, "mouseup", () => {
            this.handleSelectionQuoteButton();
        });

        const doc = this.contentEl.ownerDocument;
        this.registerDomEvent(doc, "mousedown", (evt: MouseEvent) => {
            if (!this.floatingQuoteBtn) {
                return;
            }
            const target = evt.target;
            if (target instanceof Node && this.floatingQuoteBtn.contains(target)) {
                return;
            }
            if (!(target instanceof Node) || !this.contentEl.contains(target)) {
                this.removeFloatingQuoteBtn();
            }
        });

        this.registerDomEvent(doc, "selectionchange", () => {
            if (!this.floatingQuoteBtn) {
                return;
            }
            const selection = doc.getSelection();
            if (
                !selection ||
                selection.isCollapsed ||
                selection.rangeCount === 0 ||
                !this.contentEl.contains(selection.anchorNode)
            ) {
                this.removeFloatingQuoteBtn();
            }
        });

        if (this.viewState) {
            await this.loadAndRender();
        }
    }

    async onClose(): Promise<void> {
        this.renderSeq += 1;
        this.removeFloatingQuoteBtn();
        if (!this.isPurging && !this.isDisallowedPopout && this.viewState?.notePath) {
            this.callbacks.onUserClose?.(this.viewState.notePath);
        }
    }

    private async loadAndRender(): Promise<void> {
        const seq = ++this.renderSeq;
        const container = this.contentEl;
        this.removeFloatingQuoteBtn();
        container.empty();
        container.addClass("wop-tr-view");

        if (!this.viewState) {
            this.payload = null;
            container.createDiv({ cls: "wop-tr-empty", text: "No transcript session loaded." });
            return;
        }

        const cachePath = this.viewState.cachePath;
        let loaded: CachedTranscriptPayload;
        try {
            const raw = await this.app.vault.adapter.read(cachePath);
            loaded = JSON.parse(raw) as CachedTranscriptPayload;
        } catch {
            if (seq !== this.renderSeq) {
                return;
            }
            this.payload = null;
            container.empty();
            container.createDiv({
                cls: "wop-tr-empty",
                text: "Transcript cache file was already purged or is unavailable.",
            });
            return;
        }

        if (seq !== this.renderSeq) {
            return;
        }

        this.payload = loaded;
        this.renderFromPayload();
    }

    private renderFromPayload(): void {
        const container = this.contentEl;
        this.removeFloatingQuoteBtn();
        container.empty();
        container.addClass("wop-tr-view");

        if (!this.payload) {
            container.createDiv({ cls: "wop-tr-empty", text: "No transcript session loaded." });
            return;
        }

        const headerEl = container.createDiv({ cls: "wop-tr-header" });
        const titleWrap = headerEl.createDiv({ cls: "wop-tr-title-wrap" });
        titleWrap.createEl("div", { cls: "wop-tr-title", text: this.payload.title });

        const highlightCount = this.payload.segments.filter((s) => s.highlight).length;
        const frameCount = this.payload.segments.reduce((acc, s) => acc + (s.images?.length ?? 0), 0);
        const subtitleParts = [`${highlightCount} highlights`];
        if (frameCount > 0) {
            subtitleParts.push(`${frameCount} frames`);
        }
        subtitleParts.push(`${this.payload.segments.length} segments`);
        titleWrap.createEl("div", {
            cls: "wop-tr-subtitle",
            text: subtitleParts.join(" • "),
        });

        if (frameCount === 0 && this.filterMode === "frames") {
            this.filterMode = "all";
        }

        const actionsEl = headerEl.createDiv({ cls: "wop-tr-header-actions" });

        const highlightBtn = actionsEl.createEl("button", {
            cls: this.filterMode === "highlights" ? "wop-tr-filter-btn is-active" : "wop-tr-filter-btn",
            text: this.filterMode === "highlights" ? "Highlights only" : "All lines",
        });
        highlightBtn.addEventListener("click", () => {
            this.filterMode = this.filterMode === "highlights" ? "all" : "highlights";
            this.renderFromPayload();
        });

        if (frameCount > 0) {
            const framesBtn = actionsEl.createEl("button", {
                cls: this.filterMode === "frames" ? "wop-tr-filter-btn is-active" : "wop-tr-filter-btn",
                text: "Frames only",
            });
            framesBtn.addEventListener("click", () => {
                this.filterMode = this.filterMode === "frames" ? "all" : "frames";
                this.renderFromPayload();
            });
        }

        if (this.payload.summary) {
            this.renderSummaryCard(container, this.payload.summary);
        } else {
            this.renderMissingSummaryBar(container);
        }

        const listEl = container.createDiv({ cls: "wop-tr-segments" });
        const visibleSegments = this.payload.segments.filter((s) => {
            const hasFrames = (s.images?.length ?? 0) > 0;
            if (this.filterMode === "frames") {
                return hasFrames;
            }
            if (this.filterMode === "highlights") {
                return s.highlight || hasFrames;
            }
            return true;
        });

        for (const seg of visibleSegments) {
            this.renderSegment(listEl, seg);
        }

        if (this.pendingJumpTimestamp) {
            const ts = this.pendingJumpTimestamp;
            this.pendingJumpTimestamp = null;
            window.requestAnimationFrame(() => this.scrollToSegmentTimestamp(listEl, ts));
        }

        const footerEl = container.createDiv({ cls: "wop-tr-footer" });
        const purgeBtn = footerEl.createEl("button", {
            cls: "mod-warning wop-tr-purge-btn",
            text: "Done & discard transcript",
        });
        purgeBtn.addEventListener("click", () => {
            void this.completeAndPurge();
        });
    }

    private renderSummaryCard(parent: HTMLElement, summary: TranscriptSummary): void {
        const cardEl = parent.createDiv({
            cls: this.summaryCollapsed ? "wop-tr-summary-card is-collapsed" : "wop-tr-summary-card",
        });

        const topEl = cardEl.createDiv({ cls: "wop-tr-summary-top" });
        const leftEl = topEl.createDiv({ cls: "wop-tr-summary-heading" });

        const toggleBtn = leftEl.createEl("button", {
            cls: "clickable-icon wop-tr-summary-toggle",
            attr: {
                type: "button",
                title: this.summaryCollapsed ? "Expand summary" : "Collapse summary",
            },
        });
        setIcon(toggleBtn, this.summaryCollapsed ? "chevron-right" : "chevron-down");
        toggleBtn.addEventListener("click", () => {
            this.summaryCollapsed = !this.summaryCollapsed;
            this.renderFromPayload();
        });

        leftEl.createSpan({ cls: "wop-tr-summary-label", text: "Summary" });

        const tabsEl = topEl.createDiv({ cls: "wop-tr-summary-tabs" });
        const views: Array<{ id: SummaryViewMode; label: string }> = [
            { id: "abstract", label: "Abstract" },
            { id: "points", label: `Points (${summary.points.length})` },
            { id: "critique", label: "Critique" },
        ];
        for (const view of views) {
            const tabBtn = tabsEl.createEl("button", {
                cls: this.summaryViewMode === view.id ? "wop-tr-summary-tab is-active" : "wop-tr-summary-tab",
                text: view.label,
                attr: { type: "button" },
            });
            tabBtn.addEventListener("click", () => {
                this.summaryViewMode = view.id;
                this.summaryCollapsed = false;
                this.renderFromPayload();
            });
        }

        const insertBtn = topEl.createEl("button", {
            cls: "wop-tr-summary-insert-btn",
            text: "+ Insert",
            attr: { type: "button", title: "Insert structured summary into note" },
        });
        insertBtn.addEventListener("click", () => {
            void this.insertSummaryIntoLeftNote(summary);
        });

        if (this.callbacks.onGenerateSummary) {
            const regenBtn = topEl.createEl("button", {
                cls: "clickable-icon wop-tr-summary-toggle",
                attr: { type: "button", title: "Regenerate summary" },
            });
            regenBtn.disabled = this.isGeneratingSummary;
            setIcon(regenBtn, "refresh-cw");
            regenBtn.addEventListener("click", () => {
                void this.generateAndSaveSummary();
            });
        }

        if (this.summaryCollapsed) {
            return;
        }

        const bodyEl = cardEl.createDiv({ cls: "wop-tr-summary-body" });

        if (this.summaryViewMode === "abstract") {
            if (summary.coreThesis) {
                bodyEl.createDiv({ cls: "wop-tr-summary-section-title", text: "Abstract" });
                bodyEl.createDiv({ cls: "wop-tr-summary-abstract", text: summary.coreThesis });
            }
            if (summary.entities.length > 0) {
                bodyEl.createDiv({ cls: "wop-tr-summary-section-title", text: "Mentioned entities" });
                const chipsEl = bodyEl.createDiv({ cls: "wop-tr-summary-entities" });
                for (const entity of summary.entities) {
                    chipsEl.createSpan({ cls: "wop-tr-summary-entity", text: entity });
                }
            }
            if (!summary.coreThesis && summary.entities.length === 0) {
                bodyEl.createDiv({ cls: "wop-tr-summary-empty", text: "No abstract or entities extracted." });
            }
            return;
        }

        if (this.summaryViewMode === "points") {
            if (summary.points.length === 0) {
                bodyEl.createDiv({ cls: "wop-tr-summary-empty", text: "No key points extracted." });
                return;
            }
            const listEl = bodyEl.createEl("ul", { cls: "wop-tr-summary-list" });
            for (const pt of summary.points) {
                const li = listEl.createEl("li", { cls: "wop-tr-summary-point" });
                if (pt.timestamp) {
                    const tsBtn = li.createEl("button", {
                        cls: "wop-tr-summary-ts-btn",
                        text: `[${pt.timestamp}]`,
                        attr: { type: "button", title: `Jump to ${pt.timestamp}` },
                    });
                    tsBtn.addEventListener("click", () => {
                        this.jumpToTimestamp(pt.timestamp!);
                    });
                }
                li.createSpan({ text: pt.text });
            }
            return;
        }

        // Critique view: assumptions & why + what can be challenged
        if (summary.assumptions.length > 0) {
            bodyEl.createDiv({ cls: "wop-tr-summary-section-title", text: "Assumptions & why" });
            const listEl = bodyEl.createEl("ul", { cls: "wop-tr-summary-list" });
            for (const item of summary.assumptions) {
                listEl.createEl("li", { text: item });
            }
        }
        if (summary.challenges.length > 0) {
            bodyEl.createDiv({ cls: "wop-tr-summary-section-title", text: "What can be challenged" });
            const listEl = bodyEl.createEl("ul", { cls: "wop-tr-summary-list" });
            for (const item of summary.challenges) {
                listEl.createEl("li", { text: item });
            }
        }
        if (summary.assumptions.length === 0 && summary.challenges.length === 0) {
            bodyEl.createDiv({ cls: "wop-tr-summary-empty", text: "No assumptions or challenges extracted." });
        }
    }

    private renderMissingSummaryBar(parent: HTMLElement): void {
        const cardEl = parent.createDiv({ cls: "wop-tr-summary-card is-collapsed" });
        const topEl = cardEl.createDiv({ cls: "wop-tr-summary-top" });
        const leftEl = topEl.createDiv({ cls: "wop-tr-summary-heading" });
        leftEl.createSpan({ cls: "wop-tr-summary-label", text: "Summary" });
        leftEl.createSpan({
            cls: "wop-tr-summary-empty",
            text: this.isGeneratingSummary ? "Generating with shared LLM..." : "Not generated yet.",
        });

        if (this.callbacks.onGenerateSummary) {
            const genBtn = topEl.createEl("button", {
                cls: "mod-cta wop-tr-summary-insert-btn",
                text: this.isGeneratingSummary ? "Generating..." : "Generate summary",
                attr: { type: "button" },
            });
            genBtn.disabled = this.isGeneratingSummary;
            genBtn.addEventListener("click", () => {
                void this.generateAndSaveSummary();
            });
        }
    }

    private async generateAndSaveSummary(): Promise<void> {
        if (!this.payload || !this.viewState || !this.callbacks.onGenerateSummary || this.isGeneratingSummary) {
            return;
        }
        this.isGeneratingSummary = true;
        this.renderFromPayload();
        try {
            const summary = await this.callbacks.onGenerateSummary(this.payload.title, this.payload.segments);
            if (!summary) {
                new Notice("Could not parse summary JSON from LLM output.", 6000);
                return;
            }
            this.payload.summary = summary;
            this.summaryCollapsed = false;
            await this.app.vault.adapter.write(this.viewState.cachePath, JSON.stringify(this.payload, null, 2));
            new Notice("Summary generated.");
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            new Notice(`Failed to generate summary: ${msg}`, 8000);
        } finally {
            this.isGeneratingSummary = false;
            this.renderFromPayload();
        }
    }

    private jumpToTimestamp(timestamp: string): void {
        if (this.filterMode !== "all") {
            this.filterMode = "all";
            this.pendingJumpTimestamp = timestamp;
            this.renderFromPayload();
            return;
        }
        const listEl = this.contentEl.querySelector<HTMLElement>(".wop-tr-segments");
        if (listEl) {
            this.scrollToSegmentTimestamp(listEl, timestamp);
        }
    }

    private scrollToSegmentTimestamp(listEl: HTMLElement, timestamp: string): void {
        const segments = Array.from(listEl.querySelectorAll<HTMLElement>(".wop-tr-segment"));
        const exact = segments.find((el) => el.dataset.timestamp === timestamp);
        const target = exact ?? segments.find((el) => (el.dataset.timestamp ?? "") >= timestamp) ?? segments[0];
        if (!target) {
            return;
        }
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.classList.add("is-jump-target");
        window.setTimeout(() => target.classList.remove("is-jump-target"), 1500);
    }

    private async insertSummaryIntoLeftNote(summary: TranscriptSummary): Promise<void> {
        const lines: string[] = ["## Summary", ""];
        if (summary.coreThesis) {
            lines.push("### Abstract", summary.coreThesis, "");
        }
        if (summary.points.length > 0) {
            lines.push("### Key points & reasoning");
            for (const pt of summary.points) {
                lines.push(pt.timestamp ? `- **[${pt.timestamp}]** ${pt.text}` : `- ${pt.text}`);
            }
            lines.push("");
        }
        if (summary.assumptions.length > 0) {
            lines.push("### Assumptions & why");
            for (const item of summary.assumptions) {
                lines.push(`- ${item}`);
            }
            lines.push("");
        }
        if (summary.challenges.length > 0) {
            lines.push("### What can be challenged");
            for (const item of summary.challenges) {
                lines.push(`- ${item}`);
            }
            lines.push("");
        }
        if (summary.entities.length > 0) {
            lines.push("### Mentioned entities", summary.entities.map((e) => `\`${e}\``).join(" · "), "");
        }
        await this.insertTextIntoPairedNote(
            `${lines.join("\n")}\n`,
            "Inserted summary into note.",
            "Appended summary to note.",
        );
    }

    private renderSegment(parent: HTMLElement, seg: TranscriptSegment): void {
        const segEl = parent.createDiv({
            cls: seg.highlight ? "wop-tr-segment wop-tr-seg is-highlight" : "wop-tr-segment wop-tr-seg",
        });
        segEl.dataset.timestamp = seg.timestamp;

        const textEl = segEl.createDiv({ cls: "wop-tr-segment-text" });
        textEl.createSpan({ cls: "wop-tr-ts", text: `[${seg.timestamp}] ` });
        textEl.createSpan({
            cls: seg.highlight ? "wop-tr-mark" : "wop-tr-plain",
            text: seg.text,
        });

        if (seg.highlight) {
            const btnRow = segEl.createDiv({ cls: "wop-tr-inline-actions" });
            const quoteBtn = btnRow.createEl("button", {
                cls: "wop-tr-quote-btn",
                text: "+ Quote to note",
            });
            quoteBtn.addEventListener("click", (evt) => {
                evt.stopPropagation();
                void this.insertQuoteIntoLeftNote(seg.timestamp, seg.text);
            });
        }

        if (seg.images && seg.images.length > 0) {
            const framesWrap = segEl.createDiv({ cls: "wop-tr-frames" });
            for (const frame of seg.images) {
                this.renderFrameCard(framesWrap, frame);
            }
        }
    }

    private renderFrameCard(parent: HTMLElement, frame: TranscriptFrame): void {
        const cardEl = parent.createDiv({ cls: "wop-tr-frame-card" });

        const imgEl = cardEl.createEl("img", {
            cls: "wop-tr-frame-img",
            attr: {
                src: this.app.vault.adapter.getResourcePath(frame.path),
                alt: frame.caption,
                loading: "lazy",
            },
        });
        imgEl.decoding = "async";

        const metaEl = cardEl.createDiv({ cls: "wop-tr-frame-meta" });
        const badgeRow = metaEl.createDiv({ cls: "wop-tr-frame-badges" });
        badgeRow.createSpan({ cls: "wop-tr-frame-kind", text: frame.kind });
        badgeRow.createSpan({ cls: "wop-tr-frame-ts", text: `[${frame.timestamp}]` });
        metaEl.createDiv({ cls: "wop-tr-frame-caption", text: frame.caption });

        const actionsRow = cardEl.createDiv({ cls: "wop-tr-inline-actions" });
        const insertBtn = actionsRow.createEl("button", {
            cls: "wop-tr-insert-img-btn",
            text: "+ Insert image",
        });
        insertBtn.addEventListener("click", (evt) => {
            evt.stopPropagation();
            void this.insertFrameIntoLeftNote(frame);
        });
    }

    private handleSelectionQuoteButton(): void {
        this.removeFloatingQuoteBtn();
        const selection = this.contentEl.ownerDocument.getSelection();
        if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
            return;
        }
        const selectedText = selection.toString().trim();
        if (!selectedText || !this.contentEl.contains(selection.anchorNode)) {
            return;
        }

        const anchorEl =
            selection.anchorNode instanceof HTMLElement
                ? selection.anchorNode
                : selection.anchorNode?.parentElement;
        const segmentEl = anchorEl?.closest<HTMLElement>(".wop-tr-segment");
        const timestamp = segmentEl?.dataset.timestamp ?? "00:00";

        const range = selection.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        const hostRect = this.contentEl.getBoundingClientRect();

        const btn = this.contentEl.createEl("button", {
            cls: "wop-tr-floating-quote-btn",
            text: "+ Quote to note",
        });
        const iconSpan = btn.createSpan({ cls: "wop-tr-btn-icon" });
        setIcon(iconSpan, "quote");
        btn.prepend(iconSpan);

        btn.style.top = `${Math.max(8, rect.bottom - hostRect.top + this.contentEl.scrollTop + 6)}px`;
        btn.style.left = `${Math.max(8, rect.left - hostRect.left)}px`;

        btn.addEventListener("mousedown", (evt) => {
            evt.preventDefault();
            evt.stopPropagation();
            void this.insertQuoteIntoLeftNote(timestamp, selectedText);
            selection.removeAllRanges();
            this.removeFloatingQuoteBtn();
        });

        this.floatingQuoteBtn = btn;
    }

    private removeFloatingQuoteBtn(): void {
        this.floatingQuoteBtn?.remove();
        this.floatingQuoteBtn = null;
    }

    private async insertTextIntoPairedNote(block: string, successOpenMsg: string, successAppendMsg: string): Promise<void> {
        if (!this.viewState) {
            return;
        }

        // Use paired left-pane MarkdownView leaf directly (avoids active-leaf null trap).
        const pairedLeaf = this.callbacks.getPairedNoteLeaf(this.viewState.notePath);
        if (pairedLeaf && pairedLeaf.view instanceof MarkdownView) {
            const editor = pairedLeaf.view.editor;
            editor.replaceSelection(block);
            new Notice(successOpenMsg);
            return;
        }

        // Fallback: append directly to the note file if the left pane was closed.
        const abstractFile = this.app.vault.getAbstractFileByPath(this.viewState.notePath);
        if (abstractFile instanceof TFile) {
            await this.app.vault.append(abstractFile, `\n${block}`);
            new Notice(successAppendMsg);
        } else {
            new Notice("Target synthesis note could not be found.");
        }
    }

    private async insertQuoteIntoLeftNote(timestamp: string, rawText: string): Promise<void> {
        const quoteBlock = `> [${timestamp}] "${rawText.replace(/\s+/g, " ").trim()}"\n\n`;
        await this.insertTextIntoPairedNote(
            quoteBlock,
            `Quoted [${timestamp}] into note.`,
            `Appended quote [${timestamp}] to note.`,
        );
    }

    private async insertFrameIntoLeftNote(frame: TranscriptFrame): Promise<void> {
        if (!this.viewState) {
            return;
        }

        const adapter = this.app.vault.adapter;
        if (!(await adapter.exists(frame.path))) {
            new Notice("Cached frame image is no longer available.");
            return;
        }

        const notePath = normalizePath(this.viewState.notePath);
        const lastSlash = notePath.lastIndexOf("/");
        const noteDir = lastSlash >= 0 ? notePath.slice(0, lastSlash) : "";
        const attachmentsFolder = noteDir ? normalizePath(`${noteDir}/Attachments`) : "Attachments";

        if (!this.app.vault.getAbstractFileByPath(attachmentsFolder)) {
            await this.app.vault.createFolder(attachmentsFolder);
        }

        const jobSlug = this.viewState.jobId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "frame";
        const tsSlug = frame.timestamp.replace(/[^0-9]/g, "-") || "00-00";
        const baseName = `${jobSlug}-${frame.id}-${tsSlug}`;

        let fileName = `${baseName}.jpg`;
        let destPath = normalizePath(`${attachmentsFolder}/${fileName}`);
        let suffix = 1;
        while (this.app.vault.getAbstractFileByPath(destPath)) {
            fileName = `${baseName}-${suffix}.jpg`;
            destPath = normalizePath(`${attachmentsFolder}/${fileName}`);
            suffix += 1;
        }

        const bytes = await adapter.readBinary(frame.path);
        await this.app.vault.createBinary(destPath, bytes);

        const embedBlock = `![[${fileName}]]\n> [${frame.timestamp}] ${frame.caption}\n\n`;
        await this.insertTextIntoPairedNote(
            embedBlock,
            `Inserted image [${frame.timestamp}] into note.`,
            `Appended image [${frame.timestamp}] to note.`,
        );
    }

    private async completeAndPurge(): Promise<void> {
        if (!this.viewState || this.isPurging) {
            return;
        }
        this.isPurging = true;
        const { jobId, cachePath, notePath } = this.viewState;
        try {
            await this.callbacks.onPurgeJob(jobId, cachePath, notePath);
            this.leaf.detach();
        } catch (err) {
            this.isPurging = false;
            new Notice(`Failed to purge transcript: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
}
