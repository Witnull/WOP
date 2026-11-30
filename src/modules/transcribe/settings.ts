import { Notice, Setting } from "obsidian";
import {
    testFasterWhisper,
    testLlamaCli,
    testLlamaServer,
    testWhisperCli,
    testWhisperServer,
    testYtDlp,
} from "./pipeline";

export type SttEngineType = "whisper-cli" | "whisper-server" | "faster-whisper";
export type LlmEngineMode = "llama-server" | "llama-cli";
export type LlamaMtpMode = "builtin" | "separate" | "off";

export interface TranscribeSettings {
    enabled: boolean;
    targetFolder: string;
    ytDlpPath: string;
    sttEngine: SttEngineType;
    whisperCliPath: string;
    whisperModelPath: string;
    whisperServerUrl: string;
    whisperLanguage: string;
    fasterWhisperPythonPath: string;
    fasterWhisperModel: string;
    fasterWhisperComputeType: "float16" | "int8" | "int8_float16";
    llmMode: LlmEngineMode;
    llamaServerPath: string;
    llamaServerAutoManage: boolean;
    llamaCliPath: string;
    llamaModelPath: string;
    llamaMtpMode: LlamaMtpMode;
    llamaMtpModelPath: string;
    llamaMtpMax: number;
    llamaServerUrl: string;
    llamaNgl: number;
    llamaFlashAttn: boolean;
    llamaContextSize: number;
    llamaThreads: number;
    highlightBatchSize: number;
    highlightPrompt: string;
}

export const DEFAULT_HIGHLIGHT_PROMPT =
    "Analyze these numbered sentences. Identify ONLY the sentences containing fundamental principles, causal mechanisms, core claims, or counter-intuitive findings. Return ONLY a JSON list of line IDs: [12, 15, 34].";

export const DEFAULT_TRANSCRIBE_SETTINGS: TranscribeSettings = {
    enabled: true,
    targetFolder: "",
    ytDlpPath: "yt-dlp",
    sttEngine: "whisper-cli",
    whisperCliPath: "whisper-cli.exe",
    whisperModelPath: "",
    whisperServerUrl: "http://127.0.0.1:8081/inference",
    whisperLanguage: "auto",
    fasterWhisperPythonPath: "python",
    fasterWhisperModel: "large-v3-turbo",
    fasterWhisperComputeType: "float16",
    llmMode: "llama-server",
    llamaServerPath: "llama-server.exe",
    llamaServerAutoManage: true,
    llamaCliPath: "llama-cli.exe",
    llamaModelPath: "",
    llamaMtpMode: "builtin",
    llamaMtpModelPath: "",
    llamaMtpMax: 4,
    llamaServerUrl: "http://127.0.0.1:8080",
    llamaNgl: 999,
    llamaFlashAttn: true,
    llamaContextSize: 16384,
    llamaThreads: 8,
    highlightBatchSize: 80,
    highlightPrompt: DEFAULT_HIGHLIGHT_PROMPT,
};

interface TranscribeSettingsPluginApi {
    settings: {
        transcribe: TranscribeSettings;
    };
    saveSettings: () => Promise<void>;
}

function toInt(value: unknown, fallback: number, min: number, max: number): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
        return fallback;
    }
    return Math.max(min, Math.min(max, Math.floor(parsed)));
}

