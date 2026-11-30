import { Setting } from "obsidian";
import type MyPlugin from "../../main";

export interface autoFolderNoteAndRenameSettings {
    enabled: boolean;
    imageNameFormat: string;
    imageAlign: "center" | "left" | "right";
}

export const DEFAULT_AUTO_FOLDER_RENAME_SETTINGS: autoFolderNoteAndRenameSettings = {
    enabled: true,
    imageNameFormat: "{noteName}_{counter}",
    imageAlign: "center",
};

export function normalizeAutoFolderNoteAndRenameSettings(
    data?: Partial<autoFolderNoteAndRenameSettings> | null,
): autoFolderNoteAndRenameSettings {
    const align =
        data?.imageAlign === "left" || data?.imageAlign === "right" ? data.imageAlign : "center";

    return {
        enabled: data?.enabled ?? DEFAULT_AUTO_FOLDER_RENAME_SETTINGS.enabled,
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
            .setName("Enable module")
            .setDesc("Automatically convert notes to folder notes and rename pasted images.")
            .addToggle((toggle) =>
                toggle.setValue(settings.enabled).onChange(async (value) => {
                    settings.enabled = value;
                    await this.plugin.saveSettings();
                    this.plugin.autoFolderRename?.updateEnabledState();
                    refresh();
                }),
            );

        new Setting(containerEl)
            .setName("Default image name format")
            .setDesc("Supported placeholders: {noteName}, {counter}, {date}, {time}.")
            .addText((text) => {
                text.inputEl.addClass("wop-responsive-input");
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