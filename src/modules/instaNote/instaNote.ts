import {
    App,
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
    assistantDot?: AssistantDotModule;
}

interface ScoredFileMatch {
    file: TFile;
    result: SearchResult;
}

const MAX_SUGGESTIONS = 8;

export class InstaNoteModule {
    private readonly plugin: InstaNotePluginApi;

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

        // Wait a tick for the popout WorkspaceWindow & Electron BrowserWindow to attach.
        window.setTimeout(() => {
            this.configurePopoutWindow(leaf);
            this.mountOmnibar(leaf);
        }, 60);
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
        } catch {
            // Gracefully ignore if Electron window controls are restricted.
        }
    }

    private mountOmnibar(leaf: WorkspaceLeaf): void {
        const leafEl = this.getLeafContainer(leaf);
        if (!leafEl) {
            return;
        }

        // Remove any previous omnibar if re-mounted on the same leaf.
        leafEl.querySelector(".wop-instanote-bar")?.remove();

        const barEl = leafEl.ownerDocument.createElement("div");
        barEl.className = "wop-instanote-bar";

        const searchWrap = leafEl.ownerDocument.createElement("div");
        searchWrap.className = "wop-instanote-search-wrap";

        const inputEl = leafEl.ownerDocument.createElement("input");
        inputEl.className = "wop-instanote-input";
        inputEl.type = "text";
        inputEl.placeholder = "Search vault notes or press Enter for new inbox note...";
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

        // Always-on-top pin button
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

        // Insert at the top of the workspace-leaf so it persists across file opens.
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
        };

        const renderSuggestions = (): void => {
            const query = inputEl.value.trim();
            resultsEl.empty();
            if (!query) {
                hideResults();
                return;
            }

            // Reuse Obsidian's built-in fuzzy search engine.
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
                const createHint = resultsEl.createDiv({ cls: "wop-instanote-result-item is-selected" });
                createHint.setText(`Create new note "${query}" in ${this.plugin.settings.instaNote.inboxFolder}/`);
                createHint.addEventListener("mousedown", (evt) => {
                    evt.preventDefault();
                    void this.createAndOpenInboxNote(leaf, query).then(() => {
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
                void this.createAndOpenInboxNote(leaf, query || undefined);
            }
        });

        inputEl.addEventListener("blur", () => {
            window.setTimeout(hideResults, 120);
        });

        inputEl.focus();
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

    private async createAndOpenInboxNote(leaf: WorkspaceLeaf, customTitle?: string): Promise<void> {
        const cfg = this.plugin.settings.instaNote;
        const folderPath = normalizePath(cfg.inboxFolder);

        if (folderPath && !this.plugin.app.vault.getAbstractFileByPath(folderPath)) {
            await this.plugin.app.vault.createFolder(folderPath);
        }

        // Safe Windows filename timestamp (no colons).
        const stamp = moment().format("YYYY-MM-DD HH-mm-ss");
        const safeBase = (customTitle ? customTitle : `${cfg.filenamePrefix} ${stamp}`)
            .replace(/[\\/:*?"<>|]+/g, "-")
            .trim();

        let targetPath = normalizePath(`${folderPath}/${safeBase}.md`);
        let suffix = 1;
        while (this.plugin.app.vault.getAbstractFileByPath(targetPath)) {
            targetPath = normalizePath(`${folderPath}/${safeBase} (${suffix}).md`);
            suffix += 1;
        }

        const created = await this.plugin.app.vault.create(targetPath, "");
        await leaf.openFile(created, { active: true });
    }
}
