import { App, Notice, Platform, Setting } from "obsidian";
import { browseLocalFile } from "../../utils/vaultPickers";
import { testLlamaServer } from "./llmService";

export type LlamaMtpMode = "builtin" | "separate" | "off";

export interface LlmSettings {
    llamaServerPath: string;
    llamaServerAutoManage: boolean;
    llamaModelPath: string;
    llamaMtpMode: LlamaMtpMode;
    llamaMtpModelPath: string;
    llamaMtpMax: number;
    llamaServerUrl: string;
    llamaNgl: number;
    llamaFlashAttn: boolean;
    llamaKvCacheQuant: boolean;
    llamaContextSize: number;
    llamaThreads: number;
    llamaMmprojPath: string;
}

export const DEFAULT_LLM_SETTINGS: LlmSettings = {
    llamaServerPath: "llama-server.exe",
    llamaServerAutoManage: true,
    llamaModelPath: "",
    llamaMtpMode: "builtin",
    llamaMtpModelPath: "",
    llamaMtpMax: 4,
    llamaServerUrl: "http://127.0.0.1:8080",
    llamaNgl: 999,
    llamaFlashAttn: true,
    llamaKvCacheQuant: true,
    llamaContextSize: 16384,
    llamaThreads: 8,
    llamaMmprojPath: "",
};

interface LlmSettingsPluginApi {
    app: App;
    settings: {
        llm: LlmSettings;
    };
    saveSettings: () => Promise<void>;
}

const EXE_FILTERS = [
    { name: "Executables", extensions: ["exe", "bat", "cmd", "sh"] },
    { name: "All files", extensions: ["*"] },
];

const MODEL_FILTERS = [
    { name: "GGUF / GGML models", extensions: ["gguf", "bin"] },
    { name: "All files", extensions: ["*"] },
];

const GGUF_FILTERS = [
    { name: "GGUF models", extensions: ["gguf"] },
    { name: "All files", extensions: ["*"] },
];

function toInt(value: unknown, fallback: number, min: number, max: number): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
        return fallback;
    }
    return Math.max(min, Math.min(max, Math.floor(parsed)));
}

/** Returns true when the shared LLM backend has enough configuration to run requests. */
export function isLlmConfigured(cfg: LlmSettings): boolean {
    if (Platform.isDesktopApp && cfg.llamaServerAutoManage) {
        if (!cfg.llamaServerPath.trim() || !cfg.llamaModelPath.trim()) {
            return false;
        }
        if (cfg.llamaMtpMode === "separate" && !cfg.llamaMtpModelPath.trim()) {
            return false;
        }
        return true;
    }
    return Boolean(cfg.llamaServerUrl.trim());
}

/** Returns true when the shared LLM backend can handle image/vision inputs. */
export function isVlmConfigured(cfg: LlmSettings): boolean {
    if (!isLlmConfigured(cfg)) {
        return false;
    }
    if (Platform.isDesktopApp && cfg.llamaServerAutoManage) {
        return Boolean(cfg.llamaMmprojPath.trim());
    }
    return true;
}

