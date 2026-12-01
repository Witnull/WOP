import { App, Setting } from "obsidian";
import { addVaultNotePickerSetting } from "../../utils/vaultPickers";

export type HomepageKind = "note" | "daily-note" | "random" | "graph";
export type HomepageOpenMode = "replace-all" | "replace-last" | "retain";
export type HomepageViewMode = "default" | "preview" | "source" | "live";

export interface HomepageSettings {
    enabled: boolean;
    kind: HomepageKind;
    homepageNotePath: string;
    openOnStartup: boolean;
    openWhenEmpty: boolean;
    openMode: HomepageOpenMode;
    viewMode: HomepageViewMode;
    pinTab: boolean;
    showRibbonIcon: boolean;
    registerInAssistantDot: boolean;
    commandOnOpen: string;
}

export const DEFAULT_HOMEPAGE_SETTINGS: HomepageSettings = {
    enabled: true,
    kind: "note",
    homepageNotePath: "",
    openOnStartup: true,
    openWhenEmpty: false,
    openMode: "replace-last",
    viewMode: "default",
    pinTab: false,
    showRibbonIcon: true,
    registerInAssistantDot: false,
    commandOnOpen: "",
};

interface HomepageSettingsPluginApi {
    app: App;
    settings: {
        homepage: HomepageSettings;
    };
    saveSettings: () => Promise<void>;
    homepage?: {
        openHomepage: () => Promise<void>;
        applySettings: () => void;
    };
}

export function normalizeHomepageSettings(
    data: Partial<HomepageSettings> | null | undefined,
): HomepageSettings {
    const kind: HomepageKind =
        data?.kind === "daily-note" || data?.kind === "random" || data?.kind === "graph"
            ? data.kind
            : "note";

    const openMode: HomepageOpenMode =
        data?.openMode === "replace-all" || data?.openMode === "retain"
            ? data.openMode
            : "replace-last";

    const viewMode: HomepageViewMode =
        data?.viewMode === "preview" || data?.viewMode === "source" || data?.viewMode === "live"
            ? data.viewMode
            : "default";

    return {
        enabled: data?.enabled ?? DEFAULT_HOMEPAGE_SETTINGS.enabled,
        kind,
        homepageNotePath: String(data?.homepageNotePath ?? "").trim(),
        openOnStartup: data?.openOnStartup ?? DEFAULT_HOMEPAGE_SETTINGS.openOnStartup,
        openWhenEmpty: data?.openWhenEmpty ?? DEFAULT_HOMEPAGE_SETTINGS.openWhenEmpty,
        openMode,
        viewMode,
        pinTab: data?.pinTab ?? DEFAULT_HOMEPAGE_SETTINGS.pinTab,
        showRibbonIcon: data?.showRibbonIcon ?? DEFAULT_HOMEPAGE_SETTINGS.showRibbonIcon,
        registerInAssistantDot:
            data?.registerInAssistantDot ?? DEFAULT_HOMEPAGE_SETTINGS.registerInAssistantDot,
        commandOnOpen: String(data?.commandOnOpen ?? "").trim(),
    };
}

export class HomepageSettingsRenderer {
    private readonly plugin: HomepageSettingsPluginApi;

    constructor(plugin: HomepageSettingsPluginApi) {
        this.plugin = plugin;
    }

