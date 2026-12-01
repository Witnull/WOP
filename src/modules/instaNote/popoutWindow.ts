import { MarkdownView, type App, type TFile, type WorkspaceLeaf } from "obsidian";
import { getElectronRemote } from "../assistantDot/assistantDot";
import type { InstaNoteSettings } from "./settings";

interface PopoutHost {
    app: App;
    settings: { instaNote: InstaNoteSettings };
    saveSettings(): Promise<void>;
}

/** Owns the single Insta Note window, including initialization and persisted bounds. */
export class InstaNotePopoutWindow {
    private leaf: WorkspaceLeaf | null = null;
    private opening: Promise<void> | null = null;
    private disposed = false;
    private cleanup: (() => void) | null = null;

    constructor(private readonly host: PopoutHost, private readonly onClose: (leaf: WorkspaceLeaf) => void) {}

    open(prepare: (leaf: WorkspaceLeaf) => Promise<TFile | null>, mount: (leaf: WorkspaceLeaf, file: TFile | null) => void): Promise<void> {
        if (this.disposed) return Promise.resolve();
        if (this.opening) return this.opening;
        // Defer creation until after the shared promise has been assigned.
        this.opening = Promise.resolve().then(async () => {
            if (this.disposed || this.focusExisting()) return;
            const cfg = this.host.settings.instaNote;
            const leaf = this.host.app.workspace.openPopoutLeaf({
                x: cfg.rememberSize ? cfg.popoutX ?? undefined : undefined,
                y: cfg.rememberSize ? cfg.popoutY ?? undefined : undefined,
                size: { width: cfg.popoutWidth, height: cfg.popoutHeight },
            });
            this.leaf = leaf;
            leaf.getContainer().doc.documentElement.dataset.wopInstaNote = "true";
            const file = await prepare(leaf);
            await new Promise<void>((resolve) => window.setTimeout(resolve, 60));
            if (this.disposed || leaf.getContainer().win.closed) return;
            this.configure(leaf);
            mount(leaf, file);
        }).finally(() => { this.opening = null; });
        return this.opening;
    }

    destroy(): void {
        this.disposed = true;
        this.cleanup?.();
        this.cleanup = null;
        this.leaf = null;
    }

    private focusExisting(): boolean {
        const workspace = this.host.app.workspace;
        let existing: WorkspaceLeaf | null = null;
        workspace.iterateAllLeaves((candidate) => {
            if (candidate.getRoot() === workspace.rootSplit) return;
            const { win, doc } = candidate.getContainer();
            if (!win.closed && (candidate === this.leaf || doc.documentElement.dataset.wopInstaNote === "true" || doc.querySelector(".wop-instanote-bar"))) {
                existing ??= candidate;
            }
        });
        if (!existing) { this.leaf = null; return false; }
        const leaf = existing as WorkspaceLeaf;
        if (this.leaf !== leaf) {
            this.leaf = leaf;
            this.configure(leaf);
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
            } else win.focus();
        } catch { win.focus(); }
        workspace.setActiveLeaf(leaf, { focus: true });
        return true;
    }

    private configure(leaf: WorkspaceLeaf): void {
        this.cleanup?.();
        const win = leaf.getContainer().win;
        const remote = getElectronRemote(win);
        if (!remote) return;
        const browser = remote.getCurrentWindow();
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
            if (settings.popoutX === bounds.x && settings.popoutY === bounds.y && settings.popoutWidth === bounds.width && settings.popoutHeight === bounds.height) return;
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
        const closed = (): void => {
            this.cleanup?.();
            this.cleanup = null;
            this.leaf = null;
            this.onClose(leaf);
        };
        browser.on("move", changed);
        browser.on("resize", changed);
        browser.on("close", closing);
        browser.on("closed", closed);
        this.cleanup = () => {
            if (timer !== null) window.clearTimeout(timer);
            saveBounds();
            browser.removeListener?.("move", changed);
            browser.removeListener?.("resize", changed);
            browser.removeListener?.("close", closing);
            browser.removeListener?.("closed", closed);
        };
    }
}
