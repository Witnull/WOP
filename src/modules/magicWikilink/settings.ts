import { App, Setting } from "obsidian";
import { addVaultFolderPickerSetting } from "../../utils/vaultPickers";

interface MagicWikilinkSettingsPluginApi {
    app: App;
    settings: {
        magicWikilink: MagicWikilinkSettings;
    };
    saveSettings: () => Promise<void>;
}

export interface MagicWikilinkSettings {
    enabled: boolean;
    autoConvertOnBoundary: boolean;
    minCharsForSuggest: number;
    maxSuggestions: number;
    enableSelectionCreateLink: boolean;
    newNoteFolder: string;
}

export const DEFAULT_MAGIC_WIKILINK_SETTINGS: MagicWikilinkSettings = {
    enabled: true,
    autoConvertOnBoundary: false,
    minCharsForSuggest: 2,
    maxSuggestions: 8,
    enableSelectionCreateLink: true,
    newNoteFolder: "",
};

function toNumberOrDefault(value: unknown, fallback: number): number {
    const asNumber = Number(value);
    return Number.isFinite(asNumber) ? asNumber : fallback;
}

export function normalizeMagicWikilinkSettings(
    data: Partial<MagicWikilinkSettings> | null | undefined,
): MagicWikilinkSettings {
    const minChars = Math.max(1, Math.min(12, Math.floor(toNumberOrDefault(data?.minCharsForSuggest, 2))));
    const maxSuggestions = Math.max(1, Math.min(20, Math.floor(toNumberOrDefault(data?.maxSuggestions, 8))));

    return {
        enabled: data?.enabled ?? DEFAULT_MAGIC_WIKILINK_SETTINGS.enabled,
        autoConvertOnBoundary: data?.autoConvertOnBoundary ?? DEFAULT_MAGIC_WIKILINK_SETTINGS.autoConvertOnBoundary,
        minCharsForSuggest: minChars,
        maxSuggestions,
        enableSelectionCreateLink:
            data?.enableSelectionCreateLink ?? DEFAULT_MAGIC_WIKILINK_SETTINGS.enableSelectionCreateLink,
        newNoteFolder: (data?.newNoteFolder ?? DEFAULT_MAGIC_WIKILINK_SETTINGS.newNoteFolder).trim(),
    };
}

export class MagicWikilinkSettingsRenderer {
    private readonly plugin: MagicWikilinkSettingsPluginApi;

    constructor(plugin: MagicWikilinkSettingsPluginApi) {
        this.plugin = plugin;
    }

    render(containerEl: HTMLElement, onStatusChange?: () => void): void {
        new Setting(containerEl)
            .setName("Enable magic wikilink")
            .setDesc("Turn wikilink autocomplete on or off.")
            .addToggle((toggle) =>
                toggle.setValue(this.plugin.settings.magicWikilink.enabled).onChange(async (value) => {
                    this.plugin.settings.magicWikilink.enabled = value;
                    await this.plugin.saveSettings();
                    onStatusChange?.();
                }),
            );

        new Setting(containerEl)
            .setName("Auto-convert on word boundary")
            .setDesc("Automatically convert matching note titles into wikilinks when typing a space or punctuation.")
            .addToggle((toggle) =>
                toggle.setValue(this.plugin.settings.magicWikilink.autoConvertOnBoundary).onChange(async (value) => {
                    this.plugin.settings.magicWikilink.autoConvertOnBoundary = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Minimum chars for suggestions")
            .setDesc("How many characters are needed before the suggestion popup appears (1–12).")
            .addText((text) => {
                text.inputEl.addClass("wop-responsive-input");
                text.setPlaceholder("2")
                    .setValue(String(this.plugin.settings.magicWikilink.minCharsForSuggest))
                    .onChange(async (value) => {
                        if (!value.trim()) {
                            return;
                        }
                        const num = Number(value);
                        if (!Number.isFinite(num)) {
                            return;
                        }
                        const parsed = normalizeMagicWikilinkSettings({
                            ...this.plugin.settings.magicWikilink,
                            minCharsForSuggest: num,
                        });
                        this.plugin.settings.magicWikilink.minCharsForSuggest = parsed.minCharsForSuggest;
                        await this.plugin.saveSettings();
                    });
                text.inputEl.addEventListener("blur", () => {
                    text.setValue(String(this.plugin.settings.magicWikilink.minCharsForSuggest));
                });
                return text;
            });

        new Setting(containerEl)
            .setName("Maximum suggestions")
            .setDesc("Maximum wikilink suggestions shown in the popup (1–20).")
            .addText((text) => {
                text.inputEl.addClass("wop-responsive-input");
                text.setPlaceholder("8")
                    .setValue(String(this.plugin.settings.magicWikilink.maxSuggestions))
                    .onChange(async (value) => {
                        if (!value.trim()) {
                            return;
                        }
                        const num = Number(value);
                        if (!Number.isFinite(num)) {
                            return;
                        }
                        const parsed = normalizeMagicWikilinkSettings({
                            ...this.plugin.settings.magicWikilink,
                            maxSuggestions: num,
                        });
                        this.plugin.settings.magicWikilink.maxSuggestions = parsed.maxSuggestions;
                        await this.plugin.saveSettings();
                    });
                text.inputEl.addEventListener("blur", () => {
                    text.setValue(String(this.plugin.settings.magicWikilink.maxSuggestions));
                });
                return text;
            });

        new Setting(containerEl)
            .setName("Selection to note and wikilink")
            .setDesc("Add an editor menu action that creates a note from selected text and replaces it with a wikilink.")
            .addToggle((toggle) =>
                toggle.setValue(this.plugin.settings.magicWikilink.enableSelectionCreateLink).onChange(async (value) => {
                    this.plugin.settings.magicWikilink.enableSelectionCreateLink = value;
                    await this.plugin.saveSettings();
                }),
            );

        addVaultFolderPickerSetting(containerEl, this.plugin.app, {
            name: "New note folder",
            desc: "Fallback folder when source-note location cannot be resolved.",
            value: this.plugin.settings.magicWikilink.newNoteFolder,
            onSelect: async (folderPath) => {
                this.plugin.settings.magicWikilink.newNoteFolder = folderPath;
                await this.plugin.saveSettings();
            },
        });
    }
}
