import {
    MarkdownView,
    Menu,
    Notice,
    TAbstractFile,
    TFile,
    TFolder,
    Vault,
    moment,
    normalizePath,
} from "obsidian";
import { safeNoteTitle } from "../../utils/vaultPaths";
import type MyPlugin from "../../main";

const IMAGE_EXTENSIONS = new Set([
    "png",
    "jpg",
    "jpeg",
    "gif",
    "webp",
    "bmp",
    "svg",
    "avif",
]);

const FILE_EXPLORER_CONTAINER_SELECTOR = ".workspace-leaf-content[data-type='file-explorer']";

type AttachmentPathFn = (
    this: Vault,
    filename: string,
    extension: string,
    file?: TFile | null,
) => Promise<string>;

interface VaultPrototypeWithAttachmentPath {
    getAvailablePathForAttachments?: AttachmentPathFn;
}

export class AutoNoteFolderNRenameModule {
    private destroyed = false;
    private patchedAttachmentPath?: AttachmentPathFn;
    private readonly processing = new Set<string>();
    private readonly reservedTargetPaths = new Set<string>();
    /** Maps exact attachment path returned by getAvailablePathForAttachments -> owning note path. */
    private readonly pendingOwnerByAttachmentPath = new Map<string, string>();
    private readonly noteConversionLocks = new Map<string, Promise<TFile>>();

    private renameQueue: Promise<void> = Promise.resolve();
    private originalAttachmentPath?: AttachmentPathFn;
    private isSyncingRename = false;
    private explorerObserver: MutationObserver | null = null;
    private decorationScheduled = false;
    private readonly pendingMutationRoots = new Set<HTMLElement>();
    private readonly boundExplorerClick = (evt: MouseEvent): void => this.handleExplorerClick(evt);

    constructor(private readonly plugin: MyPlugin) {}

    register(): void {
        this.patchAttachmentPath();

        // 1. Multi-image paste & rename handler
        this.plugin.registerEvent(
            this.plugin.app.vault.on("create", (file) => {
                void this.handleFileCreated(file);
                if (file instanceof TFile || file instanceof TFolder) {
                    this.scheduleDecorations();
                }
            }),
        );

        // 2. Folder <-> Folder Note bidirectional rename sync
        this.plugin.registerEvent(
            this.plugin.app.vault.on("rename", (file, oldPath) => {
                void this.handleVaultRename(file, oldPath);
                this.scheduleDecorations();
            }),
        );

        this.plugin.registerEvent(
            this.plugin.app.vault.on("delete", () => {
                this.scheduleDecorations();
            }),
        );

        // 3. File Explorer folder context menu (Create / Open / Delete folder note)
        this.plugin.registerEvent(
            this.plugin.app.workspace.on("file-menu", (menu: Menu, file: TAbstractFile) => {
                if (!this.plugin.settings.autoFolderNoteAndRename.enabled || !(file instanceof TFolder)) {
                    return;
                }
                if (file.isRoot()) {
                    return;
                }
                const existingNote = this.getFolderNote(file);
                if (existingNote) {
                    menu.addItem((item) =>
                        item
                            .setTitle("Open folder note")
                            .setIcon("file-text")
                            .onClick(() => {
                                void this.openFolderNote(existingNote, false);
                            }),
                    );
                    menu.addItem((item) =>
                        item
                            .setTitle("Delete folder note")
                            .setIcon("trash")
                            .onClick(() => {
                                void this.plugin.app.vault.trash(existingNote, true).then(() => {
                                    new Notice(`Deleted folder note for '${file.name}'.`);
                                    this.scheduleDecorations();
                                });
                            }),
                    );
                } else {
                    menu.addItem((item) =>
                        item
                            .setTitle("Create folder note")
                            .setIcon("file-plus")
                            .onClick(() => {
                                void this.createAndOpenFolderNote(file, false);
                            }),
                    );
                }
            }),
        );

        // 4. Capture-phase click on folder name text stops Obsidian's collapse toggle before it fires (zero stutter/conflict).
        document.addEventListener("click", this.boundExplorerClick, true);

        // 5. Command Palette utilities
        this.plugin.addCommand({
            id: "wop-folder-notes-create-all",
            name: "Folder notes: Create folder notes for all folders",
            callback: () => {
                void this.createFolderNotesForAllFolders();
            },
        });

        this.plugin.app.workspace.onLayoutReady(() => {
            this.refreshExplorerDecorations();
            this.startExplorerObserver();
        });

        this.plugin.registerEvent(
            this.plugin.app.workspace.on("layout-change", () => {
                this.startExplorerObserver();
                this.scheduleDecorations();
            }),
        );
    }

