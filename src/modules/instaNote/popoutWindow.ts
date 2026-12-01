import { MarkdownView, type App, type TFile, type WorkspaceLeaf } from "obsidian";
import { getElectronRemote } from "../assistantDot/assistantDot";
import type { InstaNoteSettings } from "./settings";

interface PopoutHost {
    app: App;
    settings: { instaNote: InstaNoteSettings };
    saveSettings(): Promise<void>;
}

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
    private opening: Promise<void> | null = null;
    private disposed = false;
    private cleanup: (() => void) | null = null;

    constructor(
        private readonly host: PopoutHost,
        private readonly onClose: (leaf: WorkspaceLeaf) => void,
        private readonly onSyncSettings?: () => void,
    ) {}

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
            this.tagLeaf(leaf);
            const file = await prepare(leaf, false);
            await new Promise<void>((resolve) => window.setTimeout(resolve, 60));
            if (this.disposed || leaf.getContainer().win.closed) return;
            this.tagLeaf(leaf);
            this.configure(leaf);
            mount(leaf, file);
        }).finally(() => { this.opening = null; });
        return this.opening;
    }

    reconcileAttachedLeaves(attached: ReadonlySet<WorkspaceLeaf>): void {
        if (this.opening || !this.leaf) {
            return;
        }
        if (attached.has(this.leaf)) {
            return;
        }
        const detached = this.leaf;
        try {
            this.cleanup?.();
        } catch {
            // Ignore cleanup errors on detached leaves.
        } finally {
            this.cleanup = null;
            this.leaf = null;
            this.onClose(detached);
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
        }
    }

    private tagLeaf(leaf: WorkspaceLeaf): void {
        const leafEl = getLeafElement(leaf);
        if (leafEl) {
            leafEl.dataset.wopInstaNoteLeaf = "true";
        }
    }

    private async focusExisting(
        prepare: (leaf: WorkspaceLeaf, isAdopted: boolean) => Promise<TFile | null>,
        mount: (leaf: WorkspaceLeaf, file: TFile | null) => void,
    ): Promise<boolean> {
        const workspace = this.host.app.workspace;
        let exactMatch: WorkspaceLeaf | null = null;
        let taggedMatch: WorkspaceLeaf | null = null;
        workspace.iterateAllLeaves((candidate) => {
            if (candidate.getRoot() === workspace.rootSplit) return;
            const { win } = candidate.getContainer();
            if (win.closed) return;
            if (candidate === this.leaf) {
                exactMatch = candidate;
                return;
            }
            const leafEl = getLeafElement(candidate);
            if (leafEl && (leafEl.dataset.wopInstaNoteLeaf === "true" || leafEl.querySelector(".wop-instanote-bar"))) {
                taggedMatch ??= candidate;
            }
        });
        const existing = exactMatch ?? taggedMatch;
        if (!existing) {
            this.leaf = null;
            return false;
        }
        const leaf: WorkspaceLeaf = existing;
        if (this.leaf !== leaf) {
            this.leaf = leaf;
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
                if (this.leaf === leaf) {
                    this.leaf = null;
                }
                this.onClose(leaf);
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
            if (this.host.settings.instaNote.restoreLastTab && leaf.view instanceof MarkdownView && leaf.view.file) {
                this.host.settings.instaNote.lastOpenedNotePath = leaf.view.file.path;
                void this.host.saveSettings();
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
