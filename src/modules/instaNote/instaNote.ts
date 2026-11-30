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
import { VaultFolderSuggestModal } from "../../utils/vaultPickers";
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

interface OmnibarOption {
    kind: "file" | "create";
    file?: TFile;
    title: string;
    subtitle: string;
    isSameFolder?: boolean;
    match?: SearchResult;
    createFolder?: string;
    createTitle?: string;
}

const MAX_SEARCH_RESULTS = 6;
const MAX_SIBLING_RESULTS = 12;

function folderPathOfFile(file: TFile | null | undefined): string {
    const parent = file?.parent;
    if (!parent || parent.isRoot() || parent.path === "/") {
        return "";
    }
    return normalizePath(parent.path);
}

function shortFolderLabel(folderPath: string): string {
    if (!folderPath) {
        return "Root";
    }
    const parts = folderPath.split("/").filter(Boolean);
    return parts[parts.length - 1] ?? "Root";
}

export class InstaNoteModule {
    private readonly plugin: InstaNotePluginApi;
    private readonly trackedLeaves = new WeakSet<WorkspaceLeaf>();
    private readonly folderSyncCallbacks = new Map<WorkspaceLeaf, (file: TFile) => void>();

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
                    this.folderSyncCallbacks.get(activeLeaf)?.(file);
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
        this.folderSyncCallbacks.clear();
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

        const initialFile = this.resolveInitialNote();
        if (initialFile) {
            await leaf.openFile(initialFile, { active: true });
        }

