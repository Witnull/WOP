import {
    App,
    MarkdownView,
    Notice,
    SearchResult,
    TFile,
    TFolder,
    WorkspaceLeaf,
    moment,
    normalizePath,
    prepareFuzzySearch,
    renderMatches,
    setIcon,
} from "obsidian";
import { AssistantDotModule, getElectronRemote } from "../assistantDot/assistantDot";
import type { InstaNoteSettings } from "./settings";
import { safeNoteTitle } from "../../utils/vaultPaths";

interface InstaNotePluginApi {
    app: App;
    settings: {
        instaNote: InstaNoteSettings;
    };
    saveSettings: () => Promise<void>;
    addCommand: (command: { id: string; name: string; callback: () => void }) => unknown;
    registerEvent: (eventRef: unknown) => void;
    assistantDot?: AssistantDotModule;
}

interface SearchOption {
    kind: "file" | "create";
    file?: TFile;
    title: string;
    subtitle: string;
    match?: SearchResult;
    createFolder?: string;
    createTitle?: string;
}

const MAX_SEARCH_RESULTS = 6;
const NON_NOTE_FOLDER_NAMES = new Set([
    "attachments",
    "attachment",
    "assets",
    "asset",
    "images",
    "image",
    "img",
    "media",
    "files",
    "resources",
    ".obsidian",
    ".trash",
    ".git",
]);

function folderPathOfFile(file: TFile | null | undefined): string {
    const parent = file?.parent;
    if (!parent || parent.isRoot() || parent.path === "/") {
        return "";
    }
    return normalizePath(parent.path);
}

/**
 * Determines whether a folder is a "note-folder" (excludes non-note/asset folders like Attachments
 * and folders that contain zero markdown notes anywhere inside them).
 */
function isNoteFolder(folder: TFolder): boolean {
    const lower = folder.name.trim().toLowerCase();
    if (!lower || lower.startsWith(".") || NON_NOTE_FOLDER_NAMES.has(lower)) {
        return false;
    }

    const stack: TFolder[] = [folder];
    while (stack.length > 0) {
        const current = stack.pop();
        if (!current) {
            continue;
        }
        for (const child of current.children) {
            if (child instanceof TFile && child.extension.toLowerCase() === "md") {
                return true;
            }
            if (child instanceof TFolder) {
                const cLower = child.name.trim().toLowerCase();
                if (!cLower.startsWith(".") && !NON_NOTE_FOLDER_NAMES.has(cLower)) {
                    stack.push(child);
                }
            }
        }
    }
    return false;
}

function findFolderNoteFor(folder: TFolder): TFile | null {
    for (const child of folder.children) {
        if (child instanceof TFile && child.extension.toLowerCase() === "md") {
            if (child.basename === folder.name || child.basename.toLowerCase() === "index") {
                return child;
            }
        }
    }
    return null;
}

export class InstaNoteModule {
    private readonly plugin: InstaNotePluginApi;
    private readonly trackedLeaves = new WeakSet<WorkspaceLeaf>();
    private readonly breadcrumbSyncCallbacks = new Map<WorkspaceLeaf, (file: TFile) => void>();
    private readonly topbarObservers = new Map<WorkspaceLeaf, ResizeObserver>();
    private activePopoutLeaf: WorkspaceLeaf | null = null;

    constructor(plugin: InstaNotePluginApi) {
        this.plugin = plugin;
    }

    register(): void {
        this.plugin.addCommand({
            id: "wop-insta-note-open",
            name: "Insta note: Open floating popout",
            callback: () => {
                void this.openInstaNotePopout();
            },
        });

        this.plugin.registerEvent(
            this.plugin.app.workspace.on("file-open", (file) => {
                if (!file) {
                    return;
                }
                const activeLeaf = this.plugin.app.workspace.getMostRecentLeaf();
                if (activeLeaf && this.trackedLeaves.has(activeLeaf)) {
                    if (this.plugin.settings.instaNote.restoreLastTab) {
                        this.rememberOpenedFile(file);
                    }
                    this.breadcrumbSyncCallbacks.get(activeLeaf)?.(file);
                }
            }),
        );

        this.plugin.registerEvent(
            this.plugin.app.vault.on("rename", (file, oldPath) => {
                if (!(file instanceof TFile)) {
                    return;
                }
                let dirty = false;
                if (this.plugin.settings.instaNote.lastOpenedNotePath === oldPath) {
                    this.plugin.settings.instaNote.lastOpenedNotePath = file.path;
                    dirty = true;
                }
                if (this.plugin.settings.instaNote.defaultOpenPage === oldPath) {
                    this.plugin.settings.instaNote.defaultOpenPage = file.path;
                    dirty = true;
                }
                if (dirty) {
                    void this.plugin.saveSettings();
                }
            }),
        );

        this.plugin.assistantDot?.registerMode({
            id: "insta-note",
            label: "Insta Note",
            icon: "✎",
            order: 10,
            onTrigger: () => this.openInstaNotePopout(),
        });
    }

