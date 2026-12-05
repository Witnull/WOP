import {
    App,
    Editor,
    EditorPosition,
    FuzzySuggestModal,
    Menu,
    Notice,
} from "obsidian";
import { formatTokenLabel, type TextFormatSettings } from "./settings";

interface TextFormatPluginApi {
    app: App;
    settings: {
        textFormat: TextFormatSettings;
    };
    addCommand: (command: {
        id: string;
        name: string;
        editorCallback?: (editor: Editor) => void;
    }) => unknown;
    registerEvent: (eventRef: unknown) => void;
}

type BlockAlign = "left" | "center" | "right";

interface FormatTarget {
    text: string;
    from: EditorPosition;
    to: EditorPosition;
}

const WIKILINK_EMBED_RE = /!\[\[([^\]]+)\]\]/g;
const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\(([^)]+)\)/g;
const ALIGN_WRAP_RE = /^<div\s+style="text-align:\s*(left|center|right);?"\s*>\s*\r?\n\r?\n([\s\S]*?)\r?\n\r?\n<\/div>$/i;

class TokenChoiceModal extends FuzzySuggestModal<string> {
    private readonly items: string[];
    private readonly onChoose: (token: string) => void;

    constructor(app: App, placeholder: string, items: string[], onChoose: (token: string) => void) {
        super(app);
        this.items = items;
        this.onChoose = onChoose;
        this.setPlaceholder(placeholder);
    }

    getItems(): string[] {
        return this.items;
    }

    getItemText(item: string): string {
        return formatTokenLabel(item);
    }

    onChooseItem(item: string): void {
        this.onChoose(item);
    }
}

export function replaceSpecialWhitespace(text: string, replacement: string): string {
    const trimmed = text.replace(/^[\r\n\t\v\f]+|[\r\n\t\v\f]+$/g, "");
    return trimmed.replace(/[\r\n\t\v\f]+/g, replacement);
}