        window.setTimeout(() => {
            this.configurePopoutWindow(leaf);
            this.mountOmnibar(leaf, initialFile, !initialFile);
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
                this.folderSyncCallbacks.delete(leaf);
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

    private mountOmnibar(leaf: WorkspaceLeaf, initialFile: TFile | null, focusOmnibar: boolean): void {
        const leafEl = this.getLeafContainer(leaf);
        if (!leafEl) {
            return;
        }

        leafEl.querySelector(".wop-instanote-bar")?.remove();

        const doc = leafEl.ownerDocument;
        let activeFolderPath = initialFile
            ? folderPathOfFile(initialFile)
            : this.plugin.settings.instaNote.defaultFolder;

        const barEl = doc.createElement("div");
        barEl.className = "wop-instanote-bar";

        // 1. Active Folder Picker Chip (1-click switch target folder or create new folder)
        const folderBtn = doc.createElement("button");
        folderBtn.type = "button";
        folderBtn.className = "wop-instanote-folder-chip";
        const folderIcon = doc.createElement("span");
        folderIcon.className = "wop-instanote-icon";
        setIcon(folderIcon, "folder");
        const folderLabelEl = doc.createElement("span");
        folderLabelEl.className = "wop-instanote-folder-label";
        folderBtn.appendChild(folderIcon);
        folderBtn.appendChild(folderLabelEl);

        const updateFolderChip = (nextFolder: string): void => {
            activeFolderPath = nextFolder;
            folderLabelEl.textContent = shortFolderLabel(nextFolder);
            folderBtn.title = `Active folder: ${nextFolder || "(Vault root)"} — click to pick another folder`;
        };
        updateFolderChip(activeFolderPath);

        this.folderSyncCallbacks.set(leaf, (openedFile) => {
            updateFolderChip(folderPathOfFile(openedFile));
        });

        // 2. Quick New Note in Active Folder button (1-click)
        const newNoteBtn = doc.createElement("button");
        newNoteBtn.type = "button";
        newNoteBtn.className = "clickable-icon wop-instanote-new-btn";
        newNoteBtn.title = "New note in current folder";
        setIcon(newNoteBtn, "file-plus-2");

        // 3. Same-Folder Sibling Notes button (1-click fast switcher)
        const siblingsBtn = doc.createElement("button");
        siblingsBtn.type = "button";
        siblingsBtn.className = "clickable-icon wop-instanote-siblings-btn";
        siblingsBtn.title = "View notes in current folder";
        setIcon(siblingsBtn, "files");

        // 4. Clean Omnibar Search Input
        const searchWrap = doc.createElement("div");
        searchWrap.className = "wop-instanote-search-wrap";

        const inputEl = doc.createElement("input");
        inputEl.className = "wop-instanote-input";
        inputEl.type = "text";
        inputEl.placeholder = "Search or Folder/Note (Shift+Enter to create)...";
        searchWrap.appendChild(inputEl);

        const resultsEl = doc.createElement("div");
        resultsEl.className = "wop-instanote-results";
        searchWrap.appendChild(resultsEl);

        // 5. Right Controls: Transparency Slider + Always-on-Top Pin
        const controlsEl = doc.createElement("div");
        controlsEl.className = "wop-instanote-controls";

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

        controlsEl.appendChild(opacityWrap);
        controlsEl.appendChild(pinBtn);

        barEl.appendChild(folderBtn);
        barEl.appendChild(newNoteBtn);
        barEl.appendChild(siblingsBtn);
        barEl.appendChild(searchWrap);
        barEl.appendChild(controlsEl);

        leafEl.insertBefore(barEl, leafEl.firstChild);

        let currentOptions: OmnibarOption[] = [];
        let selectedIndex = 0;

        const hideResults = (): void => {
            resultsEl.empty();
            resultsEl.classList.remove("is-open");
            currentOptions = [];
            selectedIndex = 0;
        };

        const openSelectedFile = async (file: TFile): Promise<void> => {
            hideResults();
            inputEl.value = "";
            updateFolderChip(folderPathOfFile(file));
            await leaf.openFile(file, { active: true });
            if (this.plugin.settings.instaNote.restoreLastTab) {
                this.rememberOpenedFile(file);
            }
        };

        const parseCreateTarget = (rawQuery: string): { folder: string; title?: string } => {
            const cleaned = rawQuery.trim().replace(/\\/g, "/");
            if (!cleaned) {
                return { folder: activeFolderPath };
            }
            if (cleaned.includes("/")) {
                const idx = cleaned.lastIndexOf("/");
                const folderPart = normalizePath(cleaned.slice(0, idx).replace(/^\/+|\/+$/g, ""));
                const titlePart = cleaned.slice(idx + 1).trim();
                return {
                    folder: folderPart === "/" ? "" : folderPart,
                    title: titlePart || undefined,
                };
            }
            return { folder: activeFolderPath, title: cleaned };
        };

        const renderOptionList = (options: OmnibarOption[], sectionHeader?: string): void => {
            resultsEl.empty();
            currentOptions = options;
            selectedIndex = 0;

            if (sectionHeader) {
                resultsEl.createDiv({ cls: "wop-instanote-section-label", text: sectionHeader });
            }

            if (options.length === 0) {
                resultsEl.createDiv({
                    cls: "wop-instanote-empty-row",
                    text: `No notes in ${shortFolderLabel(activeFolderPath)} yet. Press Enter to create one.`,
                });
                resultsEl.classList.add("is-open");
                return;
            }

            const activeFilePath = leaf.view instanceof MarkdownView ? leaf.view.file?.path : undefined;

            options.forEach((opt, idx) => {
                const row = resultsEl.createDiv({
                    cls:
                        idx === selectedIndex
                            ? "wop-instanote-result-item is-selected"
                            : "wop-instanote-result-item",
                });

                if (opt.kind === "create") {
                    row.addClass("is-create");
                    row.createDiv({ cls: "wop-instanote-result-title", text: opt.title });
                    row.createDiv({ cls: "wop-instanote-result-path", text: opt.subtitle });
                    row.addEventListener("mousedown", (evt) => {
                        evt.preventDefault();
                        void this.createAndOpenNote(leaf, opt.createFolder ?? activeFolderPath, opt.createTitle).then(
                            (created) => {
                                hideResults();
                                inputEl.value = "";
                                if (created) {
                                    updateFolderChip(folderPathOfFile(created));
                                }
                            },
                        );
                    });
                    return;
                }

                const titleWrap = row.createDiv({ cls: "wop-instanote-result-title-wrap" });
                const titleEl = titleWrap.createSpan({ cls: "wop-instanote-result-title" });
                if (opt.match) {
                    renderMatches(titleEl, opt.title, opt.match.matches);
                } else {
                    titleEl.setText(opt.title);
                }
                if (opt.file && opt.file.path === activeFilePath) {
                    titleWrap.createSpan({ cls: "wop-instanote-badge is-current", text: "Open" });
                } else if (opt.isSameFolder) {
                    titleWrap.createSpan({ cls: "wop-instanote-badge", text: "Here" });
                }

                if (opt.subtitle) {
                    row.createDiv({ cls: "wop-instanote-result-path", text: opt.subtitle });
                }

                row.addEventListener("mousedown", (evt) => {
                    evt.preventDefault();
                    if (opt.file) {
                        void openSelectedFile(opt.file);
                    }
                });
            });

            resultsEl.classList.add("is-open");
        };

        const showSameFolderNotes = (): void => {
            const siblings = this.plugin.app.vault
                .getMarkdownFiles()
                .filter((f) => folderPathOfFile(f) === activeFolderPath)
                .sort((a, b) => b.stat.mtime - a.stat.mtime)
                .slice(0, MAX_SIBLING_RESULTS);

            const options: OmnibarOption[] = siblings.map((file) => ({
                kind: "file",
                file,
                title: file.basename,
                subtitle: moment(file.stat.mtime).fromNow(),
            }));

            options.push({
                kind: "create",
                title: `+ New note in ${shortFolderLabel(activeFolderPath)}`,
                subtitle: activeFolderPath || "(Vault root)",
                createFolder: activeFolderPath,
            });

            renderOptionList(
                options,
                `Notes in ${activeFolderPath || "(Vault root)"} (${siblings.length})`,
            );
        };

        const renderSearchResults = (): void => {
            const query = inputEl.value.trim();
            if (!query) {
                showSameFolderNotes();
                return;
            }

            const fuzzy = prepareFuzzySearch(query);
            const files = this.plugin.app.vault.getMarkdownFiles();
            const scored: Array<{ file: TFile; result: SearchResult; sameFolder: boolean }> = [];

            for (const file of files) {
                const match = fuzzy(file.basename) ?? fuzzy(file.path);
                if (match) {
                    scored.push({
                        file,
                        result: match,
                        sameFolder: folderPathOfFile(file) === activeFolderPath,
                    });
                }
            }

            // Boost notes in the current folder so local navigation is effortless.
            scored.sort((a, b) => {
                if (a.sameFolder !== b.sameFolder) {
                    return a.sameFolder ? -1 : 1;
                }
                return b.result.score - a.result.score;
            });

            const options: OmnibarOption[] = scored.slice(0, MAX_SEARCH_RESULTS).map((entry) => ({
                kind: "file",
                file: entry.file,
                title: entry.file.basename,
                subtitle: entry.sameFolder ? "" : shortFolderLabel(folderPathOfFile(entry.file)),
                isSameFolder: entry.sameFolder,
                match: entry.result,
            }));

            const target = parseCreateTarget(query);
            options.push({
                kind: "create",
                title: `+ Create "${target.title || "Untitled"}"`,
                subtitle: `in ${target.folder || "(Vault root)"}`,
                createFolder: target.folder,
                createTitle: target.title,
            });

            renderOptionList(options);
        };

        const highlightSelectedRow = (): void => {
            const rows = resultsEl.querySelectorAll(".wop-instanote-result-item");
            rows.forEach((row, idx) => {
                row.classList.toggle("is-selected", idx === selectedIndex);
            });
        };

        folderBtn.addEventListener("click", () => {
            new VaultFolderSuggestModal(this.plugin.app, (chosenFolder) => {
                updateFolderChip(chosenFolder);
                showSameFolderNotes();
                inputEl.focus();
            }).open();
        });

        newNoteBtn.addEventListener("click", () => {
            hideResults();
            void this.createAndOpenNote(leaf, activeFolderPath).then((created) => {
                if (created) {
                    updateFolderChip(folderPathOfFile(created));
                }
            });
        });

        siblingsBtn.addEventListener("click", () => {
            if (resultsEl.classList.contains("is-open") && !inputEl.value.trim()) {
                hideResults();
                return;
            }
            inputEl.value = "";
            inputEl.focus();
            showSameFolderNotes();
        });

        inputEl.addEventListener("focus", () => {
            if (!inputEl.value.trim()) {
                showSameFolderNotes();
            } else {
                renderSearchResults();
            }
        });

        inputEl.addEventListener("input", renderSearchResults);

        inputEl.addEventListener("keydown", (evt) => {
            if (evt.key === "ArrowDown" && currentOptions.length > 0) {
                evt.preventDefault();
                selectedIndex = (selectedIndex + 1) % currentOptions.length;
                highlightSelectedRow();
                return;
            }
            if (evt.key === "ArrowUp" && currentOptions.length > 0) {
                evt.preventDefault();
                selectedIndex = (selectedIndex - 1 + currentOptions.length) % currentOptions.length;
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

                // Shift+Enter or empty input always creates a new note in the target/current folder.
                if (evt.shiftKey || !query) {
                    const target = parseCreateTarget(query);
                    hideResults();
                    inputEl.value = "";
                    void this.createAndOpenNote(leaf, target.folder, target.title).then((created) => {
                        if (created) {
                            updateFolderChip(folderPathOfFile(created));
                        }
                    });
                    return;
                }

                const chosen = currentOptions[selectedIndex];
                if (chosen?.kind === "file" && chosen.file) {
                    void openSelectedFile(chosen.file);
                    return;
                }

                const target =
                    chosen?.kind === "create"
                        ? { folder: chosen.createFolder ?? activeFolderPath, title: chosen.createTitle }
                        : parseCreateTarget(query);
                hideResults();
                inputEl.value = "";
                void this.createAndOpenNote(leaf, target.folder, target.title).then((created) => {
                    if (created) {
                        updateFolderChip(folderPathOfFile(created));
                    }
                });
            }
        });

        inputEl.addEventListener("blur", () => {
            window.setTimeout(hideResults, 140);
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
        const safeBase = (customTitle ? customTitle : `${cfg.filenamePrefix} ${stamp}`)
            .replace(/[\\/:*?"<>|]+/g, "-")
            .trim();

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
