import { App, Notice, Setting, TFolder, normalizePath } from "obsidian";

interface TemplateSettingsPluginApi {
    app: App;
    settings: {
        templateCommand: TemplateCommandSettings;
    };
    saveSettings: () => Promise<void>;
}

function doesTemplateFolderExist(app: App, folderPath: string): boolean {
    const normalized = normalizePath(folderPath.trim()).replace(/^\/+|\/+$/g, "");
    if (!normalized) {
        return false;
    }

    const file = app.vault.getAbstractFileByPath(normalized);
    return file instanceof TFolder;
}

export interface TemplateCommandSettings {
    enabled: boolean;
    trigger: string;
    templateFolder: string;
}

export const DEFAULT_TEMPLATE_COMMAND_SETTINGS: TemplateCommandSettings = {
    enabled: true,
    trigger: "!",
    templateFolder: "templates/",
};

export function normalizeTemplateCommandSettings(
    data: Partial<TemplateCommandSettings> | null | undefined,
): TemplateCommandSettings {
    const rawFolder = (data?.templateFolder ?? DEFAULT_TEMPLATE_COMMAND_SETTINGS.templateFolder).trim();
    const folder = rawFolder.length > 0 ? rawFolder : DEFAULT_TEMPLATE_COMMAND_SETTINGS.templateFolder;
    return {
        enabled: data?.enabled ?? DEFAULT_TEMPLATE_COMMAND_SETTINGS.enabled,
        trigger:
            (data?.trigger ?? DEFAULT_TEMPLATE_COMMAND_SETTINGS.trigger).slice(0, 1) ||
            DEFAULT_TEMPLATE_COMMAND_SETTINGS.trigger,
        templateFolder: folder,
    };
}

export class TemplateCommandSettingsRenderer {
    private readonly plugin: TemplateSettingsPluginApi;

    constructor(plugin: TemplateSettingsPluginApi) {
        this.plugin = plugin;
    }

    render(containerEl: HTMLElement): void {
        new Setting(containerEl)
            .setName("Enable template command")
            .setDesc("Turn template command suggestions on or off.")
            .addToggle((toggle) =>
                toggle.setValue(this.plugin.settings.templateCommand.enabled).onChange(async (value) => {
                    this.plugin.settings.templateCommand.enabled = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Trigger symbol")
            .setDesc("One character used to open template suggestions.")
            .addText((text) => {
                text.inputEl.addClass("wop-responsive-input");
                text.setPlaceholder("!")
                    .setValue(this.plugin.settings.templateCommand.trigger)
                    .onChange(async (value) => {
                        if (value.length > 1) {
                            new Notice("Trigger symbol must be exactly 1 character.");
                        }
                        const next = value.slice(0, 1);
                        if (!next) {
                            return;
                        }
                        if (value !== next) {
                            text.setValue(next);
                        }
                        this.plugin.settings.templateCommand.trigger = next;
                        await this.plugin.saveSettings();
                    });
                text.inputEl.addEventListener("blur", () => {
                    if (!text.getValue().trim()) {
                        text.setValue(this.plugin.settings.templateCommand.trigger);
                    }
                });
                return text;
            });

        new Setting(containerEl)
            .setName("Template folder")
            .setDesc("Folder path to scan for template files. Example: templates/")
            .addText((text) => {
                text.inputEl.addClass("wop-responsive-input");
                text.setPlaceholder("templates/")
                    .setValue(this.plugin.settings.templateCommand.templateFolder)
                    .onChange(async (value) => {
                        this.plugin.settings.templateCommand.templateFolder = value.trim();
                        await this.plugin.saveSettings();
                    });
                // Validate on blur with a non-blocking Notice instead of a modal on every keystroke.
                text.inputEl.addEventListener("blur", () => {
                    const folder = text.getValue().trim();
                    if (folder && !doesTemplateFolderExist(this.plugin.app, folder)) {
                        new Notice(`Template folder '${folder}' does not exist in your vault yet.`);
                    }
                });
                return text;
            });
    }
}
