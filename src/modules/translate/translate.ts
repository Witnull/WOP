import type { ChildProcess } from "child_process";
import {
    App,
    Editor,
    EditorPosition,
    MarkdownView,
    Menu,
    Notice,
    TFile,
    arrayBufferToBase64,
    normalizePath,
} from "obsidian";
import {
    callLlamaChat,
    killProcessTree,
    withLlamaServer,
    type ChatContentPart,
} from "../llm/llmService";
import { isLlmConfigured, isVlmConfigured, type LlmSettings } from "../llm/settings";
import type { TranslateLanguage, TranslateSettings } from "./settings";

interface TranslatePluginApi {
    app: App;
    settings: {
        translate: TranslateSettings;
        llm: LlmSettings;
    };
    addCommand: (command: {
        id: string;
        name: string;
        editorCallback?: (editor: Editor, view: MarkdownView) => void;
    }) => unknown;
    registerEvent: (eventRef: unknown) => void;
}

interface TranslateTarget {
    originalText: string;
    from: EditorPosition;
    to: EditorPosition;
    imageFiles: TFile[];
}

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp"]);
const WIKILINK_EMBED_RE = /!\[\[([^\]]+)\]\]/g;
const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\(([^)]+)\)/g;

const MIME_BY_EXT: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    bmp: "image/bmp",
};

function getLanguageLabel(lang: TranslateLanguage): string {
    return lang === "vi" ? "Vietnamese (VI)" : "English (EN)";
}

function buildTextSystemPrompt(targetLang: TranslateLanguage): string {
    const targetName = targetLang === "vi" ? "Vietnamese" : "English";
    const guidance = targetLang === "vi"
        ? "Produce natural, fluent, idiomatic Vietnamese that accurately conveys the original meaning, intent, nuance, and register—never translate word-for-word. Keep established technical terms, product names, code/inline identifiers, and markdown formatting intact when appropriate."
        : "Produce natural, fluent, idiomatic English that accurately conveys the original meaning, intent, nuance, and register—never translate word-for-word. Preserve technical accuracy, inline code, and markdown formatting.";

    return [
        `You are an expert bilingual translator specializing in English and Vietnamese.`,
        `Translate the user's content into ${targetName}.`,
        guidance,
        `Return ONLY the translated text. Do not include explanations, notes, surrounding quotes, or prefixes like "Translation:".`,
    ].join(" ");
}

function buildImageSystemPrompt(targetLang: TranslateLanguage): string {
    const targetName = targetLang === "vi" ? "Vietnamese" : "English";
    return [
        `You are an expert bilingual translator and visual reader specializing in English and Vietnamese.`,
        `Read all meaningful text, labels, captions, or diagram content in the provided image(s) and translate them into ${targetName}.`,
        `Preserve the full semantic meaning, context, and structure rather than translating word-for-word. Use natural, idiomatic ${targetName}.`,
        `If there is any accompanying text, translate that semantically as well.`,
        `Return ONLY the translated content. Do not add preamble or commentary.`,
    ].join(" ");
}

function cleanModelTranslation(raw: string): string {
    let text = raw.trim();
    // Strip accidental outer markdown code fences if the model wrapped plain prose.
    const fenced = text.match(/^```(?:\w+)?\r?\n([\s\S]*?)\r?\n```$/);
    if (fenced && fenced[1] !== undefined) {
        text = fenced[1].trim();
    }
    return text;
}

export function formatTranslationDropdown(originalText: string, translatedText: string): string {
    const normalizedOriginal = originalText
        .trim()
        .replace(/\r?\n+/g, "<br>");
    const body = translatedText.trim();

    return [
        "<details>",
        `<summary>${normalizedOriginal}</summary>`,
        "",
        body,
        "",
        "</details>",
    ].join("\n");
}

export class TranslateModule {
    private readonly plugin: TranslatePluginApi;
    private readonly activeProcesses = new Set<ChildProcess>();
    private destroyed = false;
    private inFlight = false;

    constructor(plugin: TranslatePluginApi) {
        this.plugin = plugin;
    }

    isActive(): boolean {
        return this.plugin.settings.translate.enabled && isLlmConfigured(this.plugin.settings.llm);
    }

