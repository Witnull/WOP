import { App, Editor, EditorPosition, EditorSuggest, EditorSuggestTriggerInfo, Notice, TFile } from "obsidian";
import { isInsideCode, isInsideLink } from "../../utils/editorContext";
import { vaultFolder } from "../../utils/vaultPaths";
import type { TemplateCommandSettings } from "./settings";

const MAX_TEMPLATE_SUGGESTIONS = 50;

interface TemplatePluginApi {
    app: App;
    settings: {
        templateCommand: TemplateCommandSettings;
    };
    registerEditorSuggest(
        suggest: EditorSuggest<TemplateSuggestionItem>,
    ): void;

}

interface TemplateSuggestionItem {
    id: string;
    title: string;
    description: string;
    file: TFile;
}

function getDisplayName(file: TFile): string {
    const fileName = file.name;
    const ext = file.extension;
    if (!ext) {
        return fileName;
    }
    return fileName.slice(0, Math.max(0, fileName.length - ext.length - 1));
}

export class TemplateCommandSuggest extends EditorSuggest<TemplateSuggestionItem> {
    private plugin: TemplatePluginApi;
    private insertRequestId = 0;
    private isInserting = false;

    constructor(plugin: TemplatePluginApi) {
        super(plugin.app);
        this.plugin = plugin;
    }
    register(): void {
        this.plugin.registerEditorSuggest(this);
    }

    onTrigger(cursor: EditorPosition, editor: Editor, _view: unknown): EditorSuggestTriggerInfo | null {
        if (!this.plugin.settings.templateCommand.enabled || isInsideCode(editor, cursor)) {
            return null;
        }

        const trigger = this.plugin.settings.templateCommand.trigger;
        if (!trigger) return null;
        const line = editor.getLine(cursor.line);
        const typed = line.substring(0, cursor.ch);
        if (isInsideLink(typed)) {
            return null;
        }
        const tokenStart = typed.search(/[^\s]+$/);
        if (tokenStart < 0) {
            return null;
        }

        const token = typed.substring(tokenStart);
        if (!token.startsWith(trigger)) {
            return null;
        }
        if (trigger === "!" && token.startsWith("![")) {
            return null;
        }

        return {
            start: { line: cursor.line, ch: tokenStart },
            end: cursor,
            query: token.substring(trigger.length),
        };
    }

    getSuggestions(context: EditorSuggestTriggerInfo): TemplateSuggestionItem[] {
        const query = context.query.trim().toLowerCase();
        let folderPrefix: string;
        try { folderPrefix = vaultFolder(this.plugin.settings.templateCommand.templateFolder); }
        catch { return []; }
        const files = this.plugin.app.vault
            .getMarkdownFiles()
            .filter((file) => !folderPrefix || file.path.startsWith(`${folderPrefix}/`));

        const items = files
            .map((file) => ({
                id: file.path,
                title: getDisplayName(file),
                description: file.path,
                file,
            }))
            .sort((a, b) => a.title.localeCompare(b.title));

        const filtered = query
            ? items.filter((item) => item.title.toLowerCase().includes(query))
            : items;

        return filtered.slice(0, MAX_TEMPLATE_SUGGESTIONS);
    }

    renderSuggestion(item: TemplateSuggestionItem, el: HTMLElement): void {
        el.createEl("div", { text: item.title, cls: "suggestion-title" });
        el.createEl("div", {
            text: item.description,
            cls: "suggestion-description wop-suggest-alias",
        });
    }

    selectSuggestion(item: TemplateSuggestionItem): void {
        const context = this.context;
        if (!context?.editor || this.isInserting) {
            return;
        }

        const editor = context.editor;
        const from = { line: context.start.line, ch: context.start.ch };
        const to = { line: context.end.line, ch: context.end.ch };
        const requestId = ++this.insertRequestId;
        this.close();

        void this.insertTemplate(editor, from, to, item.file, requestId).catch(() => {
            if (this.insertRequestId === requestId) {
                new Notice("Could not read the template. The editor was left unchanged.");
            }
        });
    }

    private async insertTemplate(
        editor: Editor,
        from: EditorPosition,
        to: EditorPosition,
        file: TFile,
        requestId: number,
    ): Promise<void> {
        this.isInserting = true;
        try {
            const snapshot = editor.getValue();
            const content = await this.plugin.app.vault.cachedRead(file);
            if (this.insertRequestId !== requestId) {
                return;
            }
            if (editor.getValue() !== snapshot) {
                new Notice("The editor changed while loading the template. Select it again to insert.");
                return;
            }
            editor.replaceRange(content, from, to);
        } finally {
            if (this.insertRequestId === requestId) {
                this.isInserting = false;
            }
        }
    }
}
