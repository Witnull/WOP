import {
    App,
    MarkdownView,
    Notice,
    SearchResult,
    TFile,
    WorkspaceLeaf,
    moment,
    normalizePath,
    prepareFuzzySearch,
    renderMatches,
    setIcon,
} from "obsidian";
import { AssistantDotModule, getElectronRemote } from "../assistantDot/assistantDot";
import type { InstaNoteSettings } from "./settings";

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

interface ScoredFileMatch {
    file: TFile;
    result: SearchResult;
}

const MAX_SUGGESTIONS = 8;

export class InstaNoteModule {
    private readonly plugin: InstaNotePluginApi;
    private readonly trackedLeaves = new WeakSet<WorkspaceLeaf>();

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

        // Track note changes inside any Insta Note popout leaf so the last opened tab is saved.
        this.plugin.registerEvent(
            this.plugin.app.workspace.on("file-open", (file) => {
                if (!file || !this.plugin.settings.instaNote.restoreLastTab) {
                    return;
                }
                const activeLeaf = this.plugin.app.workspace.getMostRecentLeaf();
                if (activeLeaf && this.trackedLeaves.has(activeLeaf)) {
                    this.rememberOpenedFile(file);
                }
            }),
        );

        // Keep saved tab & default page paths synced when Auto Folder Note converts/renames a note.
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
    }

    async openInstaNotePopout(): Promise<void> {
        const cfg = this.plugin.settings.instaNote;
        if (!cfg.enabled) {
            new Notice("Insta Note is disabled in WOP settings.");
            return;
        }

        const leaf = this.plugin.app.workspace.openPopoutLeaf({
            size: {
                width: cfg.popoutWidth,
                height: cfg.popoutHeight,
            },
        });
        this.trackedLeaves.add(leaf);

        // Open initial note: restored last tab (if enabled) -> configured default open page -> empty omnibar.
        const initialFile = this.resolveInitialNote();
        if (initialFile) {
            await leaf.openFile(initialFile, { active: true });
        }

        window.setTimeout(() => {
            this.configurePopoutWindow(leaf);
            this.mountOmnibar(leaf, !initialFile);
        }, 60);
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

        // Reuse Obsidian's built-in linkpath resolver for bare note names.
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

    private mountOmnibar(leaf: WorkspaceLeaf, focusOmnibar: boolean): void {
        const leafEl = this.getLeafContainer(leaf);
        if (!leafEl) {
            return;
        }

        leafEl.querySelector(".wop-instanote-bar")?.remove();

        const barEl = leafEl.ownerDocument.createElement("div");
        barEl.className = "wop-instanote-bar";

        const searchWrap = leafEl.ownerDocument.createElement("div");
        searchWrap.className = "wop-instanote-search-wrap";

        const inputEl = leafEl.ownerDocument.createElement("input");
        inputEl.className = "wop-instanote-input";
        inputEl.type = "text";
        inputEl.placeholder = "Search vault notes or press Enter for new note...";
        searchWrap.appendChild(inputEl);

        const resultsEl = leafEl.ownerDocument.createElement("div");
        resultsEl.className = "wop-instanote-results";
        searchWrap.appendChild(resultsEl);

        const controlsEl = leafEl.ownerDocument.createElement("div");
        controlsEl.className = "wop-instanote-controls";

        // Live opacity slider using Electron's native BrowserWindow.setOpacity()
        const opacityWrap = leafEl.ownerDocument.createElement("label");
        opacityWrap.className = "wop-instanote-opacity-wrap";
        opacityWrap.title = "Window transparency";

        const opacityIcon = leafEl.ownerDocument.createElement("span");
        opacityIcon.className = "wop-instanote-icon";
        setIcon(opacityIcon, "contrast");
        opacityWrap.appendChild(opacityIcon);

        const opacitySlider = leafEl.ownerDocument.createElement("input");
        opacitySlider.className = "wop-instanote-opacity-slider";
        opacitySlider.type = "range";
        opacitySlider.min = "0.3";
        opacitySlider.max = "1";
        opacitySlider.step = "0.05";
        opacitySlider.value = String(this.plugin.settings.instaNote.opacity);
        opacityWrap.appendChild(opacitySlider);

        opacitySlider.addEventListener("input", () => {
            const val = Math.max(0.3, Math.min(1, Number(opacitySlider.value) || 0.95));
            this.applyPopoutOpacity(leaf, val);
            this.plugin.settings.instaNote.opacity = val;
        });
        opacitySlider.addEventListener("change", () => {
            void this.plugin.saveSettings();
        });

        const pinBtn = leafEl.ownerDocument.createElement("button");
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

        controlsEl.appendChild(opacityWrap);
        controlsEl.appendChild(pinBtn);

        barEl.appendChild(searchWrap);
        barEl.appendChild(controlsEl);

        leafEl.insertBefore(barEl, leafEl.firstChild);

        let currentMatches: ScoredFileMatch[] = [];
        let selectedIndex = 0;

        const hideResults = (): void => {
            resultsEl.empty();
            resultsEl.classList.remove("is-open");
            currentMatches = [];
            selectedIndex = 0;
        };

        const openSelectedFile = async (file: TFile): Promise<void> => {
            hideResults();
            inputEl.value = "";
            await leaf.openFile(file, { active: true });
            if (this.plugin.settings.instaNote.restoreLastTab) {
                this.rememberOpenedFile(file);
            }
        };

        const renderSuggestions = (): void => {
            const query = inputEl.value.trim();
            resultsEl.empty();
            if (!query) {
                hideResults();
                return;
            }

            const fuzzy = prepareFuzzySearch(query);
            const files = this.plugin.app.vault.getMarkdownFiles();
            const scored: ScoredFileMatch[] = [];

            for (const file of files) {
                const match = fuzzy(file.basename) ?? fuzzy(file.path);
                if (match) {
                    scored.push({ file, result: match });
                }
            }

            scored.sort((a, b) => b.result.score - a.result.score);
            currentMatches = scored.slice(0, MAX_SUGGESTIONS);
            selectedIndex = 0;

            if (currentMatches.length === 0) {
                const destLabel = this.plugin.settings.instaNote.defaultFolder
                    ? `${this.plugin.settings.instaNote.defaultFolder}/`
                    : "vault root";
                const createHint = resultsEl.createDiv({ cls: "wop-instanote-result-item is-selected" });
                createHint.setText(`Create new note "${query}" in ${destLabel}`);
                createHint.addEventListener("mousedown", (evt) => {
                    evt.preventDefault();
                    void this.createAndOpenNote(leaf, query).then(() => {
                        hideResults();
                        inputEl.value = "";
                    });
                });
                resultsEl.classList.add("is-open");
                return;
            }

            currentMatches.forEach((entry, idx) => {
                const row = resultsEl.createDiv({
                    cls: idx === selectedIndex ? "wop-instanote-result-item is-selected" : "wop-instanote-result-item",
                });
                const titleEl = row.createDiv({ cls: "wop-instanote-result-title" });
                renderMatches(titleEl, entry.file.basename, entry.result.matches);

                const pathEl = row.createDiv({ cls: "wop-instanote-result-path" });
                pathEl.setText(entry.file.parent?.path && entry.file.parent.path !== "/" ? entry.file.parent.path : "");

                row.addEventListener("mousedown", (evt) => {
                    evt.preventDefault();
                    void openSelectedFile(entry.file);
                });
            });

            resultsEl.classList.add("is-open");
        };

        const highlightSelectedRow = (): void => {
            const rows = resultsEl.querySelectorAll(".wop-instanote-result-item");
            rows.forEach((row, idx) => {
                row.classList.toggle("is-selected", idx === selectedIndex);
            });
        };

        inputEl.addEventListener("input", renderSuggestions);

        inputEl.addEventListener("keydown", (evt) => {
            if (evt.key === "ArrowDown" && currentMatches.length > 0) {
                evt.preventDefault();
                selectedIndex = (selectedIndex + 1) % currentMatches.length;
                highlightSelectedRow();
                return;
            }
            if (evt.key === "ArrowUp" && currentMatches.length > 0) {
                evt.preventDefault();
                selectedIndex = (selectedIndex - 1 + currentMatches.length) % currentMatches.length;
                highlightSelectedRow();
                return;
            }
            if (evt.key === "Escape") {
                hideResults();
                inputEl.blur();
                return;
            }
            if (evt.key === "Enter") {
                evt.preventDefault();
                const query = inputEl.value.trim();
                const chosen = currentMatches[selectedIndex];
                if (query && chosen) {
                    void openSelectedFile(chosen.file);
                    return;
                }
                hideResults();
                inputEl.value = "";
                void this.createAndOpenNote(leaf, query || undefined);
            }
        });

        inputEl.addEventListener("blur", () => {
            window.setTimeout(hideResults, 120);
        });

        if (focusOmnibar) {
            inputEl.focus();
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

    private async createAndOpenNote(leaf: WorkspaceLeaf, customTitle?: string): Promise<void> {
        const cfg = this.plugin.settings.instaNote;
        const folderPath = cfg.defaultFolder ? normalizePath(cfg.defaultFolder) : "";

        if (folderPath && !this.plugin.app.vault.getAbstractFileByPath(folderPath)) {
            await this.plugin.app.vault.createFolder(folderPath);
        }

        const stamp = moment().format("YYYY-MM-DD HH-mm-ss");
        const safeBase = (customTitle ? customTitle : `${cfg.filenamePrefix} ${stamp}`)
            .replace(/[\\/:*?"<>|]+/g, "-")
            .trim();

        const buildPath = (name: string): string =>
            folderPath ? normalizePath(`${folderPath}/${name}.md`) : normalizePath(`${name}.md`);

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
    }
}