    register(): void {
        this.plugin.registerEvent(
            this.plugin.app.workspace.on("editor-menu", (menu: Menu, editor: Editor, view) => {
                if (!this.isActive()) {
                    return;
                }
                const sourceFile = view instanceof MarkdownView ? view.file : null;
                const target = this.resolveTarget(editor, sourceFile);
                if (!target) {
                    return;
                }

                menu.addItem((item) => {
                    item
                        .setTitle("Translate → English (EN)")
                        .setIcon("languages")
                        .onClick(() => {
                            void this.runTranslation(editor, target, sourceFile, "en");
                        });
                });

                menu.addItem((item) => {
                    item
                        .setTitle("Translate → Vietnamese (VI)")
                        .setIcon("languages")
                        .onClick(() => {
                            void this.runTranslation(editor, target, sourceFile, "vi");
                        });
                });
            }),
        );

        this.plugin.addCommand({
            id: "wop-translate-to-en",
            name: "Translate selection/image to English (EN)",
            editorCallback: (editor, view) => {
                void this.handleCommand(editor, view.file ?? null, "en");
            },
        });

        this.plugin.addCommand({
            id: "wop-translate-to-vi",
            name: "Translate selection/image to Vietnamese (VI)",
            editorCallback: (editor, view) => {
                void this.handleCommand(editor, view.file ?? null, "vi");
            },
        });
    }

    destroy(): void {
        this.destroyed = true;
        const procs = Array.from(this.activeProcesses);
        this.activeProcesses.clear();
        for (const proc of procs) {
            void killProcessTree(proc, true);
        }
    }

    private async handleCommand(
        editor: Editor,
        sourceFile: TFile | null,
        targetLang: TranslateLanguage,
    ): Promise<void> {
        if (!this.plugin.settings.translate.enabled) {
            new Notice("Translation is disabled in WOP → Translate settings.");
            return;
        }
        if (!isLlmConfigured(this.plugin.settings.llm)) {
            new Notice("Configure the shared LLM engine in WOP → LLM settings first.");
            return;
        }
        const target = this.resolveTarget(editor, sourceFile);
        if (!target) {
            new Notice("Select text or place the cursor on an image embed to translate.");
            return;
        }
        await this.runTranslation(editor, target, sourceFile, targetLang);
    }

    private resolveTarget(editor: Editor, sourceFile: TFile | null): TranslateTarget | null {
        const selected = editor.getSelection();
        if (selected.trim().length > 0) {
            const from = editor.getCursor("from");
            const to = editor.getCursor("to");
            const imageFiles = this.extractImageFiles(selected, sourceFile);
            return {
                originalText: selected,
                from,
                to,
                imageFiles,
            };
        }

        // If nothing is selected, check whether the cursor is inside an image embed on the current line.
        const cursor = editor.getCursor();
        const lineText = editor.getLine(cursor.line);
        const embedPatterns = [WIKILINK_EMBED_RE, MARKDOWN_IMAGE_RE];
        for (const pattern of embedPatterns) {
            pattern.lastIndex = 0;
            let match: RegExpExecArray | null;
            while ((match = pattern.exec(lineText)) !== null) {
                const startCh = match.index;
                const endCh = startCh + match[0].length;
                if (cursor.ch >= startCh && cursor.ch <= endCh) {
                    const span = match[0];
                    const imageFiles = this.extractImageFiles(span, sourceFile);
                    if (imageFiles.length > 0) {
                        return {
                            originalText: span,
                            from: { line: cursor.line, ch: startCh },
                            to: { line: cursor.line, ch: endCh },
                            imageFiles,
                        };
                    }
                }
            }
        }

        return null;
    }

    private extractImageFiles(text: string, sourceFile: TFile | null): TFile[] {
        const found: TFile[] = [];
        const seen = new Set<string>();
        const sourcePath = sourceFile?.path ?? "";

        const tryAdd = (rawLink: string): void => {
            const cleaned = rawLink.split("|")[0]?.split("#")[0]?.trim() ?? "";
            if (!cleaned) {
                return;
            }
            let decoded = cleaned;
            try {
                decoded = decodeURIComponent(cleaned);
            } catch {
                // Keep raw link if URI decoding fails.
            }
            const resolved =
                this.plugin.app.metadataCache.getFirstLinkpathDest(decoded, sourcePath)
                ?? this.plugin.app.vault.getAbstractFileByPath(normalizePath(decoded));
            if (resolved instanceof TFile && IMAGE_EXTENSIONS.has(resolved.extension.toLowerCase())) {
                if (!seen.has(resolved.path)) {
                    seen.add(resolved.path);
                    found.push(resolved);
                }
            }
        };

        WIKILINK_EMBED_RE.lastIndex = 0;
        let wikiMatch: RegExpExecArray | null;
        while ((wikiMatch = WIKILINK_EMBED_RE.exec(text)) !== null) {
            if (wikiMatch[1]) {
                tryAdd(wikiMatch[1]);
            }
        }

        MARKDOWN_IMAGE_RE.lastIndex = 0;
        let mdMatch: RegExpExecArray | null;
        while ((mdMatch = MARKDOWN_IMAGE_RE.exec(text)) !== null) {
            if (mdMatch[1]) {
                tryAdd(mdMatch[1]);
            }
        }

        return found;
    }

    private async runTranslation(
        editor: Editor,
        target: TranslateTarget,
        _sourceFile: TFile | null,
        targetLang: TranslateLanguage,
    ): Promise<void> {
        if (this.inFlight) {
            new Notice("Another translation is already running. Please wait.");
            return;
        }
        const llmCfg = this.plugin.settings.llm;
        const translateCfg = this.plugin.settings.translate;

        if (!isLlmConfigured(llmCfg)) {
            new Notice("Configure the shared LLM engine in WOP → LLM settings first.");
            return;
        }

        const hasImages = target.imageFiles.length > 0;
        if (hasImages && !isVlmConfigured(llmCfg)) {
            new Notice("Image translation requires a vision projector (mmproj) in WOP → LLM settings.");
            return;
        }

        this.inFlight = true;
        const progressNotice = new Notice(
            `Translating ${hasImages ? "image" : "text"} to ${getLanguageLabel(targetLang)}...`,
            0,
        );

        try {
            const rawTranslation = await withLlamaServer(
                llmCfg,
                {
                    includeVision: hasImages,
                    isCancelled: () => this.destroyed,
                    onSpawn: (proc) => this.activeProcesses.add(proc),
                    onExit: (proc) => this.activeProcesses.delete(proc),
                },
                async (baseUrl) => {
                    if (hasImages) {
                        const parts: ChatContentPart[] = [];
                        for (const imgFile of target.imageFiles) {
                            const bytes = await this.plugin.app.vault.readBinary(imgFile);
                            const ext = imgFile.extension.toLowerCase();
                            const mime = MIME_BY_EXT[ext] ?? "image/png";
                            parts.push({
                                type: "image_url",
                                image_url: {
                                    url: `data:${mime};base64,${arrayBufferToBase64(bytes)}`,
                                },
                            });
                        }
                        const extraText = target.originalText
                            .replace(WIKILINK_EMBED_RE, "")
                            .replace(MARKDOWN_IMAGE_RE, "")
                            .trim();
                        parts.push({
                            type: "text",
                            text: extraText
                                ? `Additional text alongside the image(s):\n${extraText}`
                                : `Translate the content of the image(s) into ${targetLang === "vi" ? "Vietnamese" : "English"}.`,
                        });
                        return callLlamaChat(
                            baseUrl,
                            [
                                { role: "system", content: buildImageSystemPrompt(targetLang) },
                                { role: "user", content: parts },
                            ],
                            { temperature: translateCfg.temperature },
                        );
                    }

                    return callLlamaChat(
                        baseUrl,
                        [
                            { role: "system", content: buildTextSystemPrompt(targetLang) },
                            { role: "user", content: target.originalText },
                        ],
                        { temperature: translateCfg.temperature },
                    );
                },
            );

            if (this.destroyed) {
                return;
            }

            const translated = cleanModelTranslation(rawTranslation);
            if (!translated) {
                new Notice("Translation returned empty output.");
                return;
            }

            // Ensure the target range wasn't modified while waiting for the LLM.
            const currentRangeText = editor.getRange(target.from, target.to);
            if (currentRangeText !== target.originalText) {
                new Notice("The selected text changed before translation finished; no replacement was made.");
                return;
            }

            const replacement = formatTranslationDropdown(target.originalText, translated);
            editor.replaceRange(replacement, target.from, target.to);
        } catch (err) {
            if (!this.destroyed) {
                const msg = err instanceof Error ? err.message : String(err);
                new Notice(`Translation failed: ${msg}`, 8000);
            }
        } finally {
            progressNotice.hide();
            this.inFlight = false;
        }
    }
}