    destroy(): void {
        this.destroyed = true;
        const vault = this.plugin.app.vault as unknown as VaultPrototypeWithAttachmentPath;
        if (vault.getAvailablePathForAttachments === this.patchedAttachmentPath) {
            vault.getAvailablePathForAttachments = this.originalAttachmentPath;
        }
        document.removeEventListener("click", this.boundExplorerClick, true);
        this.pendingMutationRoots.clear();
        this.explorerObserver?.disconnect();
        this.explorerObserver = null;
        this.clearExplorerDecorations();
        this.processing.clear();
        this.reservedTargetPaths.clear();
        this.pendingOwnerByAttachmentPath.clear();
        this.noteConversionLocks.clear();
    }

    updateEnabledState(): void {
        this.refreshExplorerDecorations();
    }

    refreshExplorerDecorations(): void {
        const cfg = this.plugin.settings.autoFolderNoteAndRename;
        if (!cfg.enabled) {
            this.clearExplorerDecorations();
            return;
        }

        const folderTitleEls = document.querySelectorAll<HTMLElement>(
            `${FILE_EXPLORER_CONTAINER_SELECTOR} .nav-folder-title[data-path]`,
        );

        const hiddenNotePaths = new Set<string>();

        // Diff-toggle classes in place instead of clearing all first (prevents dropdown flicker).
        folderTitleEls.forEach((folderEl) => {
            const folderPath = folderEl.getAttribute("data-path")?.trim();
            let hasNote = false;
            if (folderPath && folderPath !== "/") {
                const folder = this.plugin.app.vault.getAbstractFileByPath(folderPath);
                if (folder instanceof TFolder) {
                    const note = this.getFolderNote(folder);
                    if (note) {
                        hasNote = true;
                        if (cfg.hideFolderNotesInExplorer) {
                            hiddenNotePaths.add(note.path);
                        }
                    }
                }
            }
            const shouldUnderline = hasNote && cfg.underlineFolderWithNote;
            if (folderEl.classList.contains("wop-has-folder-note") !== shouldUnderline) {
                folderEl.classList.toggle("wop-has-folder-note", shouldUnderline);
            }
        });

        const fileTitleEls = document.querySelectorAll<HTMLElement>(
            `${FILE_EXPLORER_CONTAINER_SELECTOR} .nav-file-title[data-path]`,
        );
        fileTitleEls.forEach((fileTitleEl) => {
            const navFile = fileTitleEl.closest<HTMLElement>(".nav-file");
            if (!navFile) {
                return;
            }
            const path = fileTitleEl.getAttribute("data-path")?.trim();
            const shouldHide = Boolean(cfg.hideFolderNotesInExplorer && path && hiddenNotePaths.has(path));
            if (navFile.classList.contains("wop-hidden-folder-note") !== shouldHide) {
                navFile.classList.toggle("wop-hidden-folder-note", shouldHide);
            }
        });
    }