export function normalizeTextContent(text: string): string {
    const normalized = text
        .normalize("NFC")
        .replace(/\r\n?|\u2028|\u2029/g, "\n")
        .replace(/[\u200B-\u200D\uFEFF]/g, "")
        .replace(/\u00A0/g, " ")
        .replace(/\t+/g, " ");

    const lines = normalized.split("\n").map((line) => line.replace(/ {2,}/g, " ").trimEnd());
    return lines
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

export function replaceSpaces(text: string, replacement: string): string {
    return text
        .split(/\r?\n/)
        .map((line) => line.replace(/ +/g, replacement))
        .join("\n");
}

export function wrapAlignHtml(text: string, align: BlockAlign): string {
    const trimmed = text.trim();
    const existing = trimmed.match(ALIGN_WRAP_RE);
    const inner = existing && existing[2] !== undefined ? existing[2].trim() : trimmed;
    return `<div style="text-align: ${align};">\n\n${inner}\n\n</div>`;
}

export class TextFormatModule {
    private readonly plugin: TextFormatPluginApi;

    constructor(plugin: TextFormatPluginApi) {
        this.plugin = plugin;
    }

    register(): void {
        this.plugin.registerEvent(
            this.plugin.app.workspace.on("editor-menu", (menu: Menu, editor: Editor) => {
                if (!this.plugin.settings.textFormat.enabled) {
                    return;
                }
                const target = this.resolveTarget(editor);
                if (!target) {
                    return;
                }

                menu.addSeparator();

                menu.addItem((item) => {
                    item
                        .setTitle("Format: Normalize text")
                        .setIcon("sparkles")
                        .onClick(() => {
                            this.applyTransform(editor, target, normalizeTextContent);
                        });
                });

                menu.addItem((item) => {
                    item
                        .setTitle("Format: Replace \\n / \\t → Space")
                        .setIcon("wrap-text")
                        .onClick(() => {
                            this.applyTransform(editor, target, (text) => replaceSpecialWhitespace(text, " "));
                        });
                });

                menu.addItem((item) => {
                    item
                        .setTitle("Format: Replace \\n / \\t with…")
                        .setIcon("replace")
                        .onClick(() => {
                            const cfg = this.plugin.settings.textFormat;
                            const choices = [" ", ...cfg.specialDelimiters.filter((t) => t !== " ")];
                            new TokenChoiceModal(
                                this.plugin.app,
                                "Choose separator to replace \\n and \\t...",
                                choices,
                                (token) => {
                                    this.applyTransform(editor, target, (text) =>
                                        replaceSpecialWhitespace(text, token),
                                    );
                                },
                            ).open();
                        });
                });

                menu.addItem((item) => {
                    item
                        .setTitle("Format: Replace spaces with…")
                        .setIcon("space")
                        .onClick(() => {
                            const choices = this.plugin.settings.textFormat.spaceReplacements;
                            if (choices.length === 0) {
                                new Notice("Add at least one space replacement choice in WOP → Text format.");
                                return;
                            }
                            new TokenChoiceModal(
                                this.plugin.app,
                                "Choose character to replace spaces...",
                                choices,
                                (token) => {
                                    this.applyTransform(editor, target, (text) => replaceSpaces(text, token));
                                },
                            ).open();
                        });
                });

                menu.addItem((item) => {
                    item
                        .setTitle("Format: Align left")
                        .setIcon("align-left")
                        .onClick(() => {
                            this.applyTransform(editor, target, (text) => wrapAlignHtml(text, "left"));
                        });
                });

                menu.addItem((item) => {
                    item
                        .setTitle("Format: Align center")
                        .setIcon("align-center")
                        .onClick(() => {
                            this.applyTransform(editor, target, (text) => wrapAlignHtml(text, "center"));
                        });
                });

                menu.addItem((item) => {
                    item
                        .setTitle("Format: Align right")
                        .setIcon("align-right")
                        .onClick(() => {
                            this.applyTransform(editor, target, (text) => wrapAlignHtml(text, "right"));
                        });
                });
            }),
        );

        this.plugin.addCommand({
            id: "wop-text-format-normalize",
            name: "Text format: Normalize selected text",
            editorCallback: (editor) => {
                if (!this.plugin.settings.textFormat.enabled) {
                    new Notice("Text format is disabled in WOP settings.");
                    return;
                }
                const target = this.resolveTarget(editor);
                if (!target) {
                    new Notice("Select text or an image embed first.");
                    return;
                }
                this.applyTransform(editor, target, normalizeTextContent);
            },
        });
    }

    private resolveTarget(editor: Editor): FormatTarget | null {
        const selected = editor.getSelection();
        if (selected.length > 0) {
            return {
                text: selected,
                from: editor.getCursor("from"),
                to: editor.getCursor("to"),
            };
        }

        // Allow aligning an image embed when the cursor is inside it without an explicit selection.
        const cursor = editor.getCursor();
        const lineText = editor.getLine(cursor.line);
        for (const pattern of [WIKILINK_EMBED_RE, MARKDOWN_IMAGE_RE]) {
            pattern.lastIndex = 0;
            let match: RegExpExecArray | null;
            while ((match = pattern.exec(lineText)) !== null) {
                const startCh = match.index;
                const endCh = startCh + match[0].length;
                if (cursor.ch >= startCh && cursor.ch <= endCh) {
                    return {
                        text: match[0],
                        from: { line: cursor.line, ch: startCh },
                        to: { line: cursor.line, ch: endCh },
                    };
                }
            }
        }

        return null;
    }

    private applyTransform(
        editor: Editor,
        target: FormatTarget,
        transform: (text: string) => string,
    ): void {
        if (editor.getRange(target.from, target.to) !== target.text) {
            new Notice("The selected text changed; formatting was cancelled.");
            return;
        }
        const nextText = transform(target.text);
        editor.replaceRange(nextText, target.from, target.to);
    }
}
