import { App, Setting } from "obsidian";
import { isLlmConfigured, isVlmConfigured, type LlmSettings } from "../llm/settings";

export type TranslateLanguage = "en" | "vi";

export interface TranslateSettings {
    enabled: boolean;
    temperature: number;
}

export const DEFAULT_TRANSLATE_SETTINGS: TranslateSettings = {
    enabled: true,
    temperature: 0.2,
};

interface TranslateSettingsPluginApi {
    app: App;
    settings: {
        translate: TranslateSettings;
        llm: LlmSettings;
    };
    saveSettings: () => Promise<void>;
}

export function normalizeTranslateSettings(
    data: Partial<TranslateSettings> | null | undefined,
): TranslateSettings {
    const rawTemp = Number(data?.temperature);
    const temperature = Number.isFinite(rawTemp)
        ? Math.max(0, Math.min(1, Math.round(rawTemp * 100) / 100))
        : DEFAULT_TRANSLATE_SETTINGS.temperature;

    return {
        enabled: data?.enabled ?? DEFAULT_TRANSLATE_SETTINGS.enabled,
        temperature,
    };
}

export class TranslateSettingsRenderer {
    private readonly plugin: TranslateSettingsPluginApi;

    constructor(plugin: TranslateSettingsPluginApi) {
        this.plugin = plugin;
    }

    render(
        containerEl: HTMLElement,
        rerender: () => void,
        openLlmTab?: () => void,
    ): void {
        const cfg = this.plugin.settings.translate;
        const llmCfg = this.plugin.settings.llm;
        const llmReady = isLlmConfigured(llmCfg);
        const vlmReady = isVlmConfigured(llmCfg);

        const bannerEl = containerEl.createDiv({
            cls: llmReady ? "wop-llm-status-banner is-ready" : "wop-llm-status-banner is-missing",
        });
        bannerEl.setText(
            llmReady
                ? vlmReady
                    ? "Active when enabled: shared LLM & vision (mmproj) are configured in the LLM tab."
                    : "Text translation ready: shared LLM is configured. Add a vision projector (mmproj) in the LLM tab to also translate images."
                : "Inactive: configure the shared LLM engine in the LLM tab before using right-click translation.",
        );

        if (!llmReady && openLlmTab) {
            new Setting(containerEl)
                .setName("Shared LLM required")
                .setDesc("Translation reuses the llama-server engine configured in the LLM tab.")
                .addButton((btn) =>
                    btn.setButtonText("Open LLM settings").onClick(() => openLlmTab()),
                );
        }

        new Setting(containerEl)
            .setName("Enable translation")
            .setDesc("Add right-click menu actions (EN / VI) to translate selected text or images into a collapsible <details> dropdown.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.enabled).onChange(async (value) => {
                    cfg.enabled = value;
                    await this.plugin.saveSettings();
                    rerender();
                }),
            );

        new Setting(containerEl)
            .setName("Translation temperature")
            .setDesc("Lower values (0.1–0.3) keep semantic accuracy high while preserving natural phrasing.")
            .addSlider((slider) =>
                slider
                    .setLimits(0, 1, 0.05)
                    .setValue(cfg.temperature)
                    .setDynamicTooltip()
                    .onChange(async (value) => {
                        cfg.temperature = value;
                        await this.plugin.saveSettings();
                    }),
            );
    }
}
