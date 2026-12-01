import { Editor, EditorPosition } from "obsidian";
import {
    getVariableRulesVersion,
    type VariableParserSettings,
    type VariableRuleConfig,
} from "./settings";
import { isInsideCode, isInsideLink } from "../../utils/editorContext";

interface VariableParserPluginApi {
    registerEvent: (eventRef: unknown) => void;
    app: {
        workspace: {
            on: (eventName: string, callback: (editor: Editor) => void) => unknown;
        };
    };
    settings: {
        variableParser: VariableParserSettings;
    };
}

function isInsideFrontmatter(editor: Editor, line: number): boolean {
    if (editor.getLine(0).trim() !== "---") {
        return false;
    }
    if (line === 0) {
        return true;
    }
    for (let i = 1; i <= line; i++) {
        const text = editor.getLine(i).trim();
        if (text === "---" || text === "...") {
            return i === line;
        }
    }
    return true;
}

function isInsideHtmlComment(editor: Editor, cursor: EditorPosition): boolean {
    const textBefore = editor.getRange({ line: 0, ch: 0 }, cursor);
    const lastOpen = textBefore.lastIndexOf("<!--");
    if (lastOpen < 0) {
        return false;
    }
    const lastClose = textBefore.lastIndexOf("-->");
    return lastOpen > lastClose || textBefore.endsWith("-->");
}

export class VariableParserModule {
    private plugin: VariableParserPluginApi;
    private isApplying = false;
    private readonly previousText = new WeakMap<Editor, string>();
    private readonly lastPreReplacementText = new WeakMap<Editor, string>();
    private cachedRulesRef: VariableRuleConfig[] | null = null;
    private cachedRulesVersion = -1;
    private cachedActiveRules: VariableRuleConfig[] = [];

    constructor(plugin: VariableParserPluginApi) {
        this.plugin = plugin;
    }

    register(): void {
        this.plugin.registerEvent(
            this.plugin.app.workspace.on("editor-change", (editor: Editor) => {
                this.onEditorChange(editor);
            }),
        );
    }

    private getActiveRules(): VariableRuleConfig[] {
        const rules = this.plugin.settings.variableParser.rules;
        const version = getVariableRulesVersion();
        if (this.cachedRulesRef === rules && this.cachedRulesVersion === version) {
            return this.cachedActiveRules;
        }
        this.cachedRulesRef = rules;
        this.cachedRulesVersion = version;
        this.cachedActiveRules = rules
            .filter((rule) => rule.enabled && rule.pattern.length > 0 && rule.pattern !== rule.replacement)
            .sort((a, b) => b.pattern.length - a.pattern.length);
        return this.cachedActiveRules;
    }

    private onEditorChange(editor: Editor): void {
        if (!this.plugin.settings.variableParser.enabled) {
            return;
        }
        if (this.isApplying) {
            return;
        }

        const current = editor.getValue();
        const previous = this.previousText.get(editor);
        this.previousText.set(editor, current);
        if (previous === undefined) {
            return;
        }

        if (this.lastPreReplacementText.get(editor) === current) {
            this.lastPreReplacementText.delete(editor);
            return;
        }
        this.lastPreReplacementText.delete(editor);

        const cursor = editor.getCursor();
        const offset = editor.posToOffset(cursor);
        // Only a single newly inserted character at the cursor qualifies; undo, backspace/delete, and multi-char paste do not.
        if (
            offset < 1 ||
            current.length !== previous.length + 1 ||
            current.slice(0, offset - 1) + current.slice(offset) !== previous
        ) {
            return;
        }

        const activeRules = this.getActiveRules();
        if (activeRules.length === 0) {
            return;
        }

        if (isInsideFrontmatter(editor, cursor.line) || isInsideCode(editor, cursor)) {
            return;
        }

        const line = editor.getLine(cursor.line);
        const beforeCursor = line.substring(0, cursor.ch);
        if (isInsideLink(beforeCursor) || isInsideHtmlComment(editor, cursor)) {
            return;
        }

        for (const rule of activeRules) {
            if (!beforeCursor.endsWith(rule.pattern)) {
                continue;
            }

            const start = { line: cursor.line, ch: cursor.ch - rule.pattern.length };
            const end = { line: cursor.line, ch: cursor.ch };
            this.isApplying = true;
            try {
                this.lastPreReplacementText.set(editor, current);
                const startOffset = editor.posToOffset(start);
                editor.replaceRange(rule.replacement, start, end);
                editor.setCursor(editor.offsetToPos(startOffset + rule.replacement.length));
            } finally {
                this.previousText.set(editor, editor.getValue());
                this.isApplying = false;
            }
            return;
        }
    }
}
