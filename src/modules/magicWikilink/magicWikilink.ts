import {
    App,
    SearchResult,
    prepareFuzzySearch,
    renderMatches,
    Editor,
    EditorPosition,
    EditorSuggest,
    EditorSuggestTriggerInfo,
    Menu,
    MarkdownView,
    Notice,
    TFile,
    TFolder,
    normalizePath,
} from "obsidian";
import type { MagicWikilinkSettings } from "./settings";
import { isInsideCode, isInsideLink } from "../../utils/editorContext";
import { ensureVaultFolder, safeNoteTitle } from "../../utils/vaultPaths";

interface MagicWikilinkPluginApi {
    app: App;
    registerEditorSuggest: (suggest: EditorSuggest<WikilinkSuggestionItem>) => void;
    registerEvent: (eventRef: unknown) => void;
    settings: {
        magicWikilink: MagicWikilinkSettings;
    };
}

interface WikilinkSuggestionItem {
    kind: "none" | "note";
    match?: SearchResult;
    title: string;
    path: string;
}

const NONE_SUGGESTION_ITEM: WikilinkSuggestionItem = {
    kind: "none",
    title: "None",
    path: "Keep as plain text",
};

const LEADING_PUNCTUATION_RE = /^[("'“‘«„*_~={]+/;
const URL_TOKEN_RE = /^(?:https?:\/\/|www\.|mailto:)/i;
const SPECIAL_CHAR_RE = /[`[\]<>]/;

function sanitizeNoteTitle(input: string): string {
    return safeNoteTitle(input, "");
}

class MagicWikilinkSuggest extends EditorSuggest<WikilinkSuggestionItem> {
    private plugin: MagicWikilinkPluginApi;

    constructor(plugin: MagicWikilinkPluginApi) {
        super(plugin.app);
        this.plugin = plugin;
    }

    onTrigger(cursor: EditorPosition, editor: Editor, _view: unknown): EditorSuggestTriggerInfo | null {
        const settings = this.plugin.settings.magicWikilink;
        if (!settings.enabled) {
            return null;
        }
        if (isInsideCode(editor, cursor)) {
            return null;
        }

        const line = editor.getLine(cursor.line);
        const typed = line.substring(0, cursor.ch);
        if (isInsideLink(typed)) return null;
        let tokenStart = typed.search(/[^\s]+$/);
        if (tokenStart < 0) {
            return null;
        }

        const rawToken = typed.substring(tokenStart);
        if (
            rawToken.startsWith("[[") ||
            rawToken.includes("]") ||
            rawToken.startsWith("#") ||
            rawToken.startsWith("/") ||
            URL_TOKEN_RE.test(rawToken)
        ) {
            return null;
        }

        const leadingMatch = rawToken.match(LEADING_PUNCTUATION_RE);
        if (leadingMatch) {
            tokenStart += leadingMatch[0].length;
        }

        const token = typed.substring(tokenStart);
        if (
            !token ||
            token.startsWith("[[") ||
            token.includes("]") ||
            token.startsWith("#") ||
            token.startsWith("/") ||
            URL_TOKEN_RE.test(token)
        ) {
            return null;
        }
        if (token.length < settings.minCharsForSuggest) {
            return null;
        }

        return {
            start: { line: cursor.line, ch: tokenStart },
            end: cursor,
            query: token,
        };
    }

    getSuggestions(context: EditorSuggestTriggerInfo): WikilinkSuggestionItem[] {
        const settings = this.plugin.settings.magicWikilink;
        const query = context.query.trim();
        if (!query) {
            return [];
        }

        // Reuse Obsidian's built-in fuzzy search engine.
        const fuzzy = prepareFuzzySearch(query);
        const matches: WikilinkSuggestionItem[] = [];

        for (const file of this.plugin.app.vault.getMarkdownFiles()) {
            const match = fuzzy(file.basename);
            if (match) {
                matches.push({ kind: "note", title: file.basename, path: file.path, match });
            }
        }

        if (matches.length === 0) {
            return [];
        }

        matches.sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0) || a.title.localeCompare(b.title));
        return [NONE_SUGGESTION_ITEM, ...matches.slice(0, settings.maxSuggestions)];
    }

    renderSuggestion(item: WikilinkSuggestionItem, el: HTMLElement): void {
        const titleEl = el.createEl("div", { cls: "suggestion-title" });
        if (item.kind === "note" && item.match) {
            renderMatches(titleEl, item.title, item.match.matches);
        } else {
            titleEl.setText(item.title);
        }
        el.createEl("div", {
            text: item.path,
            cls: "suggestion-description wop-suggest-alias",
        });
    }

    selectSuggestion(item: WikilinkSuggestionItem, evt: MouseEvent | KeyboardEvent): void {
        const context = this.context;
        if (!context?.editor) {
            return;
        }

        if (item.kind === "none") {
            this.close();
            if ("key" in evt && evt.key === "Enter") {
                context.editor.replaceRange("\n", context.end, context.end);
                context.editor.setCursor({ line: context.end.line + 1, ch: 0 });
            }
            return;
        }

        const editor = context.editor;
        const file = this.plugin.app.vault.getAbstractFileByPath(item.path);
        if (!(file instanceof TFile)) return;
        const source = context.file?.path ?? "";
        const target = this.plugin.app.metadataCache.fileToLinktext(file, source, true);
        editor.replaceRange(`[[${target}]]`, context.start, context.end);
    }
}

export class MagicWikilinkModule {
    private plugin: MagicWikilinkPluginApi;
    private applyingAutoReplace = false;
    private readonly previousText = new WeakMap<Editor, string>();

    constructor(plugin: MagicWikilinkPluginApi) {
        this.plugin = plugin;
    }

    register(): void {
        this.plugin.registerEditorSuggest(new MagicWikilinkSuggest(this.plugin));

        this.plugin.registerEvent(
            this.plugin.app.workspace.on("editor-menu", (menu: Menu, editor: Editor, view) => {
                this.onEditorMenu(menu, editor, view instanceof MarkdownView ? view.file : null);
            }),
        );
        this.plugin.registerEvent(this.plugin.app.workspace.on("editor-change", (editor, info) => {
            this.onEditorChange(editor, info.file);
        }));
    }

    private onEditorChange(editor: Editor, source: TFile | null): void {
        const cfg = this.plugin.settings.magicWikilink;
        if (!cfg.enabled || !cfg.autoConvertOnBoundary) return;
        if (this.applyingAutoReplace) return;
        const current = editor.getValue();
        const previous = this.previousText.get(editor);
        this.previousText.set(editor, current);
        if (previous === undefined) return;
        const cursor = editor.getCursor();
        const offset = editor.posToOffset(cursor);
        const boundary = current[offset - 1] ?? "";
        // Only a single newly inserted boundary qualifies; edits, paste and deletion do not.
        if (!/[\s.,;:!?)]/.test(boundary) || current.length !== previous.length + 1
            || current.slice(0, offset - 1) + current.slice(offset) !== previous) return;
        const end = editor.offsetToPos(offset - 1);
        if (isInsideCode(editor, end)) return;
        const prefix = editor.getLine(end.line).slice(0, end.ch);
        if (isInsideLink(prefix)) return;
        const matches = this.plugin.app.vault.getMarkdownFiles().filter((file) => {
            const start = prefix.length - file.basename.length;
            if (file === source || file.basename.length < cfg.minCharsForSuggest || start < 0) {
                return false;
            }
            const candidateSpan = prefix.slice(start);
            if (candidateSpan.toLowerCase() !== file.basename.toLowerCase()) {
                return false;
            }
            if (SPECIAL_CHAR_RE.test(candidateSpan)) {
                return false;
            }
            if (start > 0) {
                const prevChar = prefix[start - 1]!;
                if (!/\s/.test(prevChar) || SPECIAL_CHAR_RE.test(prevChar)) {
                    return false;
                }
            }
            return true;
        }).sort((a, b) => b.basename.length - a.basename.length);
        const file = matches[0];
        // Duplicate titles are ambiguous; let the user choose from suggestions.
        if (!file || matches.some((other) => other !== file && other.basename.toLowerCase() === file.basename.toLowerCase())) return;
        const target = this.plugin.app.metadataCache.fileToLinktext(file, source?.path ?? "", true);
        const from = { line: end.line, ch: end.ch - file.basename.length };
        this.applyingAutoReplace = true;
        try {
            editor.replaceRange(`[[${target}]]`, from, end);
            editor.setCursor(editor.offsetToPos(offset + target.length + 4 - file.basename.length));
        } finally {
            this.previousText.set(editor, editor.getValue());
            this.applyingAutoReplace = false;
        }
    }

    private onEditorMenu(menu: Menu, editor: Editor, source: TFile | null): void {
        const settings = this.plugin.settings.magicWikilink;
        if (!settings.enabled || !settings.enableSelectionCreateLink) {
            return;
        }

        const selected = editor.getSelection().trim();
        if (!selected) {
            return;
        }

        menu.addItem((item) => {
            item
                .setTitle("Magic Wikilink: Create note from selection")
                .setIcon("file-plus")
                .onClick(() => {
                    void this.createNoteAndReplaceSelection(editor, selected, source).catch((error: unknown) => {
                        new Notice(`Could not create note: ${error instanceof Error ? error.message : String(error)}`);
                    });
                });
        });
    }

    private async createNoteAndReplaceSelection(editor: Editor, selectedText: string, source: TFile | null): Promise<void> {
        const rawSelection = editor.getSelection();
        if (rawSelection.trim() !== selectedText) return;
        const from = editor.getCursor("from");
        const to = editor.getCursor("to");
        const snapshot = editor.getValue();
        const title = sanitizeNoteTitle(selectedText);
        if (!title) {
            new Notice("Selection cannot be converted to a note title.");
            return;
        }

        const existing = this.findNoteByTitle(title);
        const createdResult = existing
            ? { file: existing, created: false }
            : await this.createNoteFromTitle(title, source);
        if (!createdResult) {
            return;
        }

        const { file: noteFile, created } = createdResult;
        if (editor.getValue() !== snapshot) {
            new Notice(
                created
                    ? "Note created. The selection changed, so no text was replaced."
                    : "Existing note found. The selection changed, so no text was replaced.",
            );
            return;
        }
        const leadingWhitespace = rawSelection.match(/^\s*/)?.[0] ?? "";
        const trailingWhitespace = rawSelection.match(/\s*$/)?.[0] ?? "";
        const target = this.plugin.app.metadataCache.fileToLinktext(noteFile, source?.path ?? "", true);
        editor.replaceRange(`${leadingWhitespace}[[${target}]]${trailingWhitespace}`, from, to);
        new Notice(
            created
                ? `Created note "${noteFile.basename}" and linked it.`
                : `Linked existing note "${noteFile.basename}".`,
        );
    }

    private findNoteByTitle(title: string): TFile | null {
        const lower = title.toLowerCase();
        const exact = this.plugin.app.vault
            .getMarkdownFiles()
            .find((file) => file.basename.toLowerCase() === lower);
        return exact ?? null;
    }

    private async createNoteFromTitle(
        title: string,
        source: TFile | null,
    ): Promise<{ file: TFile; created: boolean } | null> {
        const folder = await ensureVaultFolder(this.plugin.app.vault, this.resolveTargetFolderFromSourceNote(source));

        const path = folder ? normalizePath(`${folder}/${title}.md`) : normalizePath(`${title}.md`);
        const already = this.plugin.app.vault.getAbstractFileByPath(path);
        if (already instanceof TFile) {
            return { file: already, created: false };
        }

        const content = `# ${title}\n\n`;
        const file = await this.plugin.app.vault.create(path, content);
        return { file, created: true };
    }

    private resolveTargetFolderFromSourceNote(active: TFile | null): string {
        if (active && active.extension.toLowerCase() === "md") {
            const parent = active.parent;
            const parentName = parent?.name?.toLowerCase() ?? "";
            const noteName = active.basename.toLowerCase();
            const isFolderNote = parentName.length > 0 && parentName === noteName;

            if (isFolderNote) {
                return this.toFolderPath(parent?.parent ?? null);
            }

            return this.toFolderPath(parent ?? null);
        }

        return normalizePath(this.plugin.settings.magicWikilink.newNoteFolder || "").replace(/^\/+|\/+$/g, "");
    }

    private toFolderPath(folder: TFolder | null): string {
        if (!folder) {
            return "";
        }

        // Obsidian root folder path is '/', use empty for vault root operations.
        if (folder.path === "/") {
            return "";
        }

        return normalizePath(folder.path).replace(/^\/+|\/+$/g, "");
    }

}