export function normalizeLlmSettings(
    data: Partial<LlmSettings> | null | undefined,
    legacyTranscribe?: Record<string, unknown> | null,
): LlmSettings {
    const src: Partial<LlmSettings> = data && Object.keys(data).length > 0
        ? data
        : ((legacyTranscribe ?? {}) as Partial<LlmSettings>);

    const llamaMtpMode: LlamaMtpMode =
        src.llamaMtpMode === "separate" || src.llamaMtpMode === "off"
            ? src.llamaMtpMode
            : "builtin";

    return {
        llamaServerPath:
            String(src.llamaServerPath ?? DEFAULT_LLM_SETTINGS.llamaServerPath).trim() ||
            DEFAULT_LLM_SETTINGS.llamaServerPath,
        llamaServerAutoManage: src.llamaServerAutoManage ?? DEFAULT_LLM_SETTINGS.llamaServerAutoManage,
        llamaModelPath: String(src.llamaModelPath ?? "").trim(),
        llamaMtpMode,
        llamaMtpModelPath: String(src.llamaMtpModelPath ?? "").trim(),
        llamaMtpMax: toInt(src.llamaMtpMax, DEFAULT_LLM_SETTINGS.llamaMtpMax, 1, 16),
        llamaServerUrl:
            String(src.llamaServerUrl ?? DEFAULT_LLM_SETTINGS.llamaServerUrl)
                .trim()
                .replace(/\/+$/, "") || DEFAULT_LLM_SETTINGS.llamaServerUrl,
        llamaNgl: toInt(src.llamaNgl, DEFAULT_LLM_SETTINGS.llamaNgl, 0, 999),
        llamaFlashAttn: src.llamaFlashAttn ?? DEFAULT_LLM_SETTINGS.llamaFlashAttn,
        llamaKvCacheQuant: src.llamaKvCacheQuant ?? DEFAULT_LLM_SETTINGS.llamaKvCacheQuant,
        llamaContextSize: toInt(src.llamaContextSize, DEFAULT_LLM_SETTINGS.llamaContextSize, 2048, 131072),
        llamaThreads: toInt(src.llamaThreads, DEFAULT_LLM_SETTINGS.llamaThreads, 1, 128),
        llamaMmprojPath: String(src.llamaMmprojPath ?? "").trim(),
    };
}

export class LlmSettingsRenderer {
    private readonly plugin: LlmSettingsPluginApi;

    constructor(plugin: LlmSettingsPluginApi) {
        this.plugin = plugin;
    }

    private runTestWithButton(
        buttonEl: HTMLButtonElement,
        fn: () => Promise<{ ok: boolean; message: string }>,
    ): void {
        const originalText = buttonEl.textContent ?? "Test";
        buttonEl.disabled = true;
        buttonEl.textContent = "Testing...";

        void fn()
            .then((res) => {
                new Notice(res.ok ? `OK: ${res.message}` : `Failed: ${res.message}`, 8000);
            })
            .catch((err) => {
                new Notice(`Failed: ${err instanceof Error ? err.message : String(err)}`, 8000);
            })
            .finally(() => {
                buttonEl.disabled = false;
                buttonEl.textContent = originalText;
            });
    }

    private addFileBrowseSetting(
        containerEl: HTMLElement,
        options: {
            name: string;
            desc: string;
            placeholder: string;
            value: string;
            dialogTitle: string;
            filters: Array<{ name: string; extensions: string[] }>;
            onChange: (value: string) => Promise<void>;
            onTest?: () => Promise<{ ok: boolean; message: string }>;
        },
    ): void {
        let textInputEl: HTMLInputElement | null = null;
        const setting = new Setting(containerEl)
            .setName(options.name)
            .setDesc(options.desc)
            .addText((text) => {
                textInputEl = text.inputEl;
                text.inputEl.addClass("wop-path-input");
                return text
                    .setPlaceholder(options.placeholder)
                    .setValue(options.value)
                    .onChange(async (value) => {
                        await options.onChange(value.trim());
                    });
            })
            .addButton((btn) =>
                btn.setButtonText("Browse").onClick(async () => {
                    const picked = await browseLocalFile({
                        title: options.dialogTitle,
                        filters: options.filters,
                    });
                    if (!picked) {
                        return;
                    }
                    if (textInputEl) {
                        textInputEl.value = picked;
                    }
                    await options.onChange(picked);
                }),
            );

        if (options.onTest) {
            const runTest = options.onTest;
            setting.addButton((btn) =>
                btn.setButtonText("Test").onClick(() => {
                    this.runTestWithButton(btn.buttonEl, runTest);
                }),
            );
        }
    }