    destroy(): void {
        this.plugin.assistantDot?.unregisterMode("insta-note");
        this.breadcrumbSyncCallbacks.clear();
        this.topbarObservers.forEach((observer) => observer.disconnect());
        this.topbarObservers.clear();
        this.activePopoutLeaf = null;
    }

    async openInstaNotePopout(): Promise<void> {
        const cfg = this.plugin.settings.instaNote;
        if (!cfg.enabled) {
            new Notice("Insta Note is disabled in WOP settings.");
            return;
        }

        // Reuse and focus the existing Insta Note popout window if it is still open.
        if (this.focusExistingPopout()) {
            return;
        }

        const leaf = this.plugin.app.workspace.openPopoutLeaf({
            size: {
                width: cfg.popoutWidth,
                height: cfg.popoutHeight,
            },
        });
        this.activePopoutLeaf = leaf;
        this.trackedLeaves.add(leaf);

        const initialFile = this.resolveInitialNote();
        if (initialFile) {
            await leaf.openFile(initialFile, { active: true });
        }

        window.setTimeout(() => {
            this.configurePopoutWindow(leaf);
            this.mountNavigator(leaf, initialFile);
        }, 60);
    }

    private focusExistingPopout(): boolean {
        const leaf = this.activePopoutLeaf;
        if (!leaf) {
            return false;
        }

        let container: HTMLElement | null = null;
        try {
            container = this.getLeafContainer(leaf);
        } catch {
            this.activePopoutLeaf = null;
            return false;
        }

        if (!container?.isConnected) {
            this.activePopoutLeaf = null;
            return false;
        }

        const leafWin = (container as HTMLElement & { win?: Window }).win;
        if (!leafWin || leafWin.closed) {
            this.activePopoutLeaf = null;
            return false;
        }

        const remote = getElectronRemote(leafWin);
        if (remote) {
            try {
                const browserWin = remote.getCurrentWindow();
                if (browserWin.isDestroyed()) {
                    this.activePopoutLeaf = null;
                    return false;
                }
                if (browserWin.isMinimized()) {
                    browserWin.restore();
                }
                browserWin.show();
                const stayOnTop = this.plugin.settings.instaNote.alwaysOnTop;
                browserWin.setAlwaysOnTop(true, "floating");
                browserWin.focus();
                if (!stayOnTop) {
                    browserWin.setAlwaysOnTop(false);
                }
            } catch {
                leafWin.focus();
            }
        } else {
            leafWin.focus();
        }

        this.plugin.app.workspace.setActiveLeaf(leaf, { focus: true });
        return true;
    }

    private resolveInitialNote(): TFile | null {
        const cfg = this.plugin.settings.instaNote;

        if (cfg.restoreLastTab && cfg.lastOpenedNotePath) {
            const restored = this.resolveVaultNote(cfg.lastOpenedNotePath);
            if (restored) {
                return restored;
            }
        }

        if (cfg.defaultOpenPage) {
            return this.resolveVaultNote(cfg.defaultOpenPage);
        }

        return null;
    }

    private resolveVaultNote(rawPath: string): TFile | null {
        const cleaned = rawPath.trim();
        if (!cleaned) {
            return null;
        }

        const normalized = normalizePath(cleaned);
        const direct = this.plugin.app.vault.getAbstractFileByPath(normalized);
        if (direct instanceof TFile) {
            return direct;
        }

        if (!normalized.toLowerCase().endsWith(".md")) {
            const withExt = this.plugin.app.vault.getAbstractFileByPath(`${normalized}.md`);
            if (withExt instanceof TFile) {
                return withExt;
            }
        }

        return this.plugin.app.metadataCache.getFirstLinkpathDest(cleaned, "");
    }

    private rememberOpenedFile(file: TFile): void {
        if (this.plugin.settings.instaNote.lastOpenedNotePath === file.path) {
            return;
        }
        this.plugin.settings.instaNote.lastOpenedNotePath = file.path;
        void this.plugin.saveSettings();
    }

    private getLeafContainer(leaf: WorkspaceLeaf): HTMLElement {
        return leaf.view.containerEl.closest<HTMLElement>(".workspace-leaf") ?? leaf.view.containerEl;
    }

