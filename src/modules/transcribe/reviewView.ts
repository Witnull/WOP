import { ItemView, MarkdownView, Notice, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { CachedTranscriptPayload, TranscriptSegment, VIEW_TYPE_TRANSCRIPT_REVIEW } from "./types";

export interface TranscriptReviewViewState {
    jobId: string;
    cachePath: string;
    notePath: string;
}

export interface TranscriptReviewCallbacks {
    getPairedNoteLeaf: (notePath: string) => WorkspaceLeaf | null;
    onPurgeJob: (jobId: string, cachePath: string, notePath: string) => Promise<void>;
    onUserClose?: (notePath: string) => void;
}

export class TranscriptReviewView extends ItemView {
    private readonly callbacks: TranscriptReviewCallbacks;
    private viewState: TranscriptReviewViewState | null = null;
    private payload: CachedTranscriptPayload | null = null;
    private onlyHighlights = false;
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
        titleWrap.createEl("div", {
            cls: "wop-tr-subtitle",
            text: `${highlightCount} highlights • ${this.payload.segments.length} segments`,
        });

        const actionsEl = headerEl.createDiv({ cls: "wop-tr-header-actions" });
        const filterBtn = actionsEl.createEl("button", {
            cls: this.onlyHighlights ? "wop-tr-filter-btn is-active" : "wop-tr-filter-btn",
            text: this.onlyHighlights ? "Highlights only" : "All lines",
        });
        filterBtn.addEventListener("click", () => {
            this.onlyHighlights = !this.onlyHighlights;
            this.renderFromPayload();
        });

        const listEl = container.createDiv({ cls: "wop-tr-segments" });
        const visibleSegments = this.onlyHighlights
            ? this.payload.segments.filter((s) => s.highlight)
            : this.payload.segments;

        for (const seg of visibleSegments) {
            this.renderSegment(listEl, seg);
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

    private renderSegment(parent: HTMLElement, seg: TranscriptSegment): void {
        const segEl = parent.createDiv({
            cls: seg.highlight ? "wop-tr-segment is-highlight" : "wop-tr-segment",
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

    private async insertQuoteIntoLeftNote(timestamp: string, rawText: string): Promise<void> {
        if (!this.viewState) {
            return;
        }

        const quoteBlock = `> [${timestamp}] "${rawText.replace(/\s+/g, " ").trim()}"\n\n`;

        // Use paired left-pane MarkdownView leaf directly (avoids active-leaf null trap).
        const pairedLeaf = this.callbacks.getPairedNoteLeaf(this.viewState.notePath);
        if (pairedLeaf && pairedLeaf.view instanceof MarkdownView) {
            const editor = pairedLeaf.view.editor;
            editor.replaceSelection(quoteBlock);
            new Notice(`Quoted [${timestamp}] into note.`);
            return;
        }

        // Fallback: append directly to the note file if the left pane was closed.
        const abstractFile = this.app.vault.getAbstractFileByPath(this.viewState.notePath);
        if (abstractFile instanceof TFile) {
            await this.app.vault.append(abstractFile, `\n${quoteBlock}`);
            new Notice(`Appended quote [${timestamp}] to note.`);
        } else {
            new Notice("Target synthesis note could not be found.");
        }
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
