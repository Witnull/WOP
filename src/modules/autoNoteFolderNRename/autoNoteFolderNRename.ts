import {
    MarkdownView,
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

type AttachmentPathFn = (this: Vault, ...args: unknown[]) => Promise<string>;

interface VaultPrototypeWithAttachmentPath {
    getAvailablePathForAttachments?: AttachmentPathFn;
}

export class AutoNoteFolderNRenameModule {
    private destroyed = false;
    private patchedAttachmentPath?: AttachmentPathFn;
    private lastNotePath: string | null = null;
    private readonly processing = new Set<string>();
    private renameQueue: Promise<void> = Promise.resolve();
    private originalAttachmentPath?: AttachmentPathFn;

    constructor(private readonly plugin: MyPlugin) {}

    register(): void {
        this.patchAttachmentPath();

        this.plugin.registerEvent(
            this.plugin.app.vault.on("create", (file) => {
                void this.handleFileCreated(file);
            }),
        );
    }

    destroy(): void {
        this.destroyed = true;
        const vault = this.plugin.app.vault as unknown as VaultPrototypeWithAttachmentPath;
        if (vault.getAvailablePathForAttachments === this.patchedAttachmentPath) {
            vault.getAvailablePathForAttachments = this.originalAttachmentPath;
        }
        this.processing.clear();
    }

    updateEnabledState(): void {
        // State is read dynamically from settings inside hooks.
    }

    private patchAttachmentPath(): void {
        const self = this;
        const vaultProto = this.plugin.app.vault as unknown as VaultPrototypeWithAttachmentPath;
        if (!vaultProto.getAvailablePathForAttachments) {
            return;
        }

        this.originalAttachmentPath = vaultProto.getAvailablePathForAttachments;

        const original = this.originalAttachmentPath;
        this.patchedAttachmentPath = async function (...args: unknown[]): Promise<string> {
            const settings = self.plugin.settings.autoFolderNoteAndRename;

            if (!self.destroyed && settings.enabled) {
                const note = self.plugin.app.workspace.getActiveFile();

                if (note && note.extension === "md") {
                    try {
                        const moved = await self.ensureFolderNote(note);
                        await self.ensureAttachmentsFolder(moved);
                        self.lastNotePath = moved.path;
                    } catch (err) {
                        console.error("[AutoNoteFolderNRename]", err);
                    }
                }
            }

            return original.apply(this, args);
        };
        vaultProto.getAvailablePathForAttachments = this.patchedAttachmentPath;
    }

    private async handleFileCreated(file: TAbstractFile): Promise<void> {
        const settings = this.plugin.settings.autoFolderNoteAndRename;
        if (this.destroyed || !settings.enabled || !(file instanceof TFile)) {
            return;
        }

        if (!IMAGE_EXTENSIONS.has(file.extension.toLowerCase())) {
            return;
        }

        // Ignore pre-existing files enumerated during vault startup.
        if (Date.now() - file.stat.ctime > 5000) {
            return;
        }

        if (this.processing.has(file.path)) {
            return;
        }

        const note = this.getTargetNote();
        if (!note) {
            return;
        }

        const trackedPath = file.path;
        this.processing.add(trackedPath);

        this.renameQueue = this.renameQueue
            .then(async () => {
                if (this.destroyed || !this.plugin.settings.autoFolderNoteAndRename.enabled) return;
                await this.renameImage(file, note);
            })
            .catch((err) => {
                console.error("[AutoNoteFolderNRename]", err);
            })
            .finally(() => {
                this.processing.delete(trackedPath);
            });
    }

    private getTargetNote(): TFile | null {
        const current = this.plugin.app.workspace.getActiveFile();
        if (current instanceof TFile && current.extension === "md") return current;
        if (this.lastNotePath) {
            const file = this.plugin.app.vault.getAbstractFileByPath(this.lastNotePath);
            if (file instanceof TFile) {
                return file;
            }
        }

        const active = this.plugin.app.workspace.getActiveFile();
        return active instanceof TFile ? active : null;
    }

    private getAttachmentsFolderPath(note: TFile): string {
        const parent = note.parent;
        if (!parent || parent.isRoot() || !parent.path) {
            return "Attachments";
        }
        return normalizePath(`${parent.path}/Attachments`);
    }

    private async renameImage(image: TFile, note: TFile): Promise<void> {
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

        const editor = this.plugin.app.workspace.getActiveFile() === note ? this.getActiveEditor() : undefined;
        if (!editor) {
            return;
        }

        const content = editor.getValue();
        const matchIndex = content.indexOf(oldLink);
        if (matchIndex < 0) {
            return;
        }

        const from = editor.offsetToPos(matchIndex);
        const to = editor.offsetToPos(matchIndex + oldLink.length);
        editor.replaceRange(newLink, from, to);
    }

    private async ensureFolderNote(note: TFile): Promise<TFile> {
        if (note.parent?.name === note.basename) {
            return note;
        }

        const parentPath = note.parent && !note.parent.isRoot() ? note.parent.path : "";
        const folderPath = parentPath ? normalizePath(`${parentPath}/${note.basename}`) : normalizePath(note.basename);

        if (!this.plugin.app.vault.getAbstractFileByPath(folderPath)) {
            await this.plugin.app.vault.createFolder(folderPath);
        }

        const newPath = normalizePath(`${folderPath}/${note.name}`);
        if (note.path === newPath) {
            return note;
        }

        await this.plugin.app.fileManager.renameFile(note, newPath);
        const moved = this.plugin.app.vault.getAbstractFileByPath(newPath);
        if (!(moved instanceof TFile)) {
            throw new Error("Failed to create folder note");
        }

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
                .replace(/[\\/:*?"<>|]+/g, "-")
                .trim();

            const safeStem = safeNoteTitle(rawStem, note.basename);
            const stem = hasCounter || counter === 1 ? safeStem : `${safeStem}_${counter}`;
            const candidate = `${stem || note.basename}.${ext}`;
            const fullPath = normalizePath(`${folder.path}/${candidate}`);

            if (!this.plugin.app.vault.getAbstractFileByPath(fullPath)) {
                return candidate;
            }
        }

        return `${note.basename}_${Date.now()}.${ext}`;
    }

    private getActiveEditor() {
        const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
        return view?.editor;
    }
}