import { Setting } from "obsidian";
import type MyPlugin from "../../main";
import { safeNoteTitle } from "../../utils/vaultPaths";
import { addVaultNotePickerSetting } from "../../utils/vaultPickers";

export type FolderNoteStorageMode = "inside-same-name" | "inside-index";

export interface autoFolderNoteAndRenameSettings {
    enabled: boolean;
    /** Folder notes core (lostpaul/obsidian-folder-notes) */
    storageMode: FolderNoteStorageMode;
    indexFileName: string;
    hideFolderNotesInExplorer: boolean;
    underlineFolderWithNote: boolean;
    openOnFolderClick: boolean;
    createOnCtrlClick: boolean;
    syncRename: boolean;
    folderNoteTemplatePath: string;
    /** Auto image paste & rename */
    autoConvertOnImagePaste: boolean;
    imageNameFormat: string;
    imageAlign: "center" | "left" | "right";
}

export const DEFAULT_AUTO_FOLDER_RENAME_SETTINGS: autoFolderNoteAndRenameSettings = {
    enabled: true,
    storageMode: "inside-same-name",
    indexFileName: "index",
    hideFolderNotesInExplorer: true,
    underlineFolderWithNote: true,
    openOnFolderClick: true,
    createOnCtrlClick: true,
    syncRename: true,
    folderNoteTemplatePath: "",
    autoConvertOnImagePaste: true,
    imageNameFormat: "{noteName}_{counter}",
    imageAlign: "center",
};

export function normalizeAutoFolderNoteAndRenameSettings(
    data?: Partial<autoFolderNoteAndRenameSettings> | null,
): autoFolderNoteAndRenameSettings {
    const align =
        data?.imageAlign === "left" || data?.imageAlign === "right" ? data.imageAlign : "center";
    const storageMode: FolderNoteStorageMode =
        data?.storageMode === "inside-index" ? "inside-index" : "inside-same-name";

    return {
        enabled: data?.enabled ?? DEFAULT_AUTO_FOLDER_RENAME_SETTINGS.enabled,
        storageMode,
        indexFileName: safeNoteTitle(
            String(data?.indexFileName ?? DEFAULT_AUTO_FOLDER_RENAME_SETTINGS.indexFileName)
                .trim()
                .replace(/\.md$/i, ""),
            "index",
        ),
        hideFolderNotesInExplorer:
            data?.hideFolderNotesInExplorer ?? DEFAULT_AUTO_FOLDER_RENAME_SETTINGS.hideFolderNotesInExplorer,
        underlineFolderWithNote:
            data?.underlineFolderWithNote ?? DEFAULT_AUTO_FOLDER_RENAME_SETTINGS.underlineFolderWithNote,
        openOnFolderClick: data?.openOnFolderClick ?? DEFAULT_AUTO_FOLDER_RENAME_SETTINGS.openOnFolderClick,
        createOnCtrlClick: data?.createOnCtrlClick ?? DEFAULT_AUTO_FOLDER_RENAME_SETTINGS.createOnCtrlClick,
        syncRename: data?.syncRename ?? DEFAULT_AUTO_FOLDER_RENAME_SETTINGS.syncRename,
        folderNoteTemplatePath: String(data?.folderNoteTemplatePath ?? "").trim(),
        autoConvertOnImagePaste:
            data?.autoConvertOnImagePaste ?? DEFAULT_AUTO_FOLDER_RENAME_SETTINGS.autoConvertOnImagePaste,
        imageNameFormat:
            String(data?.imageNameFormat ?? DEFAULT_AUTO_FOLDER_RENAME_SETTINGS.imageNameFormat).trim() ||
            DEFAULT_AUTO_FOLDER_RENAME_SETTINGS.imageNameFormat,
        imageAlign: align,
    };
}

export class autoFolderNoteAndRenameSettingsRenderer {
    constructor(private readonly plugin: MyPlugin) {}

    render(containerEl: HTMLElement, refresh: () => void): void {
        const settings = this.plugin.settings.autoFolderNoteAndRename;

        new Setting(containerEl)
            .setName("Enable folder notes & image rename")
            .setDesc("Attach notes to folders (Notion-style) and organize/rename pasted images automatically.")
            .addToggle((toggle) =>
                toggle.setValue(settings.enabled).onChange(async (value) => {
                    settings.enabled = value;
                    await this.plugin.saveSettings();
                    this.plugin.autoFolderRename?.updateEnabledState();
                    refresh();
                }),
            );

        new Setting(containerEl).setName("Folder notes behavior").setHeading();

        new Setting(containerEl)
            .setName("Folder note naming strategy")
            .setDesc("Store the folder note inside the folder with the folder's own name (Folder/Folder.md) or a fixed index name.")
            .addDropdown((dropdown) =>
                dropdown
                    .addOption("inside-same-name", "Inside folder — same name (Folder/Folder.md)")
                    .addOption("inside-index", "Inside folder — index file (Folder/index.md)")
                    .setValue(settings.storageMode)
                    .onChange(async (value) => {
                        settings.storageMode = value as FolderNoteStorageMode;
                        await this.plugin.saveSettings();
                        this.plugin.autoFolderRename?.refreshExplorerDecorations();
                        refresh();
                    }),
            );

        if (settings.storageMode === "inside-index") {
            new Setting(containerEl)
                .setName("Index note name")
                .setDesc("Filename without .md extension (default: index).")
                .addText((text) => {
                    text.inputEl.addClass("wop-path-input");
                    return text
                        .setPlaceholder("index")
                        .setValue(settings.indexFileName)
                        .onChange(async (value) => {
                            settings.indexFileName = safeNoteTitle(
                                value.trim().replace(/\.md$/i, ""),
                                "index",
                            );
                            await this.plugin.saveSettings();
                            this.plugin.autoFolderRename?.refreshExplorerDecorations();
                        });
                });
        }

        new Setting(containerEl)
            .setName("Open folder note on folder click")
            .setDesc("Clicking a folder name in the file explorer opens its attached folder note (clicking the chevron still collapses/expands).")
            .addToggle((toggle) =>
                toggle.setValue(settings.openOnFolderClick).onChange(async (value) => {
                    settings.openOnFolderClick = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Ctrl+Click folder to create/open folder note")
            .setDesc("Hold Ctrl (or Cmd on macOS) and click any folder to create its folder note if missing, or open it in a new tab.")
            .addToggle((toggle) =>
                toggle.setValue(settings.createOnCtrlClick).onChange(async (value) => {
                    settings.createOnCtrlClick = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Hide folder notes in file explorer")
            .setDesc("Hide the underlying folder note file inside its folder to keep the file tree clean.")
            .addToggle((toggle) =>
                toggle.setValue(settings.hideFolderNotesInExplorer).onChange(async (value) => {
                    settings.hideFolderNotesInExplorer = value;
                    await this.plugin.saveSettings();
                    this.plugin.autoFolderRename?.refreshExplorerDecorations();
                }),
            );

        new Setting(containerEl)
            .setName("Underline folders with a folder note")
            .setDesc("Visually underline folder names in the file explorer when they have an attached folder note.")
            .addToggle((toggle) =>
                toggle.setValue(settings.underlineFolderWithNote).onChange(async (value) => {
                    settings.underlineFolderWithNote = value;
                    await this.plugin.saveSettings();
                    this.plugin.autoFolderRename?.refreshExplorerDecorations();
                }),
            );

        if (settings.storageMode === "inside-same-name") {
            new Setting(containerEl)
                .setName("Sync folder & folder note renames")
                .setDesc("Automatically keep folder and folder note names synchronized when either one is renamed.")
                .addToggle((toggle) =>
                    toggle.setValue(settings.syncRename).onChange(async (value) => {
                        settings.syncRename = value;
                        await this.plugin.saveSettings();
                    }),
                );
        }

        addVaultNotePickerSetting(containerEl, this.plugin.app, {
            name: "Folder note template",
            desc: "Optional template note copied when creating a new folder note.",
            value: settings.folderNoteTemplatePath,
            onSelect: async (notePath) => {
                settings.folderNoteTemplatePath = notePath;
                await this.plugin.saveSettings();
            },
        });

        new Setting(containerEl).setName("Pasted image organization & rename").setHeading();

        new Setting(containerEl)
            .setName("Auto-convert note to folder note on image paste")
            .setDesc("Convert a standalone note into a folder note with an Attachments/ subfolder when pasting images.")
            .addToggle((toggle) =>
                toggle.setValue(settings.autoConvertOnImagePaste).onChange(async (value) => {
                    settings.autoConvertOnImagePaste = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Default image name format")
            .setDesc("Supported placeholders: {noteName}, {counter}, {date}, {time}.")
            .addText((text) => {
                text.inputEl.addClass("wop-path-input");
                return text
                    .setValue(settings.imageNameFormat)
                    .setPlaceholder("{noteName}_{counter}")
                    .onChange(async (value) => {
                        settings.imageNameFormat = value.trim() || "{noteName}_{counter}";
                        await this.plugin.saveSettings();
                    });
            });

        new Setting(containerEl)
            .setName("Default image alignment")
            .setDesc("Default alignment preference for pasted images.")
            .addDropdown((dropdown) =>
                dropdown
                    .addOption("center", "Center")
                    .addOption("left", "Left")
                    .addOption("right", "Right")
                    .setValue(settings.imageAlign)
                    .onChange(async (value) => {
                        settings.imageAlign = value as "center" | "left" | "right";
                        await this.plugin.saveSettings();
                    }),
            );
    }
}