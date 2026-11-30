import { Setting } from "obsidian";

export interface InstaNoteSettings {
    enabled: boolean;
    inboxFolder: string;
    filenamePrefix: string;
    popoutWidth: number;
    popoutHeight: number;
    alwaysOnTop: boolean;
    opacity: number;
    rememberSize: boolean;
}

export const DEFAULT_INSTA_NOTE_SETTINGS: InstaNoteSettings = {
    enabled: true,
    inboxFolder: "Inbox",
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

export function normalizeInstaNoteSettings(
    data: Partial<InstaNoteSettings> | null | undefined,
): InstaNoteSettings {
    const rawW = Number(data?.popoutWidth);
    const rawH = Number(data?.popoutHeight);
    const rawOpacity = Number(data?.opacity);
    const folder = String(data?.inboxFolder ?? DEFAULT_INSTA_NOTE_SETTINGS.inboxFolder)
        .trim()
        .replace(/^\/+|\/+$/g, "");
    const prefix = String(data?.filenamePrefix ?? DEFAULT_INSTA_NOTE_SETTINGS.filenamePrefix).trim();

    return {
        enabled: data?.enabled ?? DEFAULT_INSTA_NOTE_SETTINGS.enabled,
        inboxFolder: folder || DEFAULT_INSTA_NOTE_SETTINGS.inboxFolder,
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
        new Setting(containerEl)
            .setName("Enable insta note")
            .setDesc("Register Insta Note in the floating assistant dot and Command Palette.")
            .addToggle((toggle) =>
                toggle.setValue(this.plugin.settings.instaNote.enabled).onChange(async (value) => {
                    this.plugin.settings.instaNote.enabled = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Inbox folder")
            .setDesc("Vault folder where new timestamped Insta Notes are created.")
            .addText((text) => {
                text.inputEl.addClass("wop-responsive-input");
                return text
                    .setPlaceholder("Inbox")
                    .setValue(this.plugin.settings.instaNote.inboxFolder)
                    .onChange(async (value) => {
                        this.plugin.settings.instaNote.inboxFolder =
                            value.trim().replace(/^\/+|\/+$/g, "") || "Inbox";
                        await this.plugin.saveSettings();
                    });
            });

        new Setting(containerEl)
            .setName("New note prefix")
            .setDesc("Filename prefix before the timestamp (e.g. Untitled 2026-11-30 20-38-05.md).")
            .addText((text) => {
                text.inputEl.addClass("wop-responsive-input");
                return text
                    .setPlaceholder("Untitled")
                    .setValue(this.plugin.settings.instaNote.filenamePrefix)
                    .onChange(async (value) => {
                        this.plugin.settings.instaNote.filenamePrefix = value.trim() || "Untitled";
                        await this.plugin.saveSettings();
                    });
            });

        new Setting(containerEl)
            .setName("Default popout opacity")
            .setDesc("Initial window transparency (0.30 to 1.00). Also adjustable live from the Insta Note bar.")
            .addSlider((slider) =>
                slider
                    .setLimits(0.3, 1, 0.05)
                    .setValue(this.plugin.settings.instaNote.opacity)
                    .setDynamicTooltip()
                    .onChange(async (value) => {
                        this.plugin.settings.instaNote.opacity = value;
                        await this.plugin.saveSettings();
                    }),
            );

        new Setting(containerEl)
            .setName("Keep popout always on top")
            .setDesc("Float the Insta Note popout above other applications by default.")
            .addToggle((toggle) =>
                toggle.setValue(this.plugin.settings.instaNote.alwaysOnTop).onChange(async (value) => {
                    this.plugin.settings.instaNote.alwaysOnTop = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Remember resized window dimensions")
            .setDesc("Save width and height automatically whenever you freely resize the Insta Note popout.")
            .addToggle((toggle) =>
                toggle.setValue(this.plugin.settings.instaNote.rememberSize).onChange(async (value) => {
                    this.plugin.settings.instaNote.rememberSize = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Default popout width (px)")
            .addText((text) =>
                text
                    .setPlaceholder("480")
                    .setValue(String(this.plugin.settings.instaNote.popoutWidth))
                    .onChange(async (value) => {
                        const parsed = normalizeInstaNoteSettings({
                            ...this.plugin.settings.instaNote,
                            popoutWidth: Number(value),
                        });
                        this.plugin.settings.instaNote.popoutWidth = parsed.popoutWidth;
                        await this.plugin.saveSettings();
                    }),
            );

        new Setting(containerEl)
            .setName("Default popout height (px)")
            .addText((text) =>
                text
                    .setPlaceholder("600")
                    .setValue(String(this.plugin.settings.instaNote.popoutHeight))
                    .onChange(async (value) => {
                        const parsed = normalizeInstaNoteSettings({
                            ...this.plugin.settings.instaNote,
                            popoutHeight: Number(value),
                        });
                        this.plugin.settings.instaNote.popoutHeight = parsed.popoutHeight;
                        await this.plugin.saveSettings();
                    }),
            );
    }
}