    private startExplorerObserver(): void {
        if (this.explorerObserver) {
            return;
        }
        const containers = document.querySelectorAll<HTMLElement>(FILE_EXPLORER_CONTAINER_SELECTOR);
        if (containers.length === 0) {
            return;
        }
        this.explorerObserver = new MutationObserver((mutations) => {
            let hasElementAdded = false;
            for (const m of mutations) {
                for (let i = 0; i < m.addedNodes.length; i += 1) {
                    const node = m.addedNodes[i];
                    if (node instanceof HTMLElement) {
                        this.pendingMutationRoots.add(node);
                        hasElementAdded = true;
                    }
                }
            }
            if (hasElementAdded) {
                this.scheduleDecorations();
            }
        });
        containers.forEach((c) => {
            this.explorerObserver?.observe(c, { childList: true, subtree: true });
        });
    }

    private scheduleDecorations(): void {
        if (this.decorationScheduled) {
            return;
        }
        this.decorationScheduled = true;
        window.requestAnimationFrame(() => {
            this.decorationScheduled = false;
            if (this.pendingMutationRoots.size > 0) {
                const roots = Array.from(this.pendingMutationRoots);
                this.pendingMutationRoots.clear();
                this.decorateSubtrees(roots);
            } else {
                this.refreshExplorerDecorations();
            }
        });
    }

    private decorateSubtrees(roots: HTMLElement[]): void {
        const cfg = this.plugin.settings.autoFolderNoteAndRename;
        if (!cfg.enabled) {
            return;
        }
        for (const root of roots) {
            const folders = root.matches(".nav-folder-title[data-path]")
                ? [root]
                : Array.from(root.querySelectorAll<HTMLElement>(".nav-folder-title[data-path]"));
            for (const folderEl of folders) {
                const folderPath = folderEl.getAttribute("data-path")?.trim();
                let shouldUnderline = false;
                if (folderPath && folderPath !== "/") {
                    const folder = this.plugin.app.vault.getAbstractFileByPath(folderPath);
                    if (folder instanceof TFolder && this.getFolderNote(folder)) {
                        shouldUnderline = cfg.underlineFolderWithNote;
                    }
                }
                if (folderEl.classList.contains("wop-has-folder-note") !== shouldUnderline) {
                    folderEl.classList.toggle("wop-has-folder-note", shouldUnderline);
                }
            }

            if (cfg.hideFolderNotesInExplorer) {
                const files = root.matches(".nav-file-title[data-path]")
                    ? [root]
                    : Array.from(root.querySelectorAll<HTMLElement>(".nav-file-title[data-path]"));
                for (const fileTitleEl of files) {
                    const navFile = fileTitleEl.closest<HTMLElement>(".nav-file");
                    const path = fileTitleEl.getAttribute("data-path")?.trim();
                    if (!navFile || !path) {
                        continue;
                    }
                    const abstractFile = this.plugin.app.vault.getAbstractFileByPath(path);
                    const shouldHide = abstractFile instanceof TFile && this.isFolderNoteFile(abstractFile);
                    if (navFile.classList.contains("wop-hidden-folder-note") !== shouldHide) {
                        navFile.classList.toggle("wop-hidden-folder-note", shouldHide);
                    }
                }
            }
        }
    }

    private clearExplorerDecorations(): void {
        document.querySelectorAll<HTMLElement>(".wop-has-folder-note").forEach((el) => {
            el.removeClass("wop-has-folder-note");
        });
        document.querySelectorAll<HTMLElement>(".wop-hidden-folder-note").forEach((el) => {
            el.removeClass("wop-hidden-folder-note");
        });
    }

    // ===== Folder Note Core Helpers =====

    private getExpectedFolderNotePath(folder: TFolder): string {
        const cfg = this.plugin.settings.autoFolderNoteAndRename;
        const baseName = cfg.storageMode === "inside-index" ? cfg.indexFileName || "index" : folder.name;
        return normalizePath(`${folder.path}/${baseName}.md`);
    }

    private getFolderNote(folder: TFolder): TFile | null {
        const target = this.getExpectedFolderNotePath(folder);
        const found = this.plugin.app.vault.getAbstractFileByPath(target);
        return found instanceof TFile ? found : null;
    }