    private configurePopoutWindow(leaf: WorkspaceLeaf): void {
        const cfg = this.plugin.settings.instaNote;
        const leafWin = (this.getLeafContainer(leaf) as HTMLElement & { win?: Window }).win ?? window;
        const remote = getElectronRemote(leafWin);
        if (!remote) {
            return;
        }

        try {
            const browserWin = remote.getCurrentWindow();
            browserWin.setResizable?.(true);
            browserWin.setAlwaysOnTop(cfg.alwaysOnTop, "floating");
            browserWin.setOpacity?.(cfg.opacity);
            if (browserWin.isMinimized()) {
                browserWin.restore();
            }
            browserWin.show();
            browserWin.focus();

            if (cfg.rememberSize) {
                let saveTimer: number | null = null;
                browserWin.on("resize", () => {
                    if (saveTimer !== null) {
                        window.clearTimeout(saveTimer);
                    }
                    saveTimer = window.setTimeout(() => {
                        if (browserWin.isDestroyed()) {
                            return;
                        }
                        const bounds = browserWin.getBounds();
                        if (bounds.width >= 280 && bounds.height >= 240) {
                            this.plugin.settings.instaNote.popoutWidth = bounds.width;
                            this.plugin.settings.instaNote.popoutHeight = bounds.height;
                            void this.plugin.saveSettings();
                        }
                    }, 350);
                });
            }

            browserWin.on("close", () => {
                if (this.activePopoutLeaf === leaf) {
                    this.activePopoutLeaf = null;
                }
                this.breadcrumbSyncCallbacks.delete(leaf);
                this.topbarObservers.get(leaf)?.disconnect();
                this.topbarObservers.delete(leaf);
                let dirty = false;
                if (this.plugin.settings.instaNote.rememberSize && !browserWin.isDestroyed()) {
                    const bounds = browserWin.getBounds();
                    if (bounds.width >= 280 && bounds.height >= 240) {
                        this.plugin.settings.instaNote.popoutWidth = bounds.width;
                        this.plugin.settings.instaNote.popoutHeight = bounds.height;
                        dirty = true;
                    }
                }
                if (this.plugin.settings.instaNote.restoreLastTab && leaf.view instanceof MarkdownView && leaf.view.file) {
                    this.plugin.settings.instaNote.lastOpenedNotePath = leaf.view.file.path;
                    dirty = true;
                }
                if (dirty) {
                    void this.plugin.saveSettings();
                }
            });
        } catch {
            // Gracefully ignore if Electron window controls are restricted.
        }
    }

