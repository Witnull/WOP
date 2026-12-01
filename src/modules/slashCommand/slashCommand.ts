import {
    App,
    Editor,
    EditorPosition,
    EditorSuggest,
    EditorSuggestTriggerInfo,
    moment,
} from "obsidian";
import { isInsideCode } from "../../utils/editorContext";
import type { SlashModuleSettings } from "./settings";

interface SlashSuggestPluginApi {
    app: App;
    settings: {
        slash: SlashModuleSettings;
    };
    registerEditorSuggest(suggest: EditorSuggest<SlashCommandItem>): void;
}

export interface SlashCommandItem {
    id: string;
    title: string;
    description?: string;
    value: string;
}

export class SlashCommandSuggest extends EditorSuggest<SlashCommandItem> {
    private readonly plugin: SlashSuggestPluginApi;
    private activeGroupId: string | null = null;

    constructor(plugin: SlashSuggestPluginApi) {
        super(plugin.app);
        this.plugin = plugin;
    }

    register(): void {
        this.plugin.registerEditorSuggest(this);
    }

    onTrigger(cursor: EditorPosition, editor: Editor): EditorSuggestTriggerInfo | null {
        if (!this.plugin.settings.slash.enabled || isInsideCode(editor, cursor)) {
            this.activeGroupId = null;
            return null;
        }

        const line = editor.getLine(cursor.line);
        const typed = line.substring(0, cursor.ch);
        const tokenStart = typed.search(/[^\s]+$/);
        if (tokenStart < 0) {
            this.activeGroupId = null;
            return null;
        }

        const token = typed.substring(tokenStart);
        const groups = this.plugin.settings.slash.triggerGroups.filter(
            (group) => group.enabled && group.trigger.trim().length > 0,
        );
        const group = groups.find((entry) => token.startsWith(entry.trigger));
        if (!group) {
            this.activeGroupId = null;
            return null;
        }

        this.activeGroupId = group.id;
        return {
            start: { line: cursor.line, ch: tokenStart },
            end: cursor,
            query: token.substring(group.trigger.length),
        };
    }

    getSuggestions(context: EditorSuggestTriggerInfo): SlashCommandItem[] {
        if (!this.activeGroupId) {
            return [];
        }

        const query = context.query.trim().toLowerCase();
        const group = this.plugin.settings.slash.triggerGroups.find((entry) => entry.id === this.activeGroupId);
        if (!group) {
            return [];
        }

        const commands: SlashCommandItem[] = group.commands
            .filter((cmd) => cmd.enabled && cmd.command.trim().length > 0)
            .map((cmd) => ({
                id: cmd.id,
                title: cmd.command,
                description: cmd.alias || undefined,
                value: cmd.value,
            }));

        if (!query) {
            return commands;
        }

        return commands.filter(
            (cmd) =>
                cmd.title.toLowerCase().includes(query) ||
                (cmd.description?.toLowerCase() ?? "").includes(query),
        );
    }

    renderSuggestion(item: SlashCommandItem, el: HTMLElement): void {
        el.addClass("wop-suggest-item");
        el.createEl("div", {
            text: item.title,
            cls: "suggestion-title wop-suggest-title",
        });
        if (item.description) {
            el.createEl("div", {
                text: item.description,
                cls: "suggestion-description wop-suggest-alias",
            });
        }
    }

    selectSuggestion(item: SlashCommandItem): void {
        const context = this.context;
        if (!context?.editor) {
            return;
        }

        const editor = context.editor;
        const localDate = moment().format("YYYY-MM-DD");
        const output = item.value.includes("{{date}}")
            ? item.value.split("{{date}}").join(localDate)
            : item.value;

        editor.replaceRange(output, context.start, context.end);
        this.activeGroupId = null;
    }
}