    private isFolderNoteFile(file: TFile): boolean {
        const parent = file.parent;
        if (!parent || parent.isRoot()) {
            return false;
        }
        const cfg = this.plugin.settings.autoFolderNoteAndRename;
        if (cfg.storageMode === "inside-index") {
            return file.basename.toLowerCase() === (cfg.indexFileName || "index").toLowerCase();
        }
        return file.basename === parent.name;
    }

    private handleExplorerClick(evt: MouseEvent): void {
        const cfg = this.plugin.settings.autoFolderNoteAndRename;
        if (!cfg.enabled) {
            return;
        }
        if (evt.button !== 0) {
            return;
        }

        const target = evt.target as HTMLElement | null;
        if (!target) {
            return;
        }

        // Never hijack clicks on the expand/collapse chevron arrow!
        if (target.closest(".nav-folder-collapse-indicator")) {
            return;
        }

        const folderTitleEl = target.closest<HTMLElement>(
            `${FILE_EXPLORER_CONTAINER_SELECTOR} .nav-folder-title[data-path]`,
        );
        if (!folderTitleEl) {
            return;
        }

        const folderPath = folderTitleEl.getAttribute("data-path")?.trim();
        if (!folderPath || folderPath === "/") {
            return;
        }

        const folder = this.plugin.app.vault.getAbstractFileByPath(folderPath);
        if (!(folder instanceof TFolder)) {
            return;
        }

        const isModClick = evt.ctrlKey || evt.metaKey;
        const existingNote = this.getFolderNote(folder);

        if (isModClick && cfg.createOnCtrlClick) {
            evt.preventDefault();
            evt.stopPropagation();
            if (existingNote) {
                void this.openFolderNote(existingNote, true);
            } else {
                void this.createAndOpenFolderNote(folder, true);
            }
            return;
        }

        if (!isModClick && cfg.openOnFolderClick && existingNote) {
            // Only open note when clicking the folder name text so arrow/row clicks cleanly toggle expand/collapse.
            if (target.closest(".nav-folder-title-content")) {
                evt.stopPropagation();
                void this.openFolderNote(existingNote, false);
            }
        }
    }

    private async openFolderNote(file: TFile, newTab: boolean): Promise<void> {
        const leaf = newTab
            ? this.plugin.app.workspace.getLeaf("tab")
            : this.plugin.app.workspace.getLeaf(false);
        await leaf.openFile(file, { active: true });
    }

    private async createAndOpenFolderNote(folder: TFolder, newTab: boolean): Promise<TFile | null> {
        const existing = this.getFolderNote(folder);
        if (existing) {
            await this.openFolderNote(existing, newTab);
            return existing;
        }

        const notePath = this.getExpectedFolderNotePath(folder);
        let initialContent = `# ${folder.name}\n\n`;

        const templatePath = this.plugin.settings.autoFolderNoteAndRename.folderNoteTemplatePath;
        if (templatePath) {
            const tplFile = this.plugin.app.vault.getAbstractFileByPath(normalizePath(templatePath));
            if (tplFile instanceof TFile) {
                try {
                    const tplRaw = await this.plugin.app.vault.cachedRead(tplFile);
                    initialContent = tplRaw
                        .replace(/\{\{title\}\}/gi, folder.name)
                        .replace(/\{\{date\}\}/gi, moment().format("YYYY-MM-DD"));
                } catch {
                    // Fallback to default heading.
                }
            }
        }

        const created = await this.plugin.app.vault.create(notePath, initialContent);
        this.scheduleDecorations();
        await this.openFolderNote(created, newTab);
        return created;
    }

    private async createFolderNotesForAllFolders(): Promise<void> {
        let createdCount = 0;
        const folders = this.plugin.app.vault
            .getAllLoadedFiles()
            .filter((f): f is TFolder => f instanceof TFolder && !f.isRoot());

        for (const folder of folders) {
            if (folder.name === "Attachments" || this.getFolderNote(folder)) {
                continue;
            }
            const notePath = this.getExpectedFolderNotePath(folder);
            await this.plugin.app.vault.create(notePath, `# ${folder.name}\n\n`);
            createdCount += 1;
        }

        this.scheduleDecorations();
        new Notice(`Created ${createdCount} folder note${createdCount === 1 ? "" : "s"}.`);
    }