export function normalizeTranscribeSettings(
    data: Partial<TranscribeSettings> | null | undefined,
): TranscribeSettings {
    const sttEngine: SttEngineType =
        data?.sttEngine === "whisper-server" || data?.sttEngine === "faster-whisper"
            ? data.sttEngine
            : "whisper-cli";

    const llmMode: LlmEngineMode = data?.llmMode === "llama-cli" ? "llama-cli" : "llama-server";

    const llamaMtpMode: LlamaMtpMode =
        data?.llamaMtpMode === "separate" || data?.llamaMtpMode === "off"
            ? data.llamaMtpMode
            : "builtin";

    const computeType: "float16" | "int8" | "int8_float16" =
        data?.fasterWhisperComputeType === "int8" || data?.fasterWhisperComputeType === "int8_float16"
            ? data.fasterWhisperComputeType
            : "float16";

    const folder = String(data?.targetFolder ?? DEFAULT_TRANSCRIBE_SETTINGS.targetFolder)
        .trim()
        .replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "");

    return {
        enabled: data?.enabled ?? DEFAULT_TRANSCRIBE_SETTINGS.enabled,
        targetFolder: folder,
        ytDlpPath: String(data?.ytDlpPath ?? DEFAULT_TRANSCRIBE_SETTINGS.ytDlpPath).trim() || "yt-dlp",
        sttEngine,
        whisperCliPath:
            String(data?.whisperCliPath ?? DEFAULT_TRANSCRIBE_SETTINGS.whisperCliPath).trim() || "whisper-cli.exe",
        whisperModelPath: String(data?.whisperModelPath ?? "").trim(),
        whisperServerUrl:
            String(data?.whisperServerUrl ?? DEFAULT_TRANSCRIBE_SETTINGS.whisperServerUrl).trim() ||
            DEFAULT_TRANSCRIBE_SETTINGS.whisperServerUrl,
        whisperLanguage: String(data?.whisperLanguage ?? "auto").trim() || "auto",
        fasterWhisperPythonPath:
            String(data?.fasterWhisperPythonPath ?? DEFAULT_TRANSCRIBE_SETTINGS.fasterWhisperPythonPath).trim() ||
            "python",
        fasterWhisperModel:
            String(data?.fasterWhisperModel ?? DEFAULT_TRANSCRIBE_SETTINGS.fasterWhisperModel).trim() ||
            "large-v3-turbo",
        fasterWhisperComputeType: computeType,
        llmMode,
        llamaServerPath:
            String(data?.llamaServerPath ?? DEFAULT_TRANSCRIBE_SETTINGS.llamaServerPath).trim() || "llama-server.exe",
        llamaServerAutoManage: data?.llamaServerAutoManage ?? DEFAULT_TRANSCRIBE_SETTINGS.llamaServerAutoManage,
        llamaCliPath:
            String(data?.llamaCliPath ?? DEFAULT_TRANSCRIBE_SETTINGS.llamaCliPath).trim() || "llama-cli.exe",
        llamaModelPath: String(data?.llamaModelPath ?? "").trim(),
        llamaMtpMode,
        llamaMtpModelPath: String(data?.llamaMtpModelPath ?? "").trim(),
        llamaMtpMax: toInt(data?.llamaMtpMax, DEFAULT_TRANSCRIBE_SETTINGS.llamaMtpMax, 1, 16),
        llamaServerUrl:
            String(data?.llamaServerUrl ?? DEFAULT_TRANSCRIBE_SETTINGS.llamaServerUrl)
                .trim()
                .replace(/\/+$/, "") || DEFAULT_TRANSCRIBE_SETTINGS.llamaServerUrl,
        llamaNgl: toInt(data?.llamaNgl, DEFAULT_TRANSCRIBE_SETTINGS.llamaNgl, 0, 999),
        llamaFlashAttn: data?.llamaFlashAttn ?? DEFAULT_TRANSCRIBE_SETTINGS.llamaFlashAttn,
        llamaContextSize: toInt(data?.llamaContextSize, DEFAULT_TRANSCRIBE_SETTINGS.llamaContextSize, 2048, 131072),
        llamaThreads: toInt(data?.llamaThreads, DEFAULT_TRANSCRIBE_SETTINGS.llamaThreads, 1, 128),
        highlightBatchSize: toInt(data?.highlightBatchSize, DEFAULT_TRANSCRIBE_SETTINGS.highlightBatchSize, 20, 200),
        highlightPrompt: String(data?.highlightPrompt ?? DEFAULT_HIGHLIGHT_PROMPT).trim() || DEFAULT_HIGHLIGHT_PROMPT,
    };
}

export class TranscribeSettingsRenderer {
    private readonly plugin: TranscribeSettingsPluginApi;

