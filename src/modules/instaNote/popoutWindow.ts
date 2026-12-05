import { MarkdownView, type App, type TFile, type WorkspaceLeaf } from "obsidian";
import { getElectronRemote } from "../assistantDot/assistantDot";
import type { InstaNoteSettings } from "./settings";

interface PopoutHost {
    app: App;
    settings: { instaNote: InstaNoteSettings };
    saveSettings(): Promise<void>;
}

const INSTA_NOTE_WINDOW_NAME = "wop-insta-note";

function getLeafElement(leaf: WorkspaceLeaf): HTMLElement | null {
    const containerEl = leaf.view?.containerEl;
    if (!containerEl) {
        return null;
    }
    return containerEl.closest<HTMLElement>(".workspace-leaf") ?? containerEl;
}

/** Owns the single Insta Note window, including initialization and persisted bounds. */
export class InstaNotePopoutWindow {
    private leaf: WorkspaceLeaf | null = null;
    private win: Window | null = null;
    private opening: Promise<void> | null = null;
    private disposed = false;
    private cleanup: (() => void) | null = null;

    constructor(
        private readonly host: PopoutHost,
        private readonly onClose: (win: Window | null, leaf: WorkspaceLeaf | null) => void,
        private readonly onSyncSettings?: () => void,
        private readonly onBeforeClose?: (win: Window) => void,
    ) {}

    getWindow(): Window | null {
        if (!this.win || this.win.closed) {
            return null;
        }
        return this.win;
    }

    open(
        prepare: (leaf: WorkspaceLeaf, isAdopted: boolean) => Promise<TFile | null>,
        mount: (leaf: WorkspaceLeaf, file: TFile | null) => void,
    ): Promise<void> {
        if (this.disposed) return Promise.resolve();
        if (this.opening) return this.opening;
        // Defer creation until after the shared promise has been assigned.
        this.opening = Promise.resolve().then(async () => {
            if (this.disposed || await this.focusExisting(prepare, mount)) return;
            const cfg = this.host.settings.instaNote;
            const leaf = this.host.app.workspace.openPopoutLeaf({
                x: cfg.rememberSize ? cfg.popoutX ?? undefined : undefined,
                y: cfg.rememberSize ? cfg.popoutY ?? undefined : undefined,
                size: { width: cfg.popoutWidth, height: cfg.popoutHeight },
            });
            this.leaf = leaf;
            this.win = leaf.getContainer().win;
            this.tagLeaf(leaf);
            const file = await prepare(leaf, false);
            await new Promise<void>((resolve) => window.setTimeout(resolve, 60));
            if (this.disposed || leaf.getContainer().win.closed) return;
            this.win = leaf.getContainer().win;
            this.tagLeaf(leaf);
            this.configure(leaf);
            mount(leaf, file);
        }).finally(() => { this.opening = null; });
        return this.opening;
    }

    reconcileAttachedLeaves(attached: ReadonlySet<WorkspaceLeaf>): void {
        if (this.opening || (!this.leaf && !this.win)) {
            return;
        }
        if (this.leaf && attached.has(this.leaf) && this.win && !this.win.closed) {
            return;
        }
        // If the originally tracked tab closed, adopt another remaining tab in the same popout window.
        if (this.win && !this.win.closed) {
            const replacement = this.findAttachedLeafInWindow(this.win, attached);
            if (replacement) {
                this.leaf = replacement;
                this.tagLeaf(replacement);
                return;
            }
        }
        const detachedWin = this.win;
        const detachedLeaf = this.leaf;
        try {
            this.cleanup?.();
        } catch {
            // Ignore cleanup errors on detached leaves.
        } finally {
            this.cleanup = null;
            this.leaf = null;
            this.win = null;
            this.onClose(detachedWin, detachedLeaf);
        }
    }

    destroy(): void {
        this.disposed = true;
        try {
            this.cleanup?.();
        } catch {
            // Ignore cleanup errors during destroy.
        } finally {
            this.cleanup = null;
            this.leaf = null;
            this.win = null;
        }
    }