    private async handleVaultRename(file: TAbstractFile, oldPath: string): Promise<void> {
        const cfg = this.plugin.settings.autoFolderNoteAndRename;
        if (!cfg.enabled || !cfg.syncRename || cfg.storageMode !== "inside-same-name" || this.isSyncingRename) {
            return;
        }

        this.isSyncingRename = true;
        try {
            if (file instanceof TFolder) {
                const oldFolderName = oldPath.split("/").pop();
                if (!oldFolderName || oldFolderName === file.name) {
                    return;
                }
                const oldNotePath = normalizePath(`${file.path}/${oldFolderName}.md`);
                const oldNote = this.plugin.app.vault.getAbstractFileByPath(oldNotePath);
                if (oldNote instanceof TFile) {
                    const newNotePath = normalizePath(`${file.path}/${file.name}.md`);
                    if (!this.plugin.app.vault.getAbstractFileByPath(newNotePath)) {
                        await this.plugin.app.fileManager.renameFile(oldNote, newNotePath);
                    }
                }
            } else if (file instanceof TFile && file.extension === "md") {
                const parent = file.parent;
                if (!parent || parent.isRoot()) {
                    return;
                }
                const oldFileBase = oldPath.split("/").pop()?.replace(/\.md$/i, "");
                const oldParentPath = oldPath.includes("/") ? oldPath.slice(0, oldPath.lastIndexOf("/")) : "";
                // Only sync if the file stayed in the same folder and previously matched its folder's name.
                if (oldParentPath === parent.path && oldFileBase === parent.name && file.basename !== parent.name) {
                    const grandParentPath = parent.parent && !parent.parent.isRoot() ? parent.parent.path : "";
                    const newFolderPath = grandParentPath
                        ? normalizePath(`${grandParentPath}/${file.basename}`)
                        : normalizePath(file.basename);
                    if (!this.plugin.app.vault.getAbstractFileByPath(newFolderPath)) {
                        await this.plugin.app.fileManager.renameFile(parent, newFolderPath);
                    }
                }
            }
        } catch (err) {
            console.error("[AutoNoteFolderNRename] sync rename error:", err);
        } finally {
            this.isSyncingRename = false;
        }
    }

    // ===== Multi-Image Paste & Rename (Multi-File Safe) =====

    private patchAttachmentPath(): void {
        const self = this;
        const vaultProto = this.plugin.app.vault as unknown as VaultPrototypeWithAttachmentPath;
        if (!vaultProto.getAvailablePathForAttachments) {
            return;
        }

        this.originalAttachmentPath = vaultProto.getAvailablePathForAttachments;

        const original = this.originalAttachmentPath;
        this.patchedAttachmentPath = async function (
            filename: string,
            extension: string,
            sourceFile?: TFile | null,
        ): Promise<string> {
            const settings = self.plugin.settings.autoFolderNoteAndRename;
            let ownerNote: TFile | null =
                sourceFile instanceof TFile ? sourceFile : self.plugin.app.workspace.getActiveFile();

            if (!self.destroyed && settings.enabled && settings.autoConvertOnImagePaste && ownerNote && ownerNote.extension === "md") {
                try {
                    const moved = await self.ensureFolderNoteSerialized(ownerNote);
                    await self.ensureAttachmentsFolder(moved);
                    ownerNote = moved;
                } catch (err) {
                    console.error("[AutoNoteFolderNRename]", err);
                }
            }

            const resolvedPath = await original.call(this, filename, extension, ownerNote);
            if (!self.destroyed && settings.enabled && ownerNote && IMAGE_EXTENSIONS.has(extension.toLowerCase())) {
                self.pendingOwnerByAttachmentPath.set(normalizePath(resolvedPath), ownerNote.path);
            }
            return resolvedPath;
        };
        vaultProto.getAvailablePathForAttachments = this.patchedAttachmentPath;
    }