    /**
     * Mounts the N-layer breadcrumb fast navigator + integrated layer browser page
     * directly inside the Insta Note popout leaf.
     */
    private mountNavigator(leaf: WorkspaceLeaf, initialFile: TFile | null): void {
        const leafEl = this.getLeafContainer(leaf);
        if (!leafEl) {
            return;
        }

        leafEl.querySelector(".wop-instanote-bar")?.remove();
        leafEl.querySelector(".wop-instanote-reveal-tab")?.remove();
        this.topbarObservers.get(leaf)?.disconnect();
        leafEl.querySelector(".wop-instanote-layer-page")?.remove();

        const doc = leafEl.ownerDocument;
        let currentLayerPath = initialFile
            ? folderPathOfFile(initialFile)
            : this.plugin.settings.instaNote.defaultFolder;
        let isLayerPageOpen = !initialFile;

        // Top Bar: [N-Layer Breadcrumbs] [Quick Search] [Opacity + Pin]
        const barEl = doc.createElement("div");
        barEl.className = "wop-instanote-bar";

        const topRow = doc.createElement("div");
        topRow.className = "wop-instanote-top-row";

        const breadcrumbsEl = doc.createElement("div");
        breadcrumbsEl.className = "wop-instanote-breadcrumbs";

        const controlsEl = doc.createElement("div");
        controlsEl.className = "wop-instanote-controls";

        // Quick Search toggle/input
        const searchWrap = doc.createElement("div");
        searchWrap.className = "wop-instanote-search-wrap";

        const inputEl = doc.createElement("input");
        inputEl.className = "wop-instanote-input";
        inputEl.type = "text";
        inputEl.placeholder = "Quick search...";
        searchWrap.appendChild(inputEl);

        const resultsEl = doc.createElement("div");
        resultsEl.className = "wop-instanote-results";
        searchWrap.appendChild(resultsEl);

        // Opacity slider
        const opacityWrap = doc.createElement("label");
        opacityWrap.className = "wop-instanote-opacity-wrap";
        opacityWrap.title = "Window transparency";

        const opacityIcon = doc.createElement("span");
        opacityIcon.className = "wop-instanote-icon";
        setIcon(opacityIcon, "contrast");
        opacityWrap.appendChild(opacityIcon);

        const opacitySlider = doc.createElement("input");
        opacitySlider.className = "wop-instanote-opacity-slider";
        opacitySlider.type = "range";
        opacitySlider.min = "0.3";
        opacitySlider.max = "1";
        opacitySlider.step = "0.05";
        opacitySlider.value = String(this.plugin.settings.instaNote.opacity);
        opacityWrap.appendChild(opacitySlider);

        const opacityValEl = doc.createElement("span");
        opacityValEl.className = "wop-instanote-opacity-value";
        opacityValEl.textContent = `${Math.round(this.plugin.settings.instaNote.opacity * 100)}%`;
        opacityWrap.appendChild(opacityValEl);

        opacitySlider.addEventListener("input", () => {
            const val = Math.max(0.3, Math.min(1, Number(opacitySlider.value) || 0.95));
            this.applyPopoutOpacity(leaf, val);
            this.plugin.settings.instaNote.opacity = val;
            opacityValEl.textContent = `${Math.round(val * 100)}%`;
        });
        opacitySlider.addEventListener("change", () => {
            void this.plugin.saveSettings();
        });

        const pinBtn = doc.createElement("button");
        pinBtn.className = "clickable-icon wop-instanote-pin-btn";
        pinBtn.type = "button";
        pinBtn.title = "Toggle always on top";
        let pinned = this.plugin.settings.instaNote.alwaysOnTop;
        pinBtn.classList.toggle("is-active", pinned);
        setIcon(pinBtn, "pin");

        pinBtn.addEventListener("click", () => {
            pinned = !pinned;
            pinBtn.classList.toggle("is-active", pinned);
            this.applyPopoutAlwaysOnTop(leaf, pinned);
            this.plugin.settings.instaNote.alwaysOnTop = pinned;
            void this.plugin.saveSettings();
        });

        // Hide topbar toggle button
        const hideBarBtn = doc.createElement("button");
        hideBarBtn.className = "clickable-icon wop-instanote-hide-btn";
        hideBarBtn.type = "button";
        hideBarBtn.title = "Hide top bar";
        hideBarBtn.setAttribute("aria-label", "Hide top bar");
        setIcon(hideBarBtn, "chevron-up");
        hideBarBtn.createSpan({ text: "Hide", cls: "wop-instanote-hide-label" });

        // Tiny floating reveal tab shown only when topbar is hidden
        const revealTabBtn = doc.createElement("button");
        revealTabBtn.className = "clickable-icon wop-instanote-reveal-tab";
        revealTabBtn.type = "button";
        revealTabBtn.title = "Show Insta Note top bar";
        setIcon(revealTabBtn, "chevron-down");

        let manualBarPreference: "shown" | "hidden" | null = null;
        const setBarHidden = (hidden: boolean): void => {
            barEl.classList.toggle("is-hidden", hidden);
            revealTabBtn.classList.toggle("is-visible", hidden);
            leafEl.style.setProperty("--wop-instanote-topbar-height", `${hidden ? 0 : barEl.getBoundingClientRect().height}px`);
        };

        hideBarBtn.addEventListener("click", () => {
            manualBarPreference = "hidden";
            setBarHidden(true);
        });

        revealTabBtn.addEventListener("click", () => {
            manualBarPreference = "shown";
            setBarHidden(false);
        });

        // Auto-hide top bar when the popout is scaled small (< 340px wide or < 280px tall)
        const SMALL_WIDTH_PX = 340;
        const SMALL_HEIGHT_PX = 280;
        const syncResponsiveBar = (w: number, h: number): void => {
            if (w <= 0 || h <= 0) {
                return;
            }
            const isSmall = w < SMALL_WIDTH_PX || h < SMALL_HEIGHT_PX;
            if (isSmall && manualBarPreference !== "shown") {
                setBarHidden(true);
            } else if (!isSmall && manualBarPreference !== "hidden") {
                setBarHidden(false);
            }
        };

        if (typeof ResizeObserver !== "undefined") {
            const ro = new ResizeObserver((entries) => {
                const rect = entries[0]?.contentRect;
                if (rect) {
                    syncResponsiveBar(rect.width, rect.height);
                }
            });
            ro.observe(leafEl);
            this.topbarObservers.set(leaf, ro);
            const leafWin = (leafEl as HTMLElement & { win?: Window }).win;
            leafWin?.addEventListener("unload", () => ro.disconnect(), { once: true });
        }


        controlsEl.appendChild(searchWrap);
        controlsEl.appendChild(opacityWrap);
        controlsEl.appendChild(pinBtn);
        controlsEl.appendChild(hideBarBtn);

        topRow.appendChild(breadcrumbsEl);
        topRow.appendChild(controlsEl);
        barEl.appendChild(topRow);

        // Layer Browser Page (replaces editor area while browsing any folder layer)
        const layerPageEl = doc.createElement("div");
        layerPageEl.className = "wop-instanote-layer-page";

        leafEl.insertBefore(barEl, leafEl.firstChild);
        leafEl.insertBefore(revealTabBtn, barEl.nextSibling);
        leafEl.appendChild(layerPageEl);

        const closeLayerPage = (): void => {
            isLayerPageOpen = false;
            layerPageEl.classList.remove("is-open");
        };

        const openNoteInLeaf = async (file: TFile): Promise<void> => {
            closeLayerPage();
            currentLayerPath = folderPathOfFile(file);
            renderBreadcrumbs();
            await leaf.openFile(file, { active: true });
            if (this.plugin.settings.instaNote.restoreLastTab) {
                this.rememberOpenedFile(file);
            }
        };

        const getFolderObject = (folderPath: string): TFolder => {
            if (!folderPath) {
                return this.plugin.app.vault.getRoot();
            }
            const found = this.plugin.app.vault.getAbstractFileByPath(folderPath);
            return found instanceof TFolder ? found : this.plugin.app.vault.getRoot();
        };

        const openLayerPage = (layerPath: string): void => {
            currentLayerPath = layerPath;
            isLayerPageOpen = true;
            renderBreadcrumbs();
            renderLayerPage(layerPath);
            layerPageEl.classList.add("is-open");
        };

        const renderBreadcrumbs = (): void => {
            breadcrumbsEl.empty();

            const segments = currentLayerPath ? currentLayerPath.split("/").filter(Boolean) : [];
            const layers: Array<{ label: string; path: string }> = [{ label: "Vault", path: "" }];
            let accum = "";
            for (const seg of segments) {
                accum = accum ? `${accum}/${seg}` : seg;
                layers.push({ label: seg, path: accum });
            }

            layers.forEach((layer, idx) => {
                if (idx > 0) {
                    const sep = doc.createElement("span");
                    sep.className = "wop-instanote-crumb-sep";
                    sep.textContent = "›";
                    breadcrumbsEl.appendChild(sep);
                }

                const btn = doc.createElement("button");
                btn.type = "button";
                btn.className =
                    isLayerPageOpen && layer.path === currentLayerPath
                        ? "wop-instanote-crumb is-active"
                        : "wop-instanote-crumb";
                btn.textContent = layer.label;
                btn.title = `Browse layer: ${layer.path || "(Vault root)"}`;
                btn.addEventListener("click", () => {
                    if (isLayerPageOpen && layer.path === currentLayerPath && leaf.view instanceof MarkdownView) {
                        closeLayerPage();
                        renderBreadcrumbs();
                        return;
                    }
                    openLayerPage(layer.path);
                });
                breadcrumbsEl.appendChild(btn);
            });

            // 1-click "+" right at the end of the breadcrumb trail to create a note in the current layer
            const quickAddBtn = doc.createElement("button");
            quickAddBtn.type = "button";
            quickAddBtn.className = "clickable-icon wop-instanote-crumb-add";
            quickAddBtn.title = `Create new note in ${currentLayerPath || "Vault root"}`;
            setIcon(quickAddBtn, "plus");
            quickAddBtn.addEventListener("click", () => {
                void this.createAndOpenNote(leaf, currentLayerPath).then((created) => {
                    if (created) {
                        closeLayerPage();
                        currentLayerPath = folderPathOfFile(created);
                        renderBreadcrumbs();
                    }
                });
            });
            breadcrumbsEl.appendChild(quickAddBtn);
        };

        const renderLayerPage = (layerPath: string): void => {
            layerPageEl.empty();
            const folder = getFolderObject(layerPath);

            // Header: current layer title + inline "Create new note at this layer" bar + Back to note button
            const headerEl = layerPageEl.createDiv({ cls: "wop-instanote-layer-header" });
            const titleEl = headerEl.createDiv({ cls: "wop-instanote-layer-title" });
            titleEl.setText(layerPath || "Vault root");

            if (leaf.view instanceof MarkdownView && leaf.view.file) {
                const backBtn = headerEl.createEl("button", {
                    cls: "wop-instanote-layer-back",
                    text: "Back to note",
                });
                backBtn.addEventListener("click", () => {
                    closeLayerPage();
                    renderBreadcrumbs();
                });
            }

            // Inline create bar so user can stop at ANY layer and create a new note or folder immediately
            const createRow = layerPageEl.createDiv({ cls: "wop-instanote-layer-create" });
            const newTitleInput = createRow.createEl("input", {
                cls: "wop-instanote-layer-create-input",
                type: "text",
                placeholder: `New note title in ${layerPath || "Vault root"} (or leave blank for timestamp)...`,
            });
            const createNoteBtn = createRow.createEl("button", {
                cls: "mod-cta wop-instanote-layer-create-btn",
                text: "+ New note",
            });
            const createFolderBtn = createRow.createEl("button", {
                cls: "wop-instanote-layer-folder-btn",
                text: "+ Folder",
            });

            const doCreateNoteHere = (): void => {
                const title = newTitleInput.value.trim() || undefined;
                void this.createAndOpenNote(leaf, layerPath, title).then((created) => {
                    if (created) {
                        closeLayerPage();
                        currentLayerPath = folderPathOfFile(created);
                        renderBreadcrumbs();
                    }
                });
            };

            createNoteBtn.addEventListener("click", doCreateNoteHere);
            newTitleInput.addEventListener("keydown", (evt) => {
                if (evt.key === "Enter") {
                    evt.preventDefault();
                    doCreateNoteHere();
                } else if (evt.key === "Escape") {
                    closeLayerPage();
                    renderBreadcrumbs();
                }
            });

            createFolderBtn.addEventListener("click", () => {
                const rawName = newTitleInput.value.trim();
                if (!rawName) {
                    new Notice("Type a folder name in the input box first.");
                    newTitleInput.focus();
                    return;
                }
                const safeFolder = rawName.replace(/[\\/:*?"<>|]+/g, "-").trim();
                const nextPath = layerPath ? normalizePath(`${layerPath}/${safeFolder}`) : normalizePath(safeFolder);
                void this.ensureFolderPath(nextPath).then((ok) => {
                    if (ok) {
                        newTitleInput.value = "";
                        openLayerPage(nextPath);
                    }
                });
            });

            // Collect note-folders (excluding non-note folders like Attachments) & direct notes
            const noteFolders: TFolder[] = [];
            const directNotes: TFile[] = [];

            for (const child of folder.children) {
                if (child instanceof TFolder) {
                    if (isNoteFolder(child)) {
                        noteFolders.push(child);
                    }
                } else if (child instanceof TFile && child.extension.toLowerCase() === "md") {
                    directNotes.push(child);
                }
            }

            noteFolders.sort((a, b) => a.name.localeCompare(b.name));
            directNotes.sort((a, b) => b.stat.mtime - a.stat.mtime);

            const bodyEl = layerPageEl.createDiv({ cls: "wop-instanote-layer-body" });

            if (noteFolders.length > 0) {
                bodyEl.createDiv({
                    cls: "wop-instanote-layer-section",
                    text: `Folders (${noteFolders.length})`,
                });
                const folderGrid = bodyEl.createDiv({ cls: "wop-instanote-layer-list" });
                for (const sub of noteFolders) {
                    const row = folderGrid.createDiv({ cls: "wop-instanote-layer-item is-folder" });
                    const left = row.createDiv({ cls: "wop-instanote-layer-item-main" });
                    const iconEl = left.createSpan({ cls: "wop-instanote-icon" });
                    setIcon(iconEl, "folder");
                    left.createSpan({ cls: "wop-instanote-layer-item-name", text: sub.name });

                    const right = row.createDiv({ cls: "wop-instanote-layer-item-actions" });
                    const folderNote = findFolderNoteFor(sub);
                    if (folderNote) {
                        const openNoteBtn = right.createEl("button", {
                            cls: "clickable-icon",
                            title: `Open folder note '${folderNote.basename}'`,
                        });
                        setIcon(openNoteBtn, "file-text");
                        openNoteBtn.addEventListener("click", (evt) => {
                            evt.stopPropagation();
                            void openNoteInLeaf(folderNote);
                        });
                    }

                    const drillIcon = right.createSpan({ cls: "wop-instanote-icon" });
                    setIcon(drillIcon, "chevron-right");

                    row.addEventListener("click", () => {
                        openLayerPage(normalizePath(sub.path));
                    });
                }
            }

            if (directNotes.length > 0) {
                bodyEl.createDiv({
                    cls: "wop-instanote-layer-section",
                    text: `Notes (${directNotes.length})`,
                });
                const noteList = bodyEl.createDiv({ cls: "wop-instanote-layer-list" });
                const activeFilePath = leaf.view instanceof MarkdownView ? leaf.view.file?.path : undefined;

                for (const note of directNotes) {
                    const row = noteList.createDiv({
                        cls:
                            note.path === activeFilePath
                                ? "wop-instanote-layer-item is-note is-current"
                                : "wop-instanote-layer-item is-note",
                    });
                    const left = row.createDiv({ cls: "wop-instanote-layer-item-main" });
                    const iconEl = left.createSpan({ cls: "wop-instanote-icon" });
                    setIcon(iconEl, "file-text");
                    left.createSpan({ cls: "wop-instanote-layer-item-name", text: note.basename });

                    row.createSpan({
                        cls: "wop-instanote-layer-item-meta",
                        text: moment(note.stat.mtime).fromNow(),
                    });

                    row.addEventListener("click", () => {
                        void openNoteInLeaf(note);
                    });
                }
            }

            if (noteFolders.length === 0 && directNotes.length === 0) {
                bodyEl.createDiv({
                    cls: "wop-instanote-empty-row",
                    text: "No notes or note-folders in this layer yet. Create one above.",
                });
            }
        };

        // Quick Search dropdown behavior
        let searchOptions: SearchOption[] = [];
        let selectedIndex = 0;

        const hideSearchResults = (): void => {
            resultsEl.empty();
            resultsEl.classList.remove("is-open");
            searchOptions = [];
            selectedIndex = 0;
        };

        const renderSearchResults = (): void => {
            const query = inputEl.value.trim();
            resultsEl.empty();
            if (!query) {
                hideSearchResults();
                return;
            }

            const fuzzy = prepareFuzzySearch(query);
            const scored: Array<{ file: TFile; result: SearchResult; sameFolder: boolean }> = [];
            for (const file of this.plugin.app.vault.getMarkdownFiles()) {
                const match = fuzzy(file.basename) ?? fuzzy(file.path);
                if (match) {
                    scored.push({
                        file,
                        result: match,
                        sameFolder: folderPathOfFile(file) === currentLayerPath,
                    });
                }
            }

            scored.sort((a, b) => {
                if (a.sameFolder !== b.sameFolder) {
                    return a.sameFolder ? -1 : 1;
                }
                return b.result.score - a.result.score;
            });

            searchOptions = scored.slice(0, MAX_SEARCH_RESULTS).map((entry) => ({
                kind: "file",
                file: entry.file,
                title: entry.file.basename,
                subtitle: folderPathOfFile(entry.file) || "Root",
                match: entry.result,
            }));

            searchOptions.push({
                kind: "create",
                title: `+ Create "${query}"`,
                subtitle: `in ${currentLayerPath || "Vault root"}`,
                createFolder: currentLayerPath,
                createTitle: query,
            });
            selectedIndex = 0;

            searchOptions.forEach((opt, idx) => {
                const row = resultsEl.createDiv({
                    cls:
                        idx === selectedIndex
                            ? "wop-instanote-result-item is-selected"
                            : "wop-instanote-result-item",
                });
                if (opt.kind === "create") {
                    row.addClass("is-create");
                }
                const titleEl = row.createDiv({ cls: "wop-instanote-result-title" });
                if (opt.match) {
                    renderMatches(titleEl, opt.title, opt.match.matches);
                } else {
                    titleEl.setText(opt.title);
                }
                row.createDiv({ cls: "wop-instanote-result-path", text: opt.subtitle });

                row.addEventListener("mousedown", (evt) => {
                    evt.preventDefault();
                    hideSearchResults();
                    inputEl.value = "";
                    if (opt.kind === "file" && opt.file) {
                        void openNoteInLeaf(opt.file);
                    } else {
                        void this.createAndOpenNote(leaf, opt.createFolder ?? currentLayerPath, opt.createTitle).then(
                            (created) => {
                                if (created) {
                                    closeLayerPage();
                                    currentLayerPath = folderPathOfFile(created);
                                    renderBreadcrumbs();
                                }
                            },
                        );
                    }
                });
            });

            resultsEl.classList.add("is-open");
        };

        inputEl.addEventListener("input", renderSearchResults);
        inputEl.addEventListener("keydown", (evt) => {
            if (evt.key === "ArrowDown" && searchOptions.length > 0) {
                evt.preventDefault();
                selectedIndex = (selectedIndex + 1) % searchOptions.length;
                resultsEl.querySelectorAll(".wop-instanote-result-item").forEach((r, i) => {
                    r.classList.toggle("is-selected", i === selectedIndex);
                });
                return;
            }
            if (evt.key === "ArrowUp" && searchOptions.length > 0) {
                evt.preventDefault();
                selectedIndex = (selectedIndex - 1 + searchOptions.length) % searchOptions.length;
                resultsEl.querySelectorAll(".wop-instanote-result-item").forEach((r, i) => {
                    r.classList.toggle("is-selected", i === selectedIndex);
                });
                return;
            }
            if (evt.key === "Escape") {
                hideSearchResults();
                inputEl.blur();
                return;
            }
            if (evt.key === "Enter") {
                evt.preventDefault();
                const chosen = searchOptions[selectedIndex];
                const query = inputEl.value.trim();
                hideSearchResults();
                inputEl.value = "";
                if (!evt.shiftKey && chosen?.kind === "file" && chosen.file) {
                    void openNoteInLeaf(chosen.file);
                } else {
                    void this.createAndOpenNote(leaf, currentLayerPath, query || undefined).then((created) => {
                        if (created) {
                            closeLayerPage();
                            currentLayerPath = folderPathOfFile(created);
                            renderBreadcrumbs();
                        }
                    });
                }
            }
        });
        inputEl.addEventListener("blur", () => {
            window.setTimeout(hideSearchResults, 140);
        });

        this.breadcrumbSyncCallbacks.set(leaf, (openedFile) => {
            if (!isLayerPageOpen) {
                currentLayerPath = folderPathOfFile(openedFile);
                renderBreadcrumbs();
            }
        });

        renderBreadcrumbs();
        if (isLayerPageOpen) {
            openLayerPage(currentLayerPath);
        }
    }

    private applyPopoutOpacity(leaf: WorkspaceLeaf, opacity: number): void {
        const leafWin = (this.getLeafContainer(leaf) as HTMLElement & { win?: Window }).win ?? window;
        const remote = getElectronRemote(leafWin);
        try {
            remote?.getCurrentWindow().setOpacity?.(opacity);
        } catch {
            // Ignore if unavailable.
        }
    }

    private applyPopoutAlwaysOnTop(leaf: WorkspaceLeaf, alwaysOnTop: boolean): void {
        const leafWin = (this.getLeafContainer(leaf) as HTMLElement & { win?: Window }).win ?? window;
        const remote = getElectronRemote(leafWin);
        try {
            remote?.getCurrentWindow().setAlwaysOnTop(alwaysOnTop, "floating");
        } catch {
            // Ignore if unavailable.
        }
    }

    private async ensureFolderPath(folderPath: string): Promise<boolean> {
        if (!folderPath) {
            return true;
        }
        const segments = folderPath.split("/").filter(Boolean);
        let current = "";
        for (const seg of segments) {
            current = current ? `${current}/${seg}` : seg;
            const existing = this.plugin.app.vault.getAbstractFileByPath(current);
            if (!existing) {
                await this.plugin.app.vault.createFolder(current);
            } else if (!(existing instanceof TFolder)) {
                new Notice(`Cannot create folder '${folderPath}' because '${current}' is a file.`);
                return false;
            }
        }
        return true;
    }

    private async createAndOpenNote(
        leaf: WorkspaceLeaf,
        targetFolder: string,
        customTitle?: string,
    ): Promise<TFile | null> {
        const cfg = this.plugin.settings.instaNote;
        const folderPath = targetFolder ? normalizePath(targetFolder).replace(/^\/+|\/+$/g, "") : "";
        const normalizedFolder = folderPath === "/" ? "" : folderPath;

        if (!(await this.ensureFolderPath(normalizedFolder))) {
            return null;
        }

        const stamp = moment().format("YYYY-MM-DD HH-mm-ss");
        const safeBase = safeNoteTitle(
            customTitle ? customTitle : `${cfg.filenamePrefix} ${stamp}`,
            `${cfg.filenamePrefix} ${stamp}`,
        );

        const buildPath = (name: string): string =>
            normalizedFolder ? normalizePath(`${normalizedFolder}/${name}.md`) : normalizePath(`${name}.md`);

        let targetPath = buildPath(safeBase);
        let suffix = 1;
        while (this.plugin.app.vault.getAbstractFileByPath(targetPath)) {
            targetPath = buildPath(`${safeBase} (${suffix})`);
            suffix += 1;
        }

        const created = await this.plugin.app.vault.create(targetPath, "");
        await leaf.openFile(created, { active: true });
        if (cfg.restoreLastTab) {
            this.rememberOpenedFile(created);
        }
        return created;
    }
}