    private tagLeaf(leaf: WorkspaceLeaf): void {
        const leafEl = getLeafElement(leaf);
        if (leafEl) {
            leafEl.dataset.wopInstaNoteLeaf = "true";
        }
        const container = leaf.getContainer();
        if (container.win && container.win !== window) {
            try {
                container.win.name = INSTA_NOTE_WINDOW_NAME;
            } catch {
                // Ignore if cross-context window name assignment is blocked.
            }
        }
        const rootEl = container.doc?.documentElement;
        if (rootEl) {
            rootEl.dataset.wopInstaNote = "true";
        }
    }

    private findAttachedLeafInWindow(
        targetWin: Window,
        attached?: ReadonlySet<WorkspaceLeaf>,
    ): WorkspaceLeaf | null {
        const workspace = this.host.app.workspace;
        const activeLeaf = workspace.getMostRecentLeaf();
        let fallback: WorkspaceLeaf | null = null;
        let activeMatch: WorkspaceLeaf | null = null;
        workspace.iterateAllLeaves((candidate) => {
            if (attached && !attached.has(candidate)) return;
            if (candidate.getRoot() === workspace.rootSplit) return;
            const { win } = candidate.getContainer();
            if (win !== targetWin || win.closed) return;
            if (candidate === activeLeaf) {
                activeMatch = candidate;
            }
            fallback ??= candidate;
        });
        return activeMatch ?? fallback;
    }

    private async focusExisting(
        prepare: (leaf: WorkspaceLeaf, isAdopted: boolean) => Promise<TFile | null>,
        mount: (leaf: WorkspaceLeaf, file: TFile | null) => void,
    ): Promise<boolean> {
        const workspace = this.host.app.workspace;
        const cfg = this.host.settings.instaNote;
        const savedPaths = new Set(
            [
                ...(cfg.lastOpenedTabPaths ?? []),
                cfg.lastOpenedNotePath,
            ].filter((p): p is string => Boolean(p)),
        );

        let exactMatch: WorkspaceLeaf | null = null;
        let windowMatch: WorkspaceLeaf | null = null;
        let taggedMatch: WorkspaceLeaf | null = null;
        let restoredMatch: WorkspaceLeaf | null = null;

        workspace.iterateAllLeaves((candidate) => {
            if (candidate.getRoot() === workspace.rootSplit) return;
            const container = candidate.getContainer();
            const { win } = container;
            if (!win || win === window || win.closed) return;

            if (candidate === this.leaf) {
                exactMatch = candidate;
                return;
            }
            if (this.win && win === this.win) {
                windowMatch ??= candidate;
                return;
            }

            const leafEl = getLeafElement(candidate);
            const isTaggedWindow =
                win.name === INSTA_NOTE_WINDOW_NAME
                || container.doc?.documentElement?.dataset.wopInstaNote === "true";
            if (
                isTaggedWindow
                || (leafEl && (leafEl.dataset.wopInstaNoteLeaf === "true" || leafEl.querySelector(".wop-instanote-bar")))
            ) {
                taggedMatch ??= candidate;
                return;
            }

            if (candidate.view instanceof MarkdownView && candidate.view.file && savedPaths.has(candidate.view.file.path)) {
                restoredMatch ??= candidate;
            }
        });

        const matchedLeaf = exactMatch ?? windowMatch ?? taggedMatch ?? restoredMatch;
        if (!matchedLeaf) {
            this.leaf = null;
            this.win = null;
            return false;
        }

        const matchedWin = (matchedLeaf as WorkspaceLeaf).getContainer().win;
        const leaf: WorkspaceLeaf = this.findAttachedLeafInWindow(matchedWin) ?? matchedLeaf;
        const leafWin = leaf.getContainer().win;
        const needsConfigure = this.win !== leafWin || !this.cleanup;
        this.leaf = leaf;
        if (needsConfigure) {
            this.win = leafWin;
            this.tagLeaf(leaf);
            const file = await prepare(leaf, true);
            if (this.disposed || leaf.getContainer().win.closed) return true;
            this.tagLeaf(leaf);
            this.configure(leaf);
            mount(leaf, file);
        }
        const win = leaf.getContainer().win;
        try {
            const browser = getElectronRemote(win)?.getCurrentWindow();
            if (browser && !browser.isDestroyed()) {
                if (browser.isMinimized()) browser.restore();
                browser.show();
                browser.setAlwaysOnTop(true, "floating");
                browser.focus();
                browser.setAlwaysOnTop(this.host.settings.instaNote.alwaysOnTop, "floating");
                browser.setOpacity?.(this.host.settings.instaNote.opacity);
            } else {
                win.focus();
            }
        } catch {
            win.focus();
        }
        this.onSyncSettings?.();
        workspace.setActiveLeaf(leaf, { focus: true });
        return true;
    }