    render(containerEl: HTMLElement, rerender: () => void): void {
        const cfg = this.plugin.settings.homepage;
        const supportsNoteLeafOptions = cfg.kind === "note" || cfg.kind === "random";

        new Setting(containerEl)
            .setName("Enable homepage")
            .setDesc("Open a dedicated landing note, daily note, random note, or graph view on startup or via command/ribbon.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.enabled).onChange(async (value) => {
                    cfg.enabled = value;
                    await this.plugin.saveSettings();
                    this.plugin.homepage?.applySettings();
                    rerender();
                }),
            )
            .addButton((btn) =>
                btn
                    .setButtonText("Open now")
                    .setDisabled(!cfg.enabled)
                    .onClick(() => {
                        void this.plugin.homepage?.openHomepage();
                    }),
            );

        new Setting(containerEl)
            .setName("Homepage type")
            .setDesc("Choose what opens as your homepage.")
            .addDropdown((dropdown) =>
                dropdown
                    .addOption("note", "Specific vault note")
                    .addOption("daily-note", "Daily note (core plugin)")
                    .addOption("random", "Random note")
                    .addOption("graph", "Graph view")
                    .setValue(cfg.kind)
                    .onChange(async (value) => {
                        cfg.kind = value as HomepageKind;
                        await this.plugin.saveSettings();
                        rerender();
                    }),
            );

        if (cfg.kind === "note") {
            addVaultNotePickerSetting(containerEl, this.plugin.app, {
                name: "Homepage note",
                desc: "Select the vault note to open as your homepage.",
                value: cfg.homepageNotePath,
                onSelect: async (notePath) => {
                    cfg.homepageNotePath = notePath;
                    await this.plugin.saveSettings();
                },
            });
        }

        new Setting(containerEl)
            .setName("Open on startup")
            .setDesc("Automatically open the homepage when Obsidian finishes loading.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.openOnStartup).onChange(async (value) => {
                    cfg.openOnStartup = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Open when all tabs are closed")
            .setDesc("Automatically open the homepage whenever the workspace becomes empty.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.openWhenEmpty).onChange(async (value) => {
                    cfg.openWhenEmpty = value;
                    await this.plugin.saveSettings();
                }),
            );

        if (supportsNoteLeafOptions) {
            new Setting(containerEl)
                .setName("Existing tabs behavior")
                .setDesc("Decide what happens to open tabs when opening the homepage.")
                .addDropdown((dropdown) =>
                    dropdown
                        .addOption("replace-last", "Replace active tab")
                        .addOption("retain", "Keep tabs (open in new tab)")
                        .addOption("replace-all", "Replace all open tabs")
                        .setValue(cfg.openMode)
                        .onChange(async (value) => {
                            cfg.openMode = value as HomepageOpenMode;
                            await this.plugin.saveSettings();
                        }),
                );

            new Setting(containerEl)
                .setName("Opening view mode")
                .setDesc("Choose the view mode when opening a note homepage.")
                .addDropdown((dropdown) =>
                    dropdown
                        .addOption("default", "Obsidian default")
                        .addOption("preview", "Reading view")
                        .addOption("live", "Live preview")
                        .addOption("source", "Source mode")
                        .setValue(cfg.viewMode)
                        .onChange(async (value) => {
                            cfg.viewMode = value as HomepageViewMode;
                            await this.plugin.saveSettings();
                        }),
                );

            new Setting(containerEl)
                .setName("Pin homepage tab")
                .setDesc("Pin the homepage tab after opening.")
                .addToggle((toggle) =>
                    toggle.setValue(cfg.pinTab).onChange(async (value) => {
                        cfg.pinTab = value;
                        await this.plugin.saveSettings();
                    }),
                );
        }

        new Setting(containerEl)
            .setName("Show ribbon icon")
            .setDesc("Display a Home button in the left ribbon sidebar.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.showRibbonIcon).onChange(async (value) => {
                    cfg.showRibbonIcon = value;
                    await this.plugin.saveSettings();
                    this.plugin.homepage?.applySettings();
                }),
            );

        new Setting(containerEl)
            .setName("Add to floating assistant dot")
            .setDesc("Show a Homepage quick-action button inside the floating assistant dot menu.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.registerInAssistantDot).onChange(async (value) => {
                    cfg.registerInAssistantDot = value;
                    await this.plugin.saveSettings();
                    this.plugin.homepage?.applySettings();
                }),
            );

        new Setting(containerEl)
            .setName("Command to run on open (optional)")
            .setDesc("Optional Obsidian command ID to execute after opening the homepage (e.g. dataview:dataview-force-refresh-views).")
            .addText((text) => {
                text.inputEl.addClass("wop-path-input");
                return text
                    .setPlaceholder("Optional command ID")
                    .setValue(cfg.commandOnOpen)
                    .onChange(async (value) => {
                        cfg.commandOnOpen = value.trim();
                        await this.plugin.saveSettings();
                    });
            });
    }
}