    private ensureFolderNoteSerialized(note: TFile): Promise<TFile> {
        const key = note.path;
        const existingLock = this.noteConversionLocks.get(key);
        if (existingLock) {
            return existingLock;
        }

        const promise = this.ensureFolderNote(note).finally(() => {
            this.noteConversionLocks.delete(key);
        });
        this.noteConversionLocks.set(key, promise);
        return promise;
    }

    private async handleFileCreated(file: TAbstractFile): Promise<void> {
        const settings = this.plugin.settings.autoFolderNoteAndRename;
        if (this.destroyed || !settings.enabled || !(file instanceof TFile)) {
            return;
        }
        if (!IMAGE_EXTENSIONS.has(file.extension.toLowerCase())) {
            return;
        }
        if (Date.now() - file.stat.ctime > 8000) {
            return;
        }

        const normalizedPath = normalizePath(file.path);
        if (this.processing.has(normalizedPath)) {
            return;
        }

        // Resolve the EXACT owning note mapped during getAvailablePathForAttachments (multi-file safe).
        const mappedOwnerPath = this.pendingOwnerByAttachmentPath.get(normalizedPath);
        if (mappedOwnerPath) {
            this.pendingOwnerByAttachmentPath.delete(normalizedPath);
        }

        const note = this.resolveOwnerNote(mappedOwnerPath);
        if (!note) {
            return;
        }

        this.processing.add(normalizedPath);

        this.renameQueue = this.renameQueue
            .then(async () => {
                if (this.destroyed || !this.plugin.settings.autoFolderNoteAndRename.enabled) return;
                await this.renameImage(file, note);
            })
            .catch((err) => {
                console.error("[AutoNoteFolderNRename]", err);
            })
            .finally(() => {
                this.processing.delete(normalizedPath);
            });
    }

    private resolveOwnerNote(ownerPath?: string): TFile | null {
        if (ownerPath) {
            const mapped = this.plugin.app.vault.getAbstractFileByPath(ownerPath);
            if (mapped instanceof TFile) {
                return mapped;
            }
        }
        const active = this.plugin.app.workspace.getActiveFile();
        return active instanceof TFile && active.extension === "md" ? active : null;
    }

    private getAttachmentsFolderPath(note: TFile): string {
        const parent = note.parent;
        if (!parent || parent.isRoot() || !parent.path) {
            return "Attachments";
        }
        return normalizePath(`${parent.path}/Attachments`);
    }

    private async renameImage(image: TFile, note: TFile): Promise<void> {
        // Re-verify image still exists (guards against rapid delete/move).
        if (!this.plugin.app.vault.getAbstractFileByPath(image.path)) {
            return;
        }

        const attachmentFolderPath = this.getAttachmentsFolderPath(note);
        let attachmentFolder = this.plugin.app.vault.getAbstractFileByPath(attachmentFolderPath);

        if (!attachmentFolder) {
            await this.plugin.app.vault.createFolder(attachmentFolderPath);
            attachmentFolder = this.plugin.app.vault.getAbstractFileByPath(attachmentFolderPath);
        }

        if (!(attachmentFolder instanceof TFolder)) {
            return;
        }

        const newFilename = this.generateImageName(attachmentFolder, note, image.extension);
        const targetPath = normalizePath(`${attachmentFolder.path}/${newFilename}`);

        if (image.path === targetPath) {
            return;
        }

        this.reservedTargetPaths.add(targetPath);
        try {
            const oldLink = this.plugin.app.fileManager.generateMarkdownLink(image, note.path);
            await this.plugin.app.fileManager.renameFile(image, targetPath);

            const renamed = this.plugin.app.vault.getAbstractFileByPath(targetPath);
            if (!(renamed instanceof TFile)) {
                return;
            }

            const newLink = this.plugin.app.fileManager.generateMarkdownLink(renamed, note.path);
            if (oldLink === newLink) {
                return;
            }

            await this.updateNoteLink(note, oldLink, newLink);
        } finally {
            this.reservedTargetPaths.delete(targetPath);
        }
    }

