import { App, Notice, Setting } from "obsidian";
import { addVaultFolderPickerSetting, browseLocalFile } from "../../utils/vaultPickers";
import {
    testFasterWhisper,
    testFfmpeg,
    testLlamaCli,
    testLlamaServer,
    testWhisperCli,
    testWhisperServer,
    testYtDlp,
} from "./pipeline";

export type SttEngineType = "whisper-cli" | "whisper-server" | "faster-whisper";
export type LlmEngineMode = "llama-server" | "llama-cli";
export type LlamaMtpMode = "builtin" | "separate" | "off";
export type WhisperParallelMode = "auto" | "1" | "2" | "3" | "4";

export interface TranscribeSettings {
    enabled: boolean;
    autoReopenCachedTranscript: boolean;
    targetFolder: string;
    ytDlpPath: string;
    ffmpegPath: string;
    sttEngine: SttEngineType;
    whisperCliPath: string;
    whisperModelPath: string;
    whisperServerUrl: string;
    whisperLanguage: string;
    whisperParallelMode: WhisperParallelMode;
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
    autoReopenCachedTranscript: true,
    targetFolder: "",
    ytDlpPath: "yt-dlp",
    ffmpegPath: "ffmpeg",
    sttEngine: "whisper-cli",
    whisperCliPath: "whisper-cli.exe",
    whisperModelPath: "",
    whisperServerUrl: "http://127.0.0.1:8081/inference",
    whisperLanguage: "auto",
    whisperParallelMode: "auto",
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
    app: App;
    settings: {
        transcribe: TranscribeSettings;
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

    const whisperParallelMode: WhisperParallelMode =
        data?.whisperParallelMode === "1" ||
        data?.whisperParallelMode === "2" ||
        data?.whisperParallelMode === "3" ||
        data?.whisperParallelMode === "4"
            ? data.whisperParallelMode
            : "auto";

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
        autoReopenCachedTranscript: data?.autoReopenCachedTranscript ?? DEFAULT_TRANSCRIBE_SETTINGS.autoReopenCachedTranscript,
        targetFolder: folder,
        ytDlpPath: String(data?.ytDlpPath ?? DEFAULT_TRANSCRIBE_SETTINGS.ytDlpPath).trim() || DEFAULT_TRANSCRIBE_SETTINGS.ytDlpPath,
        ffmpegPath: String(data?.ffmpegPath ?? DEFAULT_TRANSCRIBE_SETTINGS.ffmpegPath).trim() || DEFAULT_TRANSCRIBE_SETTINGS.ffmpegPath,
        sttEngine,
        whisperCliPath:
            String(data?.whisperCliPath ?? DEFAULT_TRANSCRIBE_SETTINGS.whisperCliPath).trim() ||
            DEFAULT_TRANSCRIBE_SETTINGS.whisperCliPath,
        whisperModelPath: String(data?.whisperModelPath ?? "").trim(),
        whisperServerUrl:
            String(data?.whisperServerUrl ?? DEFAULT_TRANSCRIBE_SETTINGS.whisperServerUrl).trim() ||
            DEFAULT_TRANSCRIBE_SETTINGS.whisperServerUrl,
        whisperLanguage: String(data?.whisperLanguage ?? "auto").trim() || "auto",
        whisperParallelMode,
        fasterWhisperPythonPath:
            String(data?.fasterWhisperPythonPath ?? DEFAULT_TRANSCRIBE_SETTINGS.fasterWhisperPythonPath).trim() ||
            DEFAULT_TRANSCRIBE_SETTINGS.fasterWhisperPythonPath,
        fasterWhisperModel:
            String(data?.fasterWhisperModel ?? DEFAULT_TRANSCRIBE_SETTINGS.fasterWhisperModel).trim() ||
            DEFAULT_TRANSCRIBE_SETTINGS.fasterWhisperModel,
        fasterWhisperComputeType: computeType,
        llmMode,
        llamaServerPath:
            String(data?.llamaServerPath ?? DEFAULT_TRANSCRIBE_SETTINGS.llamaServerPath).trim() ||
            DEFAULT_TRANSCRIBE_SETTINGS.llamaServerPath,
        llamaServerAutoManage: data?.llamaServerAutoManage ?? DEFAULT_TRANSCRIBE_SETTINGS.llamaServerAutoManage,
        llamaCliPath:
            String(data?.llamaCliPath ?? DEFAULT_TRANSCRIBE_SETTINGS.llamaCliPath).trim() ||
            DEFAULT_TRANSCRIBE_SETTINGS.llamaCliPath,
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
            desc?: string;
            placeholder: string;
            value: string;
            dialogTitle: string;
            filters: Array<{ name: string; extensions: string[] }>;
            onChange: (nextVal: string) => Promise<void>;
            onTest?: () => Promise<{ ok: boolean; message: string }>;
        },
    ): void {
        const setting = new Setting(containerEl).setName(options.name);
        if (options.desc) {
            setting.setDesc(options.desc);
        }

        let textRef: { setValue: (v: string) => unknown } | null = null;
        setting.addText((text) => {
            textRef = text;
            text.inputEl.addClass("wop-path-input");
            return text
                .setPlaceholder(options.placeholder)
                .setValue(options.value)
                .onChange(async (value) => {
                    await options.onChange(value.trim());
                });
        });

        setting.addButton((btn) =>
            btn.setButtonText("Browse").onClick(async () => {
                const picked = await browseLocalFile({
                    title: options.dialogTitle,
                    filters: options.filters,
                });
                if (picked) {
                    textRef?.setValue(picked);
                    await options.onChange(picked);
                }
            }),
        );

        if (options.onTest) {
            const testFn = options.onTest;
            setting.addButton((btn) =>
                btn.setButtonText("Test").onClick(() => {
                    this.runTestWithButton(btn.buttonEl, testFn);
                }),
            );
        }
    }

    render(containerEl: HTMLElement, rerender: () => void): void {
        const cfg = this.plugin.settings.transcribe;

        new Setting(containerEl)
            .setName("Enable transcribe pipeline")
            .setDesc("Pipeline order: yt-dlp → load Whisper (max) → unload Whisper → load llama-server (max) → unload LLM → notify done.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.enabled).onChange(async (value) => {
                    cfg.enabled = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Auto-reopen cached transcript with note")
            .setDesc("When opening a synthesis note whose transcript cache still exists, automatically reopen the right-pane Highlight Viewer.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.autoReopenCachedTranscript).onChange(async (value) => {
                    cfg.autoReopenCachedTranscript = value;
                    await this.plugin.saveSettings();
                }),
            );

        addVaultFolderPickerSetting(containerEl, this.plugin.app, {
            name: "Default folder",
            desc: "Vault folder where synthesis notes are created.",
            value: cfg.targetFolder,
            onSelect: async (folderPath) => {
                cfg.targetFolder = folderPath;
                await this.plugin.saveSettings();
            },
        });

        this.addFileBrowseSetting(containerEl, {
            name: "yt-dlp executable path",
            desc: "Select yt-dlp.exe (or leave 'yt-dlp' if on PATH).",
            placeholder: "yt-dlp",
            value: cfg.ytDlpPath,
            dialogTitle: "Select yt-dlp executable",
            filters: EXE_FILTERS,
            onChange: async (value) => {
                cfg.ytDlpPath = value || DEFAULT_TRANSCRIBE_SETTINGS.ytDlpPath;
                await this.plugin.saveSettings();
            },
            onTest: () => testYtDlp(cfg),
        });

        this.addFileBrowseSetting(containerEl, {
            name: "ffmpeg executable path",
            desc: "Select ffmpeg.exe (passed to yt-dlp via --ffmpeg-location for 16 kHz mono WAV extraction).",
            placeholder: "ffmpeg",
            value: cfg.ffmpegPath,
            dialogTitle: "Select ffmpeg executable",
            filters: EXE_FILTERS,
            onChange: async (value) => {
                cfg.ffmpegPath = value || DEFAULT_TRANSCRIBE_SETTINGS.ffmpegPath;
                await this.plugin.saveSettings();
            },
            onTest: () => testFfmpeg(cfg),
        });

        containerEl.createEl("h4", { text: "Speech-to-text engine" });

        new Setting(containerEl)
            .setName("STT backend")
            .setDesc("Choose whisper.cpp (CLI or server) or faster-whisper (CTranslate2).")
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

        new Setting(containerEl)
            .setName("Parallel whisper workers")
            .setDesc("Auto inspects free GPU VRAM (via nvidia-smi) to pick optimal whisper.cpp -p processors or faster-whisper batch size.")
            .addDropdown((dropdown) =>
                dropdown
                    .addOption("auto", "Auto (optimal VRAM)")
                    .addOption("1", "1 worker (lowest VRAM)")
                    .addOption("2", "2 parallel workers")
                    .addOption("3", "3 parallel workers")
                    .addOption("4", "4 parallel workers (max speed)")
                    .setValue(cfg.whisperParallelMode)
                    .onChange(async (value) => {
                        cfg.whisperParallelMode = value as WhisperParallelMode;
                        await this.plugin.saveSettings();
                    }),
            );

        if (cfg.sttEngine === "whisper-cli") {
            this.addFileBrowseSetting(containerEl, {
                name: "whisper-cli executable path",
                desc: "Test verifies both whisper-cli executable and the configured GGML/GGUF model file.",
                placeholder: "C:\\path\\to\\whisper-cli.exe",
                value: cfg.whisperCliPath,
                dialogTitle: "Select whisper-cli executable",
                filters: EXE_FILTERS,
                onChange: async (value) => {
                    cfg.whisperCliPath = value || DEFAULT_TRANSCRIBE_SETTINGS.whisperCliPath;
                    await this.plugin.saveSettings();
                },
                onTest: () => testWhisperCli(cfg),
            });

            this.addFileBrowseSetting(containerEl, {
                name: "whisper GGML/GGUF model path",
                desc: "Path to ggml-large-v3-turbo.bin or compatible model file.",
                placeholder: "C:\\models\\ggml-large-v3-turbo.bin",
                value: cfg.whisperModelPath,
                dialogTitle: "Select whisper GGML/GGUF model",
                filters: MODEL_FILTERS,
                onChange: async (value) => {
                    cfg.whisperModelPath = value;
                    await this.plugin.saveSettings();
                },
            });
        } else if (cfg.sttEngine === "whisper-server") {
            new Setting(containerEl)
                .setName("whisper-server inference URL")
                .addText((text) => {
                    text.inputEl.addClass("wop-path-input");
                    return text
                        .setPlaceholder("http://127.0.0.1:8081/inference")
                        .setValue(cfg.whisperServerUrl)
                        .onChange(async (value) => {
                            cfg.whisperServerUrl = value.trim() || DEFAULT_TRANSCRIBE_SETTINGS.whisperServerUrl;
                            await this.plugin.saveSettings();
                        });
                })
                .addButton((btn) =>
                    btn.setButtonText("Test").onClick(() => {
                        this.runTestWithButton(btn.buttonEl, () => testWhisperServer(cfg));
                    }),
                );
        } else {
            this.addFileBrowseSetting(containerEl, {
                name: "Python executable path",
                desc: "Python environment where faster-whisper is installed. Test verifies package and CUDA devices.",
                placeholder: "python",
                value: cfg.fasterWhisperPythonPath,
                dialogTitle: "Select Python executable",
                filters: EXE_FILTERS,
                onChange: async (value) => {
                    cfg.fasterWhisperPythonPath = value || DEFAULT_TRANSCRIBE_SETTINGS.fasterWhisperPythonPath;
                    await this.plugin.saveSettings();
                },
                onTest: () => testFasterWhisper(cfg),
            });

            new Setting(containerEl)
                .setName("faster-whisper model")
                .addText((text) =>
                    text
                        .setPlaceholder("large-v3-turbo")
                        .setValue(cfg.fasterWhisperModel)
                        .onChange(async (value) => {
                            cfg.fasterWhisperModel = value.trim() || DEFAULT_TRANSCRIBE_SETTINGS.fasterWhisperModel;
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

        containerEl.createEl("h4", { text: "Highlighting engine (llama.cpp)" });

        new Setting(containerEl)
            .setName("llama.cpp execution mode")
            .setDesc("Recommended: llama-server loads the GGUF once after Whisper unloads, scores all batches with MTP, then unloads completely.")
            .addDropdown((dropdown) =>
                dropdown
                    .addOption("llama-server", "llama-server.exe (Recommended, MTP + auto unload)")
                    .addOption("llama-cli", "llama-cli.exe (Legacy subprocess)")
                    .setValue(cfg.llmMode)
                    .onChange(async (value) => {
                        cfg.llmMode = value as LlmEngineMode;
                        await this.plugin.saveSettings();
                        rerender();
                    }),
            );

        if (cfg.llmMode === "llama-server") {
            new Setting(containerEl)
                .setName("Auto-start & unload llama-server per job")
                .setDesc("Start llama-server.exe only after Whisper unloads, then terminate its process tree when highlighting completes.")
                .addToggle((toggle) =>
                    toggle.setValue(cfg.llamaServerAutoManage).onChange(async (value) => {
                        cfg.llamaServerAutoManage = value;
                        await this.plugin.saveSettings();
                        rerender();
                    }),
                );

            if (cfg.llamaServerAutoManage) {
                this.addFileBrowseSetting(containerEl, {
                    name: "llama-server executable path",
                    desc: "Path to llama-server.exe. Loaded at max GPU layers after Whisper finishes and killed immediately after.",
                    placeholder: "C:\\path\\to\\llama-server.exe",
                    value: cfg.llamaServerPath,
                    dialogTitle: "Select llama-server executable",
                    filters: EXE_FILTERS,
                    onChange: async (value) => {
                        cfg.llamaServerPath = value || DEFAULT_TRANSCRIBE_SETTINGS.llamaServerPath;
                        await this.plugin.saveSettings();
                    },
                    onTest: () => testLlamaServer(cfg),
                });
            }

            const urlSetting = new Setting(containerEl)
                .setName("llama-server base URL")
                .setDesc("Host and port bound when auto-started (or used directly if auto-manage is off).")
                .addText((text) => {
                    text.inputEl.addClass("wop-path-input");
                    return text
                        .setPlaceholder("http://127.0.0.1:8080")
                        .setValue(cfg.llamaServerUrl)
                        .onChange(async (value) => {
                            cfg.llamaServerUrl =
                                value.trim().replace(/\/+$/, "") || DEFAULT_TRANSCRIBE_SETTINGS.llamaServerUrl;
                            await this.plugin.saveSettings();
                        });
                });

            if (!cfg.llamaServerAutoManage) {
                urlSetting.addButton((btn) =>
                    btn.setButtonText("Test").onClick(() => {
                        this.runTestWithButton(btn.buttonEl, () => testLlamaServer(cfg));
                    }),
                );
            }
        } else {
            this.addFileBrowseSetting(containerEl, {
                name: "llama-cli executable path",
                placeholder: "C:\\path\\to\\llama-cli.exe",
                value: cfg.llamaCliPath,
                dialogTitle: "Select llama-cli executable",
                filters: EXE_FILTERS,
                onChange: async (value) => {
                    cfg.llamaCliPath = value || DEFAULT_TRANSCRIBE_SETTINGS.llamaCliPath;
                    await this.plugin.saveSettings();
                },
                onTest: () => testLlamaCli(cfg),
            });
        }

        if (cfg.llmMode === "llama-cli" || cfg.llamaServerAutoManage) {
            this.addFileBrowseSetting(containerEl, {
                name: "Main GGUF model path",
                desc: "Path to the GGUF model used by llama-server / llama-cli.",
                placeholder: "C:\\models\\model-q4_k_m.gguf",
                value: cfg.llamaModelPath,
                dialogTitle: "Select main GGUF model",
                filters: MODEL_FILTERS,
                onChange: async (value) => {
                    cfg.llamaModelPath = value;
                    await this.plugin.saveSettings();
                },
            });
        }

        if (cfg.llmMode === "llama-server" && cfg.llamaServerAutoManage) {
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
                area.inputEl.addClass("wop-prompt-textarea");
                return area.setValue(cfg.highlightPrompt).onChange(async (value) => {
                    cfg.highlightPrompt = value.trim() || DEFAULT_HIGHLIGHT_PROMPT;
                    await this.plugin.saveSettings();
                });
            });
    }
}
