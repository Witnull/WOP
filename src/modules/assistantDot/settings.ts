import { Setting } from "obsidian";

export interface AssistantDotSettings {
    enabled: boolean;
    dotSize: number;
    opacity: number;
    posX: number | null;
    posY: number | null;
    alwaysOnTop: boolean;
}

export const DEFAULT_ASSISTANT_DOT_SETTINGS: AssistantDotSettings = {
    enabled: true,
    dotSize: 50,
    opacity: 0.92,
    posX: null,
    posY: null,
    alwaysOnTop: true,
};

interface AssistantDotSettingsPluginApi {
    settings: {
        assistantDot: AssistantDotSettings;
    };
    saveSettings: () => Promise<void>;
    assistantDot?: {
        applySettings: () => void;
        resetPosition: () => void;
    };
}

function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}

function toFiniteOrNull(value: unknown): number | null {
    if (value === null || value === undefined || value === "") {
        return null;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

export function normalizeAssistantDotSettings(
    data: Partial<AssistantDotSettings> | null | undefined,
): AssistantDotSettings {
    const rawSize = toFiniteOrNull(data?.dotSize);
    const rawOpacity = toFiniteOrNull(data?.opacity);
    const rawPosX = toFiniteOrNull(data?.posX);
    const rawPosY = toFiniteOrNull(data?.posY);

    return {
        enabled: typeof data?.enabled === "boolean"
            ? data.enabled
            : DEFAULT_ASSISTANT_DOT_SETTINGS.enabled,
        dotSize: rawSize !== null
            ? clamp(Math.round(rawSize), 38, 72)
            : DEFAULT_ASSISTANT_DOT_SETTINGS.dotSize,
        opacity: rawOpacity !== null
            ? clamp(Math.round(rawOpacity * 100) / 100, 0.35, 1)
            : DEFAULT_ASSISTANT_DOT_SETTINGS.opacity,
        posX: rawPosX !== null ? Math.round(rawPosX) : null,
        posY: rawPosY !== null ? Math.round(rawPosY) : null,
        alwaysOnTop: typeof data?.alwaysOnTop === "boolean"
            ? data.alwaysOnTop
            : DEFAULT_ASSISTANT_DOT_SETTINGS.alwaysOnTop,
    };
}

export class AssistantDotSettingsRenderer {
    private readonly plugin: AssistantDotSettingsPluginApi;
    private saveTimer: number | null = null;

    constructor(plugin: AssistantDotSettingsPluginApi) {
        this.plugin = plugin;
    }

    private scheduleSave(): void {
        if (this.saveTimer !== null) {
            window.clearTimeout(this.saveTimer);
        }
        this.saveTimer = window.setTimeout(() => {
            this.saveTimer = null;
            void this.plugin.saveSettings().catch((err) => {
                console.error("[WOP AssistantDot] Failed to save settings:", err);
            });
        }, 250);
    }

    render(containerEl: HTMLElement, onStatusChange?: () => void): void {
        new Setting(containerEl)
            .setName("Enable floating assistant dot")
            .setDesc("Show an always-on-top floating dot over all desktop windows to launch registered modes.")
            .addToggle((toggle) =>
                toggle.setValue(this.plugin.settings.assistantDot.enabled).onChange(async (value) => {
                    this.plugin.settings.assistantDot.enabled = value;
                    await this.plugin.saveSettings();
                    this.plugin.assistantDot?.applySettings();
                    onStatusChange?.();
                }),
            );

        new Setting(containerEl)
            .setName("Keep dot always on top")
            .setDesc("Pin the floating dot above other desktop applications.")
            .addToggle((toggle) =>
                toggle.setValue(this.plugin.settings.assistantDot.alwaysOnTop).onChange(async (value) => {
                    this.plugin.settings.assistantDot.alwaysOnTop = value;
                    await this.plugin.saveSettings();
                    this.plugin.assistantDot?.applySettings();
                }),
            );

        new Setting(containerEl)
            .setName("Dot diameter (px)")
            .setDesc("Visual size of the floating assistant dot (38–72 px).")
            .addSlider((slider) =>
                slider
                    .setLimits(38, 72, 2)
                    .setValue(this.plugin.settings.assistantDot.dotSize)
                    .setDynamicTooltip()
                    .onChange((value) => {
                        this.plugin.settings.assistantDot.dotSize = value;
                        this.plugin.assistantDot?.applySettings();
                        this.scheduleSave();
                    }),
            );

        new Setting(containerEl)
            .setName("Surface opacity")
            .setDesc("Opacity of the floating dot and menu surface.")
            .addSlider((slider) =>
                slider
                    .setLimits(0.35, 1, 0.05)
                    .setValue(this.plugin.settings.assistantDot.opacity)
                    .setDynamicTooltip()
                    .onChange((value) => {
                        this.plugin.settings.assistantDot.opacity = value;
                        this.plugin.assistantDot?.applySettings();
                        this.scheduleSave();
                    }),
            );

        new Setting(containerEl)
            .setName("Reset dot position")
            .setDesc("Move the floating dot back to the default bottom-right corner of the primary display.")
            .addButton((btn) =>
                btn.setButtonText("Reset position").onClick(async () => {
                    this.plugin.settings.assistantDot.posX = null;
                    this.plugin.settings.assistantDot.posY = null;
                    await this.plugin.saveSettings();
                    this.plugin.assistantDot?.resetPosition();
                }),
            );
    }
}