    /**
     * Updates the image link inside the EXACT owning note (whether currently active in any leaf or in background).
     */
    private async updateNoteLink(note: TFile, oldLink: string, newLink: string): Promise<void> {
        for (const leaf of this.plugin.app.workspace.getLeavesOfType("markdown")) {
            if (leaf.view instanceof MarkdownView && leaf.view.file?.path === note.path) {
                const editor = leaf.view.editor;
                const content = editor.getValue();
                const matchIndex = content.indexOf(oldLink);
                if (matchIndex >= 0) {
                    const from = editor.offsetToPos(matchIndex);
                    const to = editor.offsetToPos(matchIndex + oldLink.length);
                    editor.replaceRange(newLink, from, to);
                }
                return;
            }
        }

        // Note is not currently open in an editor leaf: update atomically via vault.process.
        await this.plugin.app.vault.process(note, (data) =>
            data.includes(oldLink) ? data.replace(oldLink, newLink) : data,
        );
    }

    private async ensureFolderNote(note: TFile): Promise<TFile> {
        if (this.isFolderNoteFile(note)) {
            return note;
        }

        const parentPath = note.parent && !note.parent.isRoot() ? note.parent.path : "";
        const folderPath = parentPath
            ? normalizePath(`${parentPath}/${note.basename}`)
            : normalizePath(note.basename);

        if (!this.plugin.app.vault.getAbstractFileByPath(folderPath)) {
            await this.plugin.app.vault.createFolder(folderPath);
        }

        const cfg = this.plugin.settings.autoFolderNoteAndRename;
        const targetFileName =
            cfg.storageMode === "inside-index" ? `${cfg.indexFileName || "index"}.md` : note.name;
        const newPath = normalizePath(`${folderPath}/${targetFileName}`);

        if (note.path === newPath) {
            return note;
        }

        await this.plugin.app.fileManager.renameFile(note, newPath);
        const moved = this.plugin.app.vault.getAbstractFileByPath(newPath);
        if (!(moved instanceof TFile)) {
            throw new Error("Failed to create folder note");
        }

        this.scheduleDecorations();
        return moved;
    }

    private async ensureAttachmentsFolder(note: TFile): Promise<void> {
        const folder = this.getAttachmentsFolderPath(note);
        if (!this.plugin.app.vault.getAbstractFileByPath(folder)) {
            await this.plugin.app.vault.createFolder(folder);
        }
    }

    private generateImageName(folder: TFolder, note: TFile, ext: string): string {
        const format =
            this.plugin.settings.autoFolderNoteAndRename.imageNameFormat.trim() || "{noteName}_{counter}";
        const hasCounter = format.includes("{counter}");
        const now = moment();
        const dateStr = now.format("YYYY-MM-DD");
        const timeStr = now.format("HH-mm-ss");

        for (let counter = 1; counter <= 9999; counter++) {
            const rawStem = format
                .replace(/\{noteName\}/g, note.basename)
                .replace(/\{counter\}/g, String(counter))
                .replace(/\{date\}/g, dateStr)
                .replace(/\{time\}/g, timeStr)
                .trim();
            const safeStem = safeNoteTitle(rawStem, note.basename);
            const stem = hasCounter || counter === 1 ? safeStem : `${safeStem}_${counter}`;
            const candidate = `${stem || note.basename}.${ext}`;
            const fullPath = normalizePath(`${folder.path}/${candidate}`);

            if (
                !this.reservedTargetPaths.has(fullPath) &&
                !this.plugin.app.vault.getAbstractFileByPath(fullPath)
            ) {
                return candidate;
            }
        }

        return `${note.basename}_${Date.now()}.${ext}`;
    }
}