    render(containerEl: HTMLElement, rerender: () => void): void {
        const cfg = this.plugin.settings.llm;
        const isDesktop = Platform.isDesktopApp;
        const autoManageActive = isDesktop && cfg.llamaServerAutoManage;
        const configured = isLlmConfigured(cfg);

        const bannerEl = containerEl.createDiv({
            cls: configured ? "wop-llm-status-banner is-ready" : "wop-llm-status-banner is-missing",
        });
        bannerEl.setText(
            configured
                ? isDesktop
                    ? "LLM engine is configured. Dependent modules (Translate, Transcribe highlighting/vision) can use it."
                    : "External LLM URL is configured for mobile (local llama-server auto-manage is desktop-only)."
                : "LLM engine is not configured yet. Supply a GGUF model (desktop auto-manage) or external llama-server URL.",
        );

        if (isDesktop) {
            new Setting(containerEl)
                .setName("Auto-start and unload llama-server per job")
                .setDesc("Start llama-server on demand and terminate its process tree immediately when done to free VRAM.")
                .addToggle((toggle) =>
                    toggle.setValue(cfg.llamaServerAutoManage).onChange(async (value) => {
                        cfg.llamaServerAutoManage = value;
                        await this.plugin.saveSettings();
                        rerender();
                    }),
                );
        }

        if (autoManageActive) {
            this.addFileBrowseSetting(containerEl, {
                name: "llama-server executable path",
                desc: "Path to llama-server.exe. Loaded at max GPU layers on demand and killed immediately after.",
                placeholder: "C:\\path\\to\\llama-server.exe",
                value: cfg.llamaServerPath,
                dialogTitle: "Select llama-server executable",
                filters: EXE_FILTERS,
                onChange: async (value) => {
                    cfg.llamaServerPath = value || DEFAULT_LLM_SETTINGS.llamaServerPath;
                    await this.plugin.saveSettings();
                    rerender();
                },
                onTest: () => testLlamaServer(cfg),
            });
        }

        const urlSetting = new Setting(containerEl)
            .setName("llama-server base URL")
            .setDesc(
                autoManageActive
                    ? "Host and port bound when auto-started."
                    : "External llama-server base URL (used directly on mobile or when auto-manage is off).",
            )
            .addText((text) => {
                text.inputEl.addClass("wop-path-input");
                return text
                    .setPlaceholder("http://127.0.0.1:8080")
                    .setValue(cfg.llamaServerUrl)
                    .onChange(async (value) => {
                        cfg.llamaServerUrl =
                            value.trim().replace(/\/+$/, "") || DEFAULT_LLM_SETTINGS.llamaServerUrl;
                        await this.plugin.saveSettings();
                    });
            });

        if (!autoManageActive) {
            urlSetting.addButton((btn) =>
                btn.setButtonText("Test").onClick(() => {
                    this.runTestWithButton(btn.buttonEl, () => testLlamaServer(cfg));
                }),
            );
        }

        if (autoManageActive) {
            this.addFileBrowseSetting(containerEl, {
                name: "Main GGUF model path",
                desc: "Path to the GGUF model used by llama-server.",
                placeholder: "C:\\models\\gemma-4-q4_k_m.gguf",
                value: cfg.llamaModelPath,
                dialogTitle: "Select main GGUF model",
                filters: MODEL_FILTERS,
                onChange: async (value) => {
                    cfg.llamaModelPath = value;
                    await this.plugin.saveSettings();
                    rerender();
                },
            });

            this.addFileBrowseSetting(containerEl, {
                name: "Vision projector (mmproj) GGUF path",
                desc: "Optional multimodal projector GGUF passed via --mmproj for image translation and Transcribe visual triage.",
                placeholder: "C:\\models\\mmproj-gemma-4-f16.gguf",
                value: cfg.llamaMmprojPath,
                dialogTitle: "Select mmproj GGUF file",
                filters: GGUF_FILTERS,
                onChange: async (value) => {
                    cfg.llamaMmprojPath = value;
                    await this.plugin.saveSettings();
                },
            });

            new Setting(containerEl)
                .setName("MTP (multi-token prediction) mode")
                .setDesc("Choose whether MTP weights are built into the main GGUF or loaded from a separate GGUF file.")
                .addDropdown((dropdown) =>
                    dropdown
                        .addOption("builtin", "Built-in MTP (same GGUF)")
                        .addOption("separate", "Separate MTP / draft GGUF")
                        .addOption("off", "Disabled")
                        .setValue(cfg.llamaMtpMode)
                        .onChange(async (value) => {
                            cfg.llamaMtpMode = value as LlamaMtpMode;
                            await this.plugin.saveSettings();
                            rerender();
                        }),
                );

            if (cfg.llamaMtpMode === "separate") {
                this.addFileBrowseSetting(containerEl, {
                    name: "Separate MTP / draft GGUF path",
                    desc: "Path to the external MTP or draft GGUF passed via -md.",
                    placeholder: "C:\\models\\model-mtp-draft.gguf",
                    value: cfg.llamaMtpModelPath,
                    dialogTitle: "Select separate MTP / draft GGUF model",
                    filters: MODEL_FILTERS,
                    onChange: async (value) => {
                        cfg.llamaMtpModelPath = value;
                        await this.plugin.saveSettings();
                        rerender();
                    },
                });
            }

            if (cfg.llamaMtpMode !== "off") {
                new Setting(containerEl)
                    .setName("MTP n-max (--spec-draft-n-max)")
                    .setDesc("Passed with --spec-type draft-mtp --spec-draft-n-max N (default: 4).")
                    .addText((text) => {
                        text.setValue(String(cfg.llamaMtpMax)).onChange(async (value) => {
                            if (!value.trim()) {
                                return;
                            }
                            cfg.llamaMtpMax = toInt(value, 4, 1, 16);
                            await this.plugin.saveSettings();
                        });
                        text.inputEl.addEventListener("blur", () => {
                            text.setValue(String(cfg.llamaMtpMax));
                        });
                        return text;
                    });
            }

            new Setting(containerEl)
                .setName("GPU layers (-ngl)")
                .addText((text) => {
                    text.setValue(String(cfg.llamaNgl)).onChange(async (value) => {
                        if (!value.trim()) {
                            return;
                        }
                        cfg.llamaNgl = toInt(value, 999, 0, 999);
                        await this.plugin.saveSettings();
                    });
                    text.inputEl.addEventListener("blur", () => {
                        text.setValue(String(cfg.llamaNgl));
                    });
                    return text;
                });

            new Setting(containerEl)
                .setName("Flash attention (-fa on)")
                .addToggle((toggle) =>
                    toggle.setValue(cfg.llamaFlashAttn).onChange(async (value) => {
                        cfg.llamaFlashAttn = value;
                        await this.plugin.saveSettings();
                    }),
                );

            new Setting(containerEl)
                .setName("Quantize KV cache (q8_0)")
                .setDesc("Passes --cache-type-k q8_0 --cache-type-v q8_0 to save ~1–1.5 GB VRAM on 8 GB GPUs.")
                .addToggle((toggle) =>
                    toggle.setValue(cfg.llamaKvCacheQuant).onChange(async (value) => {
                        cfg.llamaKvCacheQuant = value;
                        await this.plugin.saveSettings();
                    }),
                );

            new Setting(containerEl)
                .setName("Context window (-c)")
                .addText((text) => {
                    text.setValue(String(cfg.llamaContextSize)).onChange(async (value) => {
                        if (!value.trim()) {
                            return;
                        }
                        cfg.llamaContextSize = toInt(value, 16384, 2048, 131072);
                        await this.plugin.saveSettings();
                    });
                    text.inputEl.addEventListener("blur", () => {
                        text.setValue(String(cfg.llamaContextSize));
                    });
                    return text;
                });

            new Setting(containerEl)
                .setName("CPU physical threads (-t)")
                .addText((text) => {
                    text.setValue(String(cfg.llamaThreads)).onChange(async (value) => {
                        if (!value.trim()) {
                            return;
                        }
                        cfg.llamaThreads = toInt(value, 8, 1, 128);
                        await this.plugin.saveSettings();
                    });
                    text.inputEl.addEventListener("blur", () => {
                        text.setValue(String(cfg.llamaThreads));
                    });
                    return text;
                });
        }
    }
}