    constructor(plugin: TranscribeSettingsPluginApi) {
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
                new Notice(res.ok ? `OK: ${res.message}` : `Failed: ${res.message}`, 7000);
            })
            .catch((err) => {
                new Notice(`Test error: ${err instanceof Error ? err.message : String(err)}`, 7000);
            })
            .finally(() => {
                buttonEl.disabled = false;
                buttonEl.textContent = originalText;
            });
    }

    render(containerEl: HTMLElement, rerender: () => void): void {
        const cfg = this.plugin.settings.transcribe;

        new Setting(containerEl)
            .setName("Enable transcribe pipeline")
            .setDesc("Register Transcribe in the floating assistant dot and enable the Dual-Pane Review Workspace.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.enabled).onChange(async (value) => {
                    cfg.enabled = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Default folder")
            .setDesc("Vault folder where synthesis notes are created. Leave empty for vault root.")
            .addText((text) => {
                text.inputEl.addClass("wop-responsive-input");
                return text
                    .setPlaceholder("Leave empty for vault root")
                    .setValue(cfg.targetFolder)
                    .onChange(async (value) => {
                        cfg.targetFolder = value.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
                        await this.plugin.saveSettings();
                    });
            });

        new Setting(containerEl)
            .setName("yt-dlp executable path")
            .setDesc("Full path or command name for yt-dlp (e.g. C:\\tools\\yt-dlp.exe). Test also verifies ffmpeg.")
            .addText((text) => {
                text.inputEl.addClass("wop-responsive-input");
                return text
                    .setPlaceholder("yt-dlp")
                    .setValue(cfg.ytDlpPath)
                    .onChange(async (value) => {
                        cfg.ytDlpPath = value.trim() || "yt-dlp";
                        await this.plugin.saveSettings();
                    });
            })
            .addButton((btn) =>
                btn.setButtonText("Test").onClick(() => {
                    this.runTestWithButton(btn.buttonEl, () => testYtDlp(cfg));
                }),
            );

        containerEl.createEl("h4", { text: "Speech-to-Text Engine" });

        new Setting(containerEl)
            .setName("STT backend")
            .setDesc("Choose whisper.cpp (CLI or Server) or faster-whisper (CTranslate2).")
            .addDropdown((dropdown) =>
                dropdown
                    .addOption("whisper-cli", "whisper.cpp (whisper-cli.exe)")
                    .addOption("whisper-server", "whisper.cpp (whisper-server.exe)")
                    .addOption("faster-whisper", "faster-whisper (Python / CTranslate2)")
                    .setValue(cfg.sttEngine)
                    .onChange(async (value) => {
                        cfg.sttEngine = value as SttEngineType;
                        await this.plugin.saveSettings();
                        rerender();
                    }),
            );

        if (cfg.sttEngine === "whisper-cli") {
            new Setting(containerEl)
                .setName("whisper-cli executable path")
                .setDesc("Test verifies both whisper-cli executable and the configured GGML/GGUF model file.")
                .addText((text) => {
                    text.inputEl.addClass("wop-responsive-input");
                    return text
                        .setPlaceholder("C:\\path\\to\\whisper-cli.exe")
                        .setValue(cfg.whisperCliPath)
                        .onChange(async (value) => {
                            cfg.whisperCliPath = value.trim();
                            await this.plugin.saveSettings();
                        });
                })
                .addButton((btn) =>
                    btn.setButtonText("Test").onClick(() => {
                        this.runTestWithButton(btn.buttonEl, () => testWhisperCli(cfg));
                    }),
                );

            new Setting(containerEl)
                .setName("whisper GGML/GGUF model path")
                .setDesc("Path to ggml-large-v3-turbo.bin or compatible model file.")
                .addText((text) => {
                    text.inputEl.addClass("wop-responsive-input");
                    return text
                        .setPlaceholder("C:\\models\\ggml-large-v3-turbo.bin")
                        .setValue(cfg.whisperModelPath)
                        .onChange(async (value) => {
                            cfg.whisperModelPath = value.trim();
                            await this.plugin.saveSettings();
                        });
                });
        } else if (cfg.sttEngine === "whisper-server") {
            new Setting(containerEl)
                .setName("whisper-server inference URL")
                .addText((text) => {
                    text.inputEl.addClass("wop-responsive-input");
                    return text
                        .setPlaceholder("http://127.0.0.1:8081/inference")
                        .setValue(cfg.whisperServerUrl)
                        .onChange(async (value) => {
                            cfg.whisperServerUrl = value.trim();
                            await this.plugin.saveSettings();
                        });
                })
                .addButton((btn) =>
                    btn.setButtonText("Test").onClick(() => {
                        this.runTestWithButton(btn.buttonEl, () => testWhisperServer(cfg));
                    }),
                );
        } else {
            new Setting(containerEl)
                .setName("Python executable path")
                .setDesc("Python environment where faster-whisper is installed. Test verifies package and CUDA devices.")
                .addText((text) => {
                    text.inputEl.addClass("wop-responsive-input");
                    return text
                        .setPlaceholder("python")
                        .setValue(cfg.fasterWhisperPythonPath)
                        .onChange(async (value) => {
                            cfg.fasterWhisperPythonPath = value.trim() || "python";
                            await this.plugin.saveSettings();
                        });
                })
                .addButton((btn) =>
                    btn.setButtonText("Test").onClick(() => {
                        this.runTestWithButton(btn.buttonEl, () => testFasterWhisper(cfg));
                    }),
                );

            new Setting(containerEl)
                .setName("faster-whisper model")
                .addText((text) =>
                    text
                        .setPlaceholder("large-v3-turbo")
                        .setValue(cfg.fasterWhisperModel)
                        .onChange(async (value) => {
                            cfg.fasterWhisperModel = value.trim() || "large-v3-turbo";
                            await this.plugin.saveSettings();
                        }),
                );

            new Setting(containerEl)
                .setName("Compute type")
                .addDropdown((dropdown) =>
                    dropdown
                        .addOption("float16", "float16 (NVIDIA Tensor Cores)")
                        .addOption("int8_float16", "int8_float16")
                        .addOption("int8", "int8")
                        .setValue(cfg.fasterWhisperComputeType)
                        .onChange(async (value) => {
                            cfg.fasterWhisperComputeType = value as "float16" | "int8" | "int8_float16";
                            await this.plugin.saveSettings();
                        }),
                );
        }

        new Setting(containerEl)
            .setName("Language code")
            .setDesc("Use 'auto' for automatic multilingual detection, or ISO code (e.g. en, vi, ja).")
            .addText((text) =>
                text
                    .setPlaceholder("auto")
                    .setValue(cfg.whisperLanguage)
                    .onChange(async (value) => {
                        cfg.whisperLanguage = value.trim() || "auto";
                        await this.plugin.saveSettings();
                    }),
            );

        containerEl.createEl("h4", { text: "Highlighting Engine (llama.cpp)" });

        new Setting(containerEl)
            .setName("llama.cpp execution mode")
            .setDesc("Server mode supports MTP (--draft-max 4) and on-demand start/stop for clean VRAM release.")
            .addDropdown((dropdown) =>
                dropdown
                    .addOption("llama-server", "llama-server.exe (Recommended, MTP supported)")
                    .addOption("llama-cli", "llama-cli.exe (Subprocess)")
                    .setValue(cfg.llmMode)
                    .onChange(async (value) => {
                        cfg.llmMode = value as LlmEngineMode;
                        await this.plugin.saveSettings();
                        rerender();
                    }),
            );

        if (cfg.llmMode === "llama-server") {
            new Setting(containerEl)
                .setName("llama-server executable path")
                .setDesc("Path to llama-server.exe. Used when auto-managing the server lifecycle and for testing.")
                .addText((text) => {
                    text.inputEl.addClass("wop-responsive-input");
                    return text
                        .setPlaceholder("C:\\path\\to\\llama-server.exe")
                        .setValue(cfg.llamaServerPath)
                        .onChange(async (value) => {
                            cfg.llamaServerPath = value.trim();
                            await this.plugin.saveSettings();
                        });
                })
                .addButton((btn) =>
                    btn.setButtonText("Test").onClick(() => {
                        this.runTestWithButton(btn.buttonEl, () => testLlamaServer(cfg));
                    }),
                );

            new Setting(containerEl)
                .setName("Auto-start & stop llama-server per job")
                .setDesc("Launch llama-server.exe on demand with the model below and kill its process tree when done to free VRAM.")
                .addToggle((toggle) =>
                    toggle.setValue(cfg.llamaServerAutoManage).onChange(async (value) => {
                        cfg.llamaServerAutoManage = value;
                        await this.plugin.saveSettings();
                    }),
                );

            new Setting(containerEl)
                .setName("llama-server base URL")
                .setDesc("Host and port for llama-server (used directly if already running, or bound when auto-started).")
                .addText((text) => {
                    text.inputEl.addClass("wop-responsive-input");
                    return text
                        .setPlaceholder("http://127.0.0.1:8080")
                        .setValue(cfg.llamaServerUrl)
                        .onChange(async (value) => {
                            cfg.llamaServerUrl = value.trim().replace(/\/+$/, "");
                            await this.plugin.saveSettings();
                        });
                });
        } else {
            new Setting(containerEl)
                .setName("llama-cli executable path")
                .addText((text) => {
                    text.inputEl.addClass("wop-responsive-input");
                    return text
                        .setPlaceholder("C:\\path\\to\\llama-cli.exe")
                        .setValue(cfg.llamaCliPath)
                        .onChange(async (value) => {
                            cfg.llamaCliPath = value.trim();
                            await this.plugin.saveSettings();
                        });
                })
                .addButton((btn) =>
                    btn.setButtonText("Test").onClick(() => {
                        this.runTestWithButton(btn.buttonEl, () => testLlamaCli(cfg));
                    }),
                );
        }

        new Setting(containerEl)
            .setName("Main GGUF model path")
            .setDesc("Path to the GGUF model used by llama-server / llama-cli.")
            .addText((text) => {
                text.inputEl.addClass("wop-responsive-input");
                return text
                    .setPlaceholder("C:\\models\\model-q4_k_m.gguf")
                    .setValue(cfg.llamaModelPath)
                    .onChange(async (value) => {
                        cfg.llamaModelPath = value.trim();
                        await this.plugin.saveSettings();
                    });
            });

        if (cfg.llmMode === "llama-server") {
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
                new Setting(containerEl)
                    .setName("Separate MTP / draft GGUF path")
                    .setDesc("Path to the external MTP or draft GGUF passed via -md.")
                    .addText((text) => {
                        text.inputEl.addClass("wop-responsive-input");
                        return text
                            .setPlaceholder("C:\\models\\model-mtp-draft.gguf")
                            .setValue(cfg.llamaMtpModelPath)
                            .onChange(async (value) => {
                                cfg.llamaMtpModelPath = value.trim();
                                await this.plugin.saveSettings();
                            });
                    });
            }

            if (cfg.llamaMtpMode !== "off") {
                new Setting(containerEl)
                    .setName("MTP n-max (--draft-max)")
                    .setDesc("Maximum draft/MTP tokens per step (default: 4).")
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

        new Setting(containerEl)
            .setName("Highlight batch size (sentences)")
            .setDesc("Number of sentences scored per llama.cpp batch (50–100 recommended).")
            .addText((text) => {
                text.setValue(String(cfg.highlightBatchSize)).onChange(async (value) => {
                    if (!value.trim()) {
                        return;
                    }
                    cfg.highlightBatchSize = toInt(value, 80, 20, 200);
                    await this.plugin.saveSettings();
                });
                text.inputEl.addEventListener("blur", () => {
                    text.setValue(String(cfg.highlightBatchSize));
                });
                return text;
            });

        new Setting(containerEl)
            .setName("Extraction prompt")
            .setDesc("Structured prompt sent to llama.cpp to return a JSON array of line IDs.")
            .addTextArea((area) => {
                area.inputEl.rows = 4;
                area.inputEl.addClass("wop-responsive-input");
                return area.setValue(cfg.highlightPrompt).onChange(async (value) => {
                    cfg.highlightPrompt = value.trim() || DEFAULT_HIGHLIGHT_PROMPT;
                    await this.plugin.saveSettings();
                });
            });
    }
}
