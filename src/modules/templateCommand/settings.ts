import { App, Notice, Setting } from "obsidian";
import { addVaultFolderPickerSetting } from "../../utils/vaultPickers";

interface TemplateSettingsPluginApi {
    app: App;
    settings: {
        templateCommand: TemplateCommandSettings;
    };
    saveSettings: () => Promise<void>;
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
    return {
        enabled: data?.enabled ?? DEFAULT_TEMPLATE_COMMAND_SETTINGS.enabled,
        trigger:
            (data?.trigger ?? DEFAULT_TEMPLATE_COMMAND_SETTINGS.trigger).slice(0, 1) ||
            DEFAULT_TEMPLATE_COMMAND_SETTINGS.trigger,
        templateFolder: rawFolder,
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

        addVaultFolderPickerSetting(containerEl, this.plugin.app, {
            name: "Template folder",
            desc: "Select an existing vault folder containing your template files.",
            value: this.plugin.settings.templateCommand.templateFolder.replace(/\/+$/, ""),
            onSelect: async (folderPath) => {
                this.plugin.settings.templateCommand.templateFolder = folderPath ? `${folderPath}/` : "";
                await this.plugin.saveSettings();
            },
        });
    }
}
