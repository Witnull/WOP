import { App, Setting } from "obsidian";
import { addVaultFolderPickerSetting, addVaultNotePickerSetting } from "../../utils/vaultPickers";

export interface InstaNoteSettings {
    enabled: boolean;
    defaultFolder: string;
    defaultOpenPage: string;
    restoreLastTab: boolean;
    lastOpenedNotePath: string;
    lastOpenedTabPaths: string[];
    lastActiveTabIndex: number;
    filenamePrefix: string;
    popoutWidth: number;
    popoutHeight: number;
    popoutX: number | null;
    popoutY: number | null;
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
    lastOpenedTabPaths: [],
    lastActiveTabIndex: 0,
    filenamePrefix: "Untitled",
    popoutWidth: 480,
    popoutHeight: 600,
    popoutX: null,
    popoutY: null,
    alwaysOnTop: true,
    opacity: 0.95,
    rememberSize: true,
};

interface InstaNoteSettingsPluginApi {
    app: App;
    settings: {
        instaNote: InstaNoteSettings;
    };
    saveSettings: () => Promise<void>;
    instaNote?: {
        syncLivePopoutSettings: () => void;
    };
}

function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}

function parseFiniteNumber(raw: unknown): number | null {
    if (raw === null || raw === undefined) {
        return null;
    }
    if (typeof raw === "string" && raw.trim() === "") {
        return null;
    }
    const num = Number(raw);
    return Number.isFinite(num) ? num : null;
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
    const rawW = parseFiniteNumber(data?.popoutWidth);
    const rawH = parseFiniteNumber(data?.popoutHeight);
    const rawOpacity = parseFiniteNumber(data?.opacity);
    const prefix = String(data?.filenamePrefix ?? DEFAULT_INSTA_NOTE_SETTINGS.filenamePrefix).trim();

    const rawTabPaths = Array.isArray(data?.lastOpenedTabPaths)
        ? data.lastOpenedTabPaths
            .map((entry) => cleanVaultPath(entry))
            .filter((entry) => entry.length > 0)
            .slice(0, 30)
        : [];
    const rawActiveIdx = parseFiniteNumber(data?.lastActiveTabIndex);
    const lastActiveTabIndex = rawActiveIdx !== null && rawTabPaths.length > 0
        ? clamp(Math.floor(rawActiveIdx), 0, rawTabPaths.length - 1)
        : 0;

    return {
        enabled: data?.enabled ?? DEFAULT_INSTA_NOTE_SETTINGS.enabled,
        defaultFolder: cleanVaultPath(data?.defaultFolder),
        defaultOpenPage: cleanVaultPath(data?.defaultOpenPage),
        restoreLastTab: data?.restoreLastTab ?? DEFAULT_INSTA_NOTE_SETTINGS.restoreLastTab,
        lastOpenedNotePath: cleanVaultPath(data?.lastOpenedNotePath),
        lastOpenedTabPaths: rawTabPaths,
        lastActiveTabIndex,
        filenamePrefix: prefix || DEFAULT_INSTA_NOTE_SETTINGS.filenamePrefix,
        popoutWidth: rawW !== null
            ? clamp(Math.round(rawW), 280, 2400)
            : DEFAULT_INSTA_NOTE_SETTINGS.popoutWidth,
        popoutHeight: rawH !== null
            ? clamp(Math.round(rawH), 240, 1800)
            : DEFAULT_INSTA_NOTE_SETTINGS.popoutHeight,
        alwaysOnTop: data?.alwaysOnTop ?? DEFAULT_INSTA_NOTE_SETTINGS.alwaysOnTop,
        popoutX: typeof data?.popoutX === "number" && Number.isFinite(data.popoutX) ? Math.round(data.popoutX) : null,
        popoutY: typeof data?.popoutY === "number" && Number.isFinite(data.popoutY) ? Math.round(data.popoutY) : null,
        opacity: rawOpacity !== null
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

    render(containerEl: HTMLElement, onStatusChange?: () => void): void {
        const cfg = this.plugin.settings.instaNote;

        new Setting(containerEl)
            .setName("Enable insta note")
            .setDesc("Register Insta Note in the floating assistant dot and Command Palette. Supports Auto Folder Note when pasting images.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.enabled).onChange(async (value) => {
                    cfg.enabled = value;
                    await this.plugin.saveSettings();
                    onStatusChange?.();
                }),
            );

        addVaultFolderPickerSetting(containerEl, this.plugin.app, {
            name: "Default folder",
            desc: "Vault folder where newly created Insta Notes are saved.",
            value: cfg.defaultFolder,
            onSelect: async (folderPath) => {
                cfg.defaultFolder = cleanVaultPath(folderPath);
                await this.plugin.saveSettings();
            },
        });

        addVaultNotePickerSetting(containerEl, this.plugin.app, {
            name: "Default open page",
            desc: "Optional note to open automatically when Insta Note launches (used when restore-last-tab is off or empty).",
            value: cfg.defaultOpenPage,
            onSelect: async (notePath) => {
                cfg.defaultOpenPage = cleanVaultPath(notePath);
                await this.plugin.saveSettings();
            },
        });

        new Setting(containerEl)
            .setName("Restore last opened tabs")
            .setDesc("Save all open tabs in the Insta Note popout and reopen them automatically next time.")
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
                text.inputEl.addClass("wop-path-input");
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
            .setDesc("Initial window transparency (0.30 to 1.00).")
            .addSlider((slider) =>
                slider
                    .setLimits(0.3, 1, 0.05)
                    .setValue(cfg.opacity)
                    .setDynamicTooltip()
                    .onChange(async (value) => {
                        cfg.opacity = value;
                        this.plugin.instaNote?.syncLivePopoutSettings();
                        await this.plugin.saveSettings();
                    }),
            );

        new Setting(containerEl)
            .setName("Keep popout always on top")
            .setDesc("Float the Insta Note popout above other applications by default.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.alwaysOnTop).onChange(async (value) => {
                    cfg.alwaysOnTop = value;
                    this.plugin.instaNote?.syncLivePopoutSettings();
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Remember window position and size")
            .setDesc("Restore the last position and size when reopening Insta Note.")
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
                        const trimmed = value.trim();
                        if (!trimmed) {
                            return;
                        }
                        const num = Number(trimmed);
                        if (!Number.isFinite(num)) {
                            return;
                        }
                        const parsed = normalizeInstaNoteSettings({ ...cfg, popoutWidth: num });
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
                        const trimmed = value.trim();
                        if (!trimmed) {
                            return;
                        }
                        const num = Number(trimmed);
                        if (!Number.isFinite(num)) {
                            return;
                        }
                        const parsed = normalizeInstaNoteSettings({ ...cfg, popoutHeight: num });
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
