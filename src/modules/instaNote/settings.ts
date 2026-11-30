import { Setting } from "obsidian";

export interface InstaNoteSettings {
    enabled: boolean;
    defaultFolder: string;
    defaultOpenPage: string;
    restoreLastTab: boolean;
    lastOpenedNotePath: string;
    filenamePrefix: string;
    popoutWidth: number;
    popoutHeight: number;
    alwaysOnTop: boolean;
    opacity: number;
    rememberSize: boolean;
}

export const DEFAULT_INSTA_NOTE_SETTINGS: InstaNoteSettings = {
    enabled: true,
    defaultFolder: "",
    defaultOpenPage: "",
    restoreLastTab: true,
    lastOpenedNotePath: "",
    filenamePrefix: "Untitled",
    popoutWidth: 480,
    popoutHeight: 600,
    alwaysOnTop: true,
    opacity: 0.95,
    rememberSize: true,
};

interface InstaNoteSettingsPluginApi {
    settings: {
        instaNote: InstaNoteSettings;
    };
    saveSettings: () => Promise<void>;
}

function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}

function cleanVaultPath(raw: unknown): string {
    return String(raw ?? "")
        .trim()
        .replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "");
}

export function normalizeInstaNoteSettings(
    data: Partial<InstaNoteSettings> | null | undefined,
): InstaNoteSettings {
    const rawW = Number(data?.popoutWidth);
    const rawH = Number(data?.popoutHeight);
    const rawOpacity = Number(data?.opacity);
    const prefix = String(data?.filenamePrefix ?? DEFAULT_INSTA_NOTE_SETTINGS.filenamePrefix).trim();

    return {
        enabled: data?.enabled ?? DEFAULT_INSTA_NOTE_SETTINGS.enabled,
        defaultFolder: cleanVaultPath(data?.defaultFolder),
        defaultOpenPage: cleanVaultPath(data?.defaultOpenPage),
        restoreLastTab: data?.restoreLastTab ?? DEFAULT_INSTA_NOTE_SETTINGS.restoreLastTab,
        lastOpenedNotePath: cleanVaultPath(data?.lastOpenedNotePath),
        filenamePrefix: prefix || DEFAULT_INSTA_NOTE_SETTINGS.filenamePrefix,
        popoutWidth: Number.isFinite(rawW)
            ? clamp(Math.round(rawW), 280, 2400)
            : DEFAULT_INSTA_NOTE_SETTINGS.popoutWidth,
        popoutHeight: Number.isFinite(rawH)
            ? clamp(Math.round(rawH), 240, 1800)
            : DEFAULT_INSTA_NOTE_SETTINGS.popoutHeight,
        alwaysOnTop: data?.alwaysOnTop ?? DEFAULT_INSTA_NOTE_SETTINGS.alwaysOnTop,
        opacity: Number.isFinite(rawOpacity)
            ? clamp(Math.round(rawOpacity * 100) / 100, 0.3, 1)
            : DEFAULT_INSTA_NOTE_SETTINGS.opacity,
        rememberSize: data?.rememberSize ?? DEFAULT_INSTA_NOTE_SETTINGS.rememberSize,
    };
}

export class InstaNoteSettingsRenderer {
    private readonly plugin: InstaNoteSettingsPluginApi;

    constructor(plugin: InstaNoteSettingsPluginApi) {
        this.plugin = plugin;
    }

    render(containerEl: HTMLElement): void {
        const cfg = this.plugin.settings.instaNote;

        new Setting(containerEl)
            .setName("Enable insta note")
            .setDesc("Register Insta Note in the floating assistant dot and Command Palette.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.enabled).onChange(async (value) => {
                    cfg.enabled = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Default folder")
            .setDesc("Vault folder where newly created Insta Notes are saved. Leave empty for vault root.")
            .addText((text) => {
                text.inputEl.addClass("wop-responsive-input");
                return text
                    .setPlaceholder("Leave empty for vault root")
                    .setValue(cfg.defaultFolder)
                    .onChange(async (value) => {
                        cfg.defaultFolder = cleanVaultPath(value);
                        await this.plugin.saveSettings();
                    });
            });

        new Setting(containerEl)
            .setName("Default open page")
            .setDesc("Optional note path or name to open automatically when Insta Note launches (e.g. Scratchpad.md).")
            .addText((text) => {
                text.inputEl.addClass("wop-responsive-input");
                return text
                    .setPlaceholder("Optional (e.g. Notes/Scratchpad.md)")
                    .setValue(cfg.defaultOpenPage)
                    .onChange(async (value) => {
                        cfg.defaultOpenPage = cleanVaultPath(value);
                        await this.plugin.saveSettings();
                    });
            });

        new Setting(containerEl)
            .setName("Restore last opened tab")
            .setDesc("Remember the last note opened in Insta Note and reopen it automatically next time.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.restoreLastTab).onChange(async (value) => {
                    cfg.restoreLastTab = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("New note prefix")
            .setDesc("Filename prefix before the timestamp (e.g. Untitled 2026-11-30 20-38-05.md).")
            .addText((text) => {
                text.inputEl.addClass("wop-responsive-input");
                return text
                    .setPlaceholder("Untitled")
                    .setValue(cfg.filenamePrefix)
                    .onChange(async (value) => {
                        cfg.filenamePrefix = value.trim() || "Untitled";
                        await this.plugin.saveSettings();
                    });
            });

        new Setting(containerEl)
            .setName("Default popout opacity")
            .setDesc("Initial window transparency (0.30 to 1.00). Also adjustable live from the Insta Note bar.")
            .addSlider((slider) =>
                slider
                    .setLimits(0.3, 1, 0.05)
                    .setValue(cfg.opacity)
                    .setDynamicTooltip()
                    .onChange(async (value) => {
                        cfg.opacity = value;
                        await this.plugin.saveSettings();
                    }),
            );

        new Setting(containerEl)
            .setName("Keep popout always on top")
            .setDesc("Float the Insta Note popout above other applications by default.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.alwaysOnTop).onChange(async (value) => {
                    cfg.alwaysOnTop = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Remember resized window dimensions")
            .setDesc("Save width and height automatically whenever you freely resize the Insta Note popout.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.rememberSize).onChange(async (value) => {
                    cfg.rememberSize = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Default popout width (px)")
            .addText((text) => {
                text.setPlaceholder("480")
                    .setValue(String(cfg.popoutWidth))
                    .onChange(async (value) => {
                        if (!value.trim()) {
                            return;
                        }
                        const parsed = normalizeInstaNoteSettings({ ...cfg, popoutWidth: Number(value) });
                        cfg.popoutWidth = parsed.popoutWidth;
                        await this.plugin.saveSettings();
                    });
                text.inputEl.addEventListener("blur", () => {
                    text.setValue(String(cfg.popoutWidth));
                });
                return text;
            });

        new Setting(containerEl)
            .setName("Default popout height (px)")
            .addText((text) => {
                text.setPlaceholder("600")
                    .setValue(String(cfg.popoutHeight))
                    .onChange(async (value) => {
                        if (!value.trim()) {
                            return;
                        }
                        const parsed = normalizeInstaNoteSettings({ ...cfg, popoutHeight: Number(value) });
                        cfg.popoutHeight = parsed.popoutHeight;
                        await this.plugin.saveSettings();
                    });
                text.inputEl.addEventListener("blur", () => {
                    text.setValue(String(cfg.popoutHeight));
                });
                return text;
            });
    }
}