    private configure(leaf: WorkspaceLeaf): void {
        try {
            this.cleanup?.();
        } catch {
            // Ignore errors from previous cleanup.
        }
        this.cleanup = null;

        const win = leaf.getContainer().win;
        let closedHandled = false;
        const closed = (): void => {
            if (closedHandled) return;
            closedHandled = true;
            try {
                this.cleanup?.();
            } catch {
                // Ignore cleanup errors on destroyed windows.
            } finally {
                this.cleanup = null;
                if (this.win === win) {
                    this.leaf = null;
                    this.win = null;
                }
                this.onClose(win, leaf);
            }
        };

        win.addEventListener("unload", closed, { once: true });

        const remote = getElectronRemote(win);
        if (!remote) {
            this.cleanup = () => {
                win.removeEventListener("unload", closed);
            };
            return;
        }
        const browser = remote.getCurrentWindow();
        if (!browser || browser.isDestroyed()) {
            this.cleanup = () => {
                win.removeEventListener("unload", closed);
            };
            return;
        }

        const cfg = this.host.settings.instaNote;
        if (cfg.rememberSize && cfg.popoutX !== null && cfg.popoutY !== null) {
            const bounds = { x: cfg.popoutX, y: cfg.popoutY, width: cfg.popoutWidth, height: cfg.popoutHeight };
            const area = (remote.screen.getDisplayMatching?.(bounds) ?? remote.screen.getPrimaryDisplay()).workArea;
            bounds.width = Math.min(bounds.width, area.width);
            bounds.height = Math.min(bounds.height, area.height);
            bounds.x = Math.max(area.x, Math.min(bounds.x, area.x + area.width - bounds.width));
            bounds.y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - bounds.height));
            browser.setBounds(bounds);
        }
        browser.setResizable?.(true);
        browser.setAlwaysOnTop(cfg.alwaysOnTop, "floating");
        browser.setOpacity?.(cfg.opacity);
        if (browser.isMinimized()) browser.restore();
        browser.show();
        browser.focus();

        let timer: number | null = null;
        const saveBounds = (): void => {
            const settings = this.host.settings.instaNote;
            if (!settings.rememberSize || browser.isDestroyed()) return;
            const bounds = browser.getBounds();
            if (bounds.width < 280 || bounds.height < 240) return;
            if (
                settings.popoutX === bounds.x
                && settings.popoutY === bounds.y
                && settings.popoutWidth === bounds.width
                && settings.popoutHeight === bounds.height
            ) {
                return;
            }
            settings.popoutX = bounds.x;
            settings.popoutY = bounds.y;
            settings.popoutWidth = bounds.width;
            settings.popoutHeight = bounds.height;
            void this.host.saveSettings();
        };
        const changed = (): void => {
            if (timer !== null) window.clearTimeout(timer);
            timer = window.setTimeout(() => { timer = null; saveBounds(); }, 250);
        };
        const closing = (): void => {
            saveBounds();
            if (this.onBeforeClose) {
                this.onBeforeClose(win);
            } else {
                const activeLeaf = this.findAttachedLeafInWindow(win) ?? this.leaf ?? leaf;
                if (this.host.settings.instaNote.restoreLastTab && activeLeaf?.view instanceof MarkdownView && activeLeaf.view.file) {
                    this.host.settings.instaNote.lastOpenedNotePath = activeLeaf.view.file.path;
                    void this.host.saveSettings();
                }
            }
        };

        browser.on("move", changed);
        browser.on("resize", changed);
        browser.on("close", closing);
        browser.on("closed", closed);
        this.cleanup = () => {
            if (timer !== null) {
                window.clearTimeout(timer);
                timer = null;
            }
            win.removeEventListener("unload", closed);
            try {
                if (!browser.isDestroyed()) {
                    saveBounds();
                    browser.removeListener?.("move", changed);
                    browser.removeListener?.("resize", changed);
                    browser.removeListener?.("close", closing);
                    browser.removeListener?.("closed", closed);
                }
            } catch {
                // Ignore errors if BrowserWindow was already destroyed.
            }
        };
    }
}
