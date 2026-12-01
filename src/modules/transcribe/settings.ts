import { App, Notice, Setting } from "obsidian";
import { addVaultFolderPickerSetting, browseLocalFile } from "../../utils/vaultPickers";
import {
    testFfmpeg,
    testLlamaServer,
    testSttServer,
    testYtDlp,
} from "./pipeline";

export type SttServerKind = "whisper-server" | "openai-compatible";
export type LlamaMtpMode = "builtin" | "separate" | "off";

export interface TranscribeSettings {
    enabled: boolean;
    autoReopenCachedTranscript: boolean;
    targetFolder: string;
    ytDlpPath: string;
    ffmpegPath: string;
    sttServerKind: SttServerKind;
    sttServerAutoManage: boolean;
    sttServerPath: string;
    sttModelPath: string;
    sttVadModelPath: string;
    sttServerUrl: string;
    sttLanguage: string;
    sttParallelRequests: number;
    sttUseMetadataPrompt: boolean;
    sttAudioNormalize: boolean;
    sttCustomGlossary: string;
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
    highlightBatchSize: number;
    highlightPrompt: string;
    captureInterestingImages: boolean;
    llamaMmprojPath: string;
    maxInterestingImages: number;
}

export const DEFAULT_HIGHLIGHT_PROMPT =
    "Analyze these numbered sentences. Identify ONLY the sentences containing fundamental principles, causal mechanisms, core claims, or counter-intuitive findings. Return ONLY a JSON list of line IDs: [12, 15, 34].";

export const DEFAULT_TRANSCRIBE_SETTINGS: TranscribeSettings = {
    enabled: true,
    autoReopenCachedTranscript: true,
    targetFolder: "",
    ytDlpPath: "yt-dlp",
    ffmpegPath: "ffmpeg",
    sttServerKind: "whisper-server",
    sttServerAutoManage: true,
    sttServerPath: "whisper-server",
    sttModelPath: "",
    sttVadModelPath: "",
    sttServerUrl: "http://127.0.0.1:8178/inference",
    sttLanguage: "auto",
    sttParallelRequests: 0,
    sttUseMetadataPrompt: true,
    sttAudioNormalize: true,
    sttCustomGlossary: "",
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
    highlightBatchSize: 80,
    highlightPrompt: DEFAULT_HIGHLIGHT_PROMPT,
    captureInterestingImages: false,
    llamaMmprojPath: "",
    maxInterestingImages: 8,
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

function readLegacyString(raw: Record<string, unknown>, key: string): string | undefined {
    const val = raw[key];
    return typeof val === "string" && val.trim() ? val.trim() : undefined;
}

export function normalizeTranscribeSettings(
    data: Partial<TranscribeSettings> | null | undefined,
): TranscribeSettings {
    const raw = (data ?? {}) as Record<string, unknown>;

    const sttServerKind: SttServerKind =
        data?.sttServerKind === "openai-compatible" ? "openai-compatible" : "whisper-server";

    const llamaMtpMode: LlamaMtpMode =
        data?.llamaMtpMode === "separate" || data?.llamaMtpMode === "off"
            ? data.llamaMtpMode
            : "builtin";

    const folder = String(data?.targetFolder ?? DEFAULT_TRANSCRIBE_SETTINGS.targetFolder)
        .trim()
        .replace(/\\/g, "/")
        .replace(/^\/+|\/+$/g, "");

    // Backward-compatible migration from legacy whisperModelPath / whisperServerUrl / whisperLanguage / whisperParallelMode.
    const migratedModelPath =
        (typeof data?.sttModelPath === "string" ? data.sttModelPath.trim() : undefined) ??
        readLegacyString(raw, "whisperModelPath") ??
        "";

    const migratedServerUrl =
        (typeof data?.sttServerUrl === "string" && data.sttServerUrl.trim() ? data.sttServerUrl.trim() : undefined) ??
        readLegacyString(raw, "whisperServerUrl") ??
        DEFAULT_TRANSCRIBE_SETTINGS.sttServerUrl;

    const migratedLanguage =
        (typeof data?.sttLanguage === "string" && data.sttLanguage.trim() ? data.sttLanguage.trim() : undefined) ??
        readLegacyString(raw, "whisperLanguage") ??
        DEFAULT_TRANSCRIBE_SETTINGS.sttLanguage;

    let parallelRequestsFallback = DEFAULT_TRANSCRIBE_SETTINGS.sttParallelRequests;
    const legacyParallel = readLegacyString(raw, "whisperParallelMode");
    if (legacyParallel && /^[1-4]$/.test(legacyParallel)) {
        parallelRequestsFallback = Number(legacyParallel);
    }

    return {
        enabled: data?.enabled ?? DEFAULT_TRANSCRIBE_SETTINGS.enabled,
        autoReopenCachedTranscript:
            data?.autoReopenCachedTranscript ?? DEFAULT_TRANSCRIBE_SETTINGS.autoReopenCachedTranscript,
        targetFolder: folder,
        ytDlpPath:
            String(data?.ytDlpPath ?? DEFAULT_TRANSCRIBE_SETTINGS.ytDlpPath).trim() ||
            DEFAULT_TRANSCRIBE_SETTINGS.ytDlpPath,
        ffmpegPath:
            String(data?.ffmpegPath ?? DEFAULT_TRANSCRIBE_SETTINGS.ffmpegPath).trim() ||
            DEFAULT_TRANSCRIBE_SETTINGS.ffmpegPath,
        sttServerKind,
        sttServerAutoManage: data?.sttServerAutoManage ?? DEFAULT_TRANSCRIBE_SETTINGS.sttServerAutoManage,
        sttServerPath:
            String(data?.sttServerPath ?? DEFAULT_TRANSCRIBE_SETTINGS.sttServerPath).trim() ||
            DEFAULT_TRANSCRIBE_SETTINGS.sttServerPath,
        sttModelPath: migratedModelPath,
        sttVadModelPath: String(data?.sttVadModelPath ?? "").trim(),
        sttServerUrl: migratedServerUrl,
        sttLanguage: migratedLanguage,
        sttParallelRequests: toInt(
            data?.sttParallelRequests,
            parallelRequestsFallback,
            0,
            4,
        ),
        sttUseMetadataPrompt: data?.sttUseMetadataPrompt ?? DEFAULT_TRANSCRIBE_SETTINGS.sttUseMetadataPrompt,
        sttAudioNormalize: data?.sttAudioNormalize ?? DEFAULT_TRANSCRIBE_SETTINGS.sttAudioNormalize,
        sttCustomGlossary: String(data?.sttCustomGlossary ?? "").trim(),
        llamaServerPath:
            String(data?.llamaServerPath ?? DEFAULT_TRANSCRIBE_SETTINGS.llamaServerPath).trim() ||
            DEFAULT_TRANSCRIBE_SETTINGS.llamaServerPath,
        llamaServerAutoManage: data?.llamaServerAutoManage ?? DEFAULT_TRANSCRIBE_SETTINGS.llamaServerAutoManage,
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
        llamaKvCacheQuant: data?.llamaKvCacheQuant ?? DEFAULT_TRANSCRIBE_SETTINGS.llamaKvCacheQuant,
        llamaContextSize: toInt(data?.llamaContextSize, DEFAULT_TRANSCRIBE_SETTINGS.llamaContextSize, 2048, 131072),
        llamaThreads: toInt(data?.llamaThreads, DEFAULT_TRANSCRIBE_SETTINGS.llamaThreads, 1, 128),
        highlightBatchSize: toInt(data?.highlightBatchSize, DEFAULT_TRANSCRIBE_SETTINGS.highlightBatchSize, 20, 200),
        highlightPrompt: String(data?.highlightPrompt ?? DEFAULT_HIGHLIGHT_PROMPT).trim() || DEFAULT_HIGHLIGHT_PROMPT,
        captureInterestingImages:
            data?.captureInterestingImages ?? DEFAULT_TRANSCRIBE_SETTINGS.captureInterestingImages,
        llamaMmprojPath: String(data?.llamaMmprojPath ?? "").trim(),
        maxInterestingImages: toInt(
            data?.maxInterestingImages,
            DEFAULT_TRANSCRIBE_SETTINGS.maxInterestingImages,
            1,
            20,
        ),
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
            .setDesc(
                "Server-only VRAM-safe order: yt-dlp → parallel STT server (+ CPU frame scan) → unload STT → llama-server (highlights + VLM triage) → unload LLM.",
            )
            .addToggle((toggle) =>
                toggle.setValue(cfg.enabled).onChange(async (value) => {
                    cfg.enabled = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Auto-reopen cached transcript with note")
            .setDesc(
                "When opening a synthesis note whose transcript cache still exists, automatically reopen the right-pane transcript viewer.",
            )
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
            desc: "Select ffmpeg.exe (used for 16 kHz mono WAV extraction, silence splitting, and frame capture).",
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

        containerEl.createEl("h4", { text: "Speech-to-text server" });

        new Setting(containerEl)
            .setName("STT server kind")
            .setDesc("Choose whisper-server (whisper.cpp) or an OpenAI-compatible /v1/audio/transcriptions server.")
            .addDropdown((dropdown) =>
                dropdown
                    .addOption("whisper-server", "whisper-server (whisper.cpp)")
                    .addOption("openai-compatible", "OpenAI-compatible (/v1/audio/transcriptions)")
                    .setValue(cfg.sttServerKind)
                    .onChange(async (value) => {
                        cfg.sttServerKind = value as SttServerKind;
                        await this.plugin.saveSettings();
                        rerender();
                    }),
            );

        new Setting(containerEl)
            .setName("Auto-start and unload STT server per job")
            .setDesc("Start the STT server before transcription and terminate it immediately afterward to free 100% VRAM before llama-server.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.sttServerAutoManage).onChange(async (value) => {
                    cfg.sttServerAutoManage = value;
                    await this.plugin.saveSettings();
                    rerender();
                }),
            );

        if (cfg.sttServerAutoManage) {
            this.addFileBrowseSetting(containerEl, {
                name: "STT server executable path",
                desc: "Path to whisper-server or OpenAI-compatible ASR server executable.",
                placeholder: "whisper-server",
                value: cfg.sttServerPath,
                dialogTitle: "Select STT server executable",
                filters: EXE_FILTERS,
                onChange: async (value) => {
                    cfg.sttServerPath = value || DEFAULT_TRANSCRIBE_SETTINGS.sttServerPath;
                    await this.plugin.saveSettings();
                },
                onTest: () => testSttServer(cfg),
            });

            this.addFileBrowseSetting(containerEl, {
                name: "STT GGML/GGUF model path",
                desc: "Path to ggml-large-v3-turbo-q8_0.bin, qwen3-asr-1.7b.gguf, or compatible model file.",
                placeholder: "C:\\models\\ggml-large-v3-turbo-q8_0.bin",
                value: cfg.sttModelPath,
                dialogTitle: "Select STT model file",
                filters: MODEL_FILTERS,
                onChange: async (value) => {
                    cfg.sttModelPath = value;
                    await this.plugin.saveSettings();
                },
            });

            if (cfg.sttServerKind === "whisper-server") {
                this.addFileBrowseSetting(containerEl, {
                    name: "Silero VAD model path (optional)",
                    desc: "Optional Silero VAD GGML model passed via --vad --vad-model to reduce hallucinations on silence.",
                    placeholder: "C:\\models\\ggml-silero-v5.1.2.bin",
                    value: cfg.sttVadModelPath,
                    dialogTitle: "Select Silero VAD GGML model",
                    filters: MODEL_FILTERS,
                    onChange: async (value) => {
                        cfg.sttVadModelPath = value;
                        await this.plugin.saveSettings();
                    },
                });
            }
        }

        const sttUrlSetting = new Setting(containerEl)
            .setName("STT server endpoint URL")
            .setDesc("Inference endpoint (e.g. http://127.0.0.1:8178/inference or /v1/audio/transcriptions).")
            .addText((text) => {
                text.inputEl.addClass("wop-path-input");
                return text
                    .setPlaceholder("http://127.0.0.1:8178/inference")
                    .setValue(cfg.sttServerUrl)
                    .onChange(async (value) => {
                        cfg.sttServerUrl = value.trim() || DEFAULT_TRANSCRIBE_SETTINGS.sttServerUrl;
                        await this.plugin.saveSettings();
                    });
            });

        if (!cfg.sttServerAutoManage) {
            sttUrlSetting.addButton((btn) =>
                btn.setButtonText("Test").onClick(() => {
                    this.runTestWithButton(btn.buttonEl, () => testSttServer(cfg));
                }),
            );
        }

        new Setting(containerEl)
            .setName("Parallel STT requests")
            .setDesc("Auto inspects free GPU VRAM (via nvidia-smi) with an 8 GB VRAM safe cap (1–4 chunks in parallel).")
            .addDropdown((dropdown) =>
                dropdown
                    .addOption("0", "Auto (VRAM-aware, 1–4)")
                    .addOption("1", "1 request (lowest VRAM)")
                    .addOption("2", "2 parallel requests")
                    .addOption("3", "3 parallel requests")
                    .addOption("4", "4 parallel requests (max speed)")
                    .setValue(String(cfg.sttParallelRequests))
                    .onChange(async (value) => {
                        cfg.sttParallelRequests = toInt(value, 0, 0, 4);
                        await this.plugin.saveSettings();
                    }),
            );

        new Setting(containerEl)
            .setName("Language code")
            .setDesc("Use 'auto' for automatic multilingual detection, or an ISO code (e.g. en, vi, ja).")
            .addText((text) =>
                text
                    .setPlaceholder("auto")
                    .setValue(cfg.sttLanguage)
                    .onChange(async (value) => {
                        cfg.sttLanguage = value.trim() || "auto";
                        await this.plugin.saveSettings();
                    }),
            );

        new Setting(containerEl)
            .setName("Normalize audio before STT")
            .setDesc("Apply ffmpeg highpass (80 Hz) and EBU R128 loudnorm during audio extraction for cleaner recognition.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.sttAudioNormalize).onChange(async (value) => {
                    cfg.sttAudioNormalize = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Use video metadata prompt")
            .setDesc("Pass video title, channel, and top tags as the STT initial prompt to improve proper-noun accuracy.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.sttUseMetadataPrompt).onChange(async (value) => {
                    cfg.sttUseMetadataPrompt = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl)
            .setName("Custom STT glossary")
            .setDesc("Optional comma-separated domain terms or proper nouns appended to the STT initial prompt.")
            .addText((text) => {
                text.inputEl.addClass("wop-path-input");
                return text
                    .setPlaceholder("Obsidian, Gemma, CUDA, LoRA")
                    .setValue(cfg.sttCustomGlossary)
                    .onChange(async (value) => {
                        cfg.sttCustomGlossary = value.trim();
                        await this.plugin.saveSettings();
                    });
            });

        containerEl.createEl("h4", { text: "Highlighting and vision engine (llama-server)" });

        new Setting(containerEl)
            .setName("Auto-start and unload llama-server per job")
            .setDesc("Start llama-server only after STT unloads, then terminate its process tree when highlighting and vision triage complete.")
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
                desc: "Path to llama-server.exe. Loaded at max GPU layers after STT finishes and killed immediately after.",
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

        if (cfg.llamaServerAutoManage) {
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

        new Setting(containerEl)
            .setName("Highlight batch size (sentences)")
            .setDesc("Number of sentences scored per llama-server batch (50–100 recommended).")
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
            .setDesc("Structured prompt sent to llama-server to return a JSON array of line IDs.")
            .addTextArea((area) => {
                area.inputEl.rows = 4;
                area.inputEl.addClass("wop-prompt-textarea");
                return area.setValue(cfg.highlightPrompt).onChange(async (value) => {
                    cfg.highlightPrompt = value.trim() || DEFAULT_HIGHLIGHT_PROMPT;
                    await this.plugin.saveSettings();
                });
            });

        containerEl.createEl("h4", { text: "Visual frame capture (Gemma 4 VLM)" });

        new Setting(containerEl)
            .setName("Capture interesting visual frames")
            .setDesc("Extract scene-change frames on CPU in parallel with STT and triage plots, diagrams, equations, code, and slides using Gemma 4 VLM.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.captureInterestingImages).onChange(async (value) => {
                    cfg.captureInterestingImages = value;
                    await this.plugin.saveSettings();
                    rerender();
                }),
            );

        if (cfg.captureInterestingImages) {
            this.addFileBrowseSetting(containerEl, {
                name: "Vision projector (mmproj) GGUF path",
                desc: "Multimodal projector GGUF passed via --mmproj to llama-server when visual frame capture is enabled.",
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
                .setName("Max interesting images")
                .setDesc("Maximum number of VLM-approved frames kept per video (1–20).")
                .addText((text) => {
                    text.setValue(String(cfg.maxInterestingImages)).onChange(async (value) => {
                        if (!value.trim()) {
                            return;
                        }
                        cfg.maxInterestingImages = toInt(value, 8, 1, 20);
                        await this.plugin.saveSettings();
                    });
                    text.inputEl.addEventListener("blur", () => {
                        text.setValue(String(cfg.maxInterestingImages));
                    });
                    return text;
                });
        }
    }
}
