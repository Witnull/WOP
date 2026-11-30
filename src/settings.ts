import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type MyPlugin from "./main";

import {
    DEFAULT_SLASH_SETTINGS,
    SlashModuleSettings,
    SlashModuleSettingsRenderer,
    normalizeSlashSettings,
} from "./modules/slashCommand/settings";
import {
    DEFAULT_VARIABLE_PARSER_SETTINGS,
    VariableParserSettings,
    VariableParserSettingsRenderer,
    normalizeVariableParserSettings,
} from "./modules/variableParser/settings";
import {
    DEFAULT_TEMPLATE_COMMAND_SETTINGS,
    TemplateCommandSettings,
    TemplateCommandSettingsRenderer,
    normalizeTemplateCommandSettings,
} from "./modules/templateCommand/settings";
import {
    DEFAULT_MAGIC_WIKILINK_SETTINGS,
    MagicWikilinkSettings,
    MagicWikilinkSettingsRenderer,
    normalizeMagicWikilinkSettings,
} from "./modules/magicWikilink/settings";
import {
    CodeExecutorSettings,
    CodeExecutorSettingsRenderer,
    DEFAULT_CODE_EXECUTOR_SETTINGS,
    normalizeCodeExecutorSettings,
} from "./modules/codeExecutor/settings";
import {
    DEFAULT_FILE_TREE_COLOR_SETTINGS,
    FileTreeColorSettings,
    FileTreeColorSettingsRenderer,
    normalizeFileTreeColorSettings,
} from "./modules/fileTreeColoring/settings";
import {
    autoFolderNoteAndRenameSettings,
    autoFolderNoteAndRenameSettingsRenderer,
    DEFAULT_AUTO_FOLDER_RENAME_SETTINGS,
    normalizeAutoFolderNoteAndRenameSettings,
} from "./modules/autoNoteFolderNRename/settings";
import {
    AssistantDotSettings,
    AssistantDotSettingsRenderer,
    DEFAULT_ASSISTANT_DOT_SETTINGS,
    normalizeAssistantDotSettings,
} from "./modules/assistantDot/settings";
import {
    DEFAULT_INSTA_NOTE_SETTINGS,
    InstaNoteSettings,
    InstaNoteSettingsRenderer,
    normalizeInstaNoteSettings,
} from "./modules/instaNote/settings";
import {
    DEFAULT_TRANSCRIBE_SETTINGS,
    TranscribeSettings,
    TranscribeSettingsRenderer,
    normalizeTranscribeSettings,
} from "./modules/transcribe/settings";
import {
    DEFAULT_HOMEPAGE_SETTINGS,
    HomepageSettings,
    HomepageSettingsRenderer,
    normalizeHomepageSettings,
} from "./modules/homepage/settings";

const MODULE_SLASH = "slash";
const MODULE_VARIABLE_PARSER = "variable-parser";
const MODULE_TEMPLATE_COMMAND = "template-command";
const MODULE_MAGIC_WIKILINK = "magic-wikilink";
const MODULE_CODE_EXECUTOR = "code-executor";
const MODULE_FILE_TREE_COLORS = "file-tree-colors";
const MODULE_AUTO_FOLDERNOTE_N_RENAME = "folder-note-n-rename";
const MODULE_ASSISTANT_DOT = "assistant-dot";
const MODULE_INSTA_NOTE = "insta-note";
const MODULE_TRANSCRIBE = "transcribe";
const MODULE_HOMEPAGE = "homepage";

type ModuleId =
    | typeof MODULE_SLASH
    | typeof MODULE_VARIABLE_PARSER
    | typeof MODULE_TEMPLATE_COMMAND
    | typeof MODULE_MAGIC_WIKILINK
    | typeof MODULE_CODE_EXECUTOR
    | typeof MODULE_FILE_TREE_COLORS
    | typeof MODULE_AUTO_FOLDERNOTE_N_RENAME
    | typeof MODULE_ASSISTANT_DOT
    | typeof MODULE_INSTA_NOTE
    | typeof MODULE_TRANSCRIBE
    | typeof MODULE_HOMEPAGE;

interface ModuleTabSpec {
    id: ModuleId;
    label: string;
    isEnabled: (settings: MyPluginSettings) => boolean;
}

const MODULE_TABS: ModuleTabSpec[] = [
    { id: MODULE_SLASH, label: "/ Slash", isEnabled: (s) => s.slash.enabled },
    { id: MODULE_VARIABLE_PARSER, label: "* Variables", isEnabled: (s) => s.variableParser.enabled },
    { id: MODULE_TEMPLATE_COMMAND, label: "! Templates", isEnabled: (s) => s.templateCommand.enabled },
    { id: MODULE_MAGIC_WIKILINK, label: "[[ Wikilink", isEnabled: (s) => s.magicWikilink.enabled },
    { id: MODULE_CODE_EXECUTOR, label: "<> Code", isEnabled: (s) => s.codeExecutor.enabled },
    { id: MODULE_FILE_TREE_COLORS, label: "Tree colors", isEnabled: (s) => s.fileTreeColoring.enabled },
    { id: MODULE_AUTO_FOLDERNOTE_N_RENAME, label: "Folder note", isEnabled: (s) => s.autoFolderNoteAndRename.enabled },
    { id: MODULE_ASSISTANT_DOT, label: "Assistant dot", isEnabled: (s) => s.assistantDot.enabled },
    { id: MODULE_INSTA_NOTE, label: "Insta note", isEnabled: (s) => s.instaNote.enabled },
    { id: MODULE_TRANSCRIBE, label: "Transcribe", isEnabled: (s) => s.transcribe.enabled },
    { id: MODULE_HOMEPAGE, label: "Homepage", isEnabled: (s) => s.homepage.enabled },
];

export interface MyPluginSettings {
    slash: SlashModuleSettings;
    variableParser: VariableParserSettings;
    templateCommand: TemplateCommandSettings;
    magicWikilink: MagicWikilinkSettings;
    codeExecutor: CodeExecutorSettings;
    fileTreeColoring: FileTreeColorSettings;
    autoFolderNoteAndRename: autoFolderNoteAndRenameSettings;
    assistantDot: AssistantDotSettings;
    instaNote: InstaNoteSettings;
    transcribe: TranscribeSettings;
    homepage: HomepageSettings;
}

export const DEFAULT_SETTINGS: MyPluginSettings = {
    slash: DEFAULT_SLASH_SETTINGS,
    variableParser: DEFAULT_VARIABLE_PARSER_SETTINGS,
    templateCommand: DEFAULT_TEMPLATE_COMMAND_SETTINGS,
    magicWikilink: DEFAULT_MAGIC_WIKILINK_SETTINGS,
    codeExecutor: DEFAULT_CODE_EXECUTOR_SETTINGS,
    fileTreeColoring: DEFAULT_FILE_TREE_COLOR_SETTINGS,
    autoFolderNoteAndRename: DEFAULT_AUTO_FOLDER_RENAME_SETTINGS,
    assistantDot: DEFAULT_ASSISTANT_DOT_SETTINGS,
    instaNote: DEFAULT_INSTA_NOTE_SETTINGS,
    transcribe: DEFAULT_TRANSCRIBE_SETTINGS,
    homepage: DEFAULT_HOMEPAGE_SETTINGS,
};

interface UnifiedBackupPayload {
    schema: "wop-settings-v1";
    exportedAt: string;
    settings: Partial<MyPluginSettings>;
}

function readFileAsText(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(reader.error ?? new Error("Unable to read file."));
        reader.readAsText(file);
    });
}

export class WopSettingTab extends PluginSettingTab {
    plugin: MyPlugin;
    private activeModuleId: ModuleId = MODULE_SLASH;
    private readonly slashRenderer: SlashModuleSettingsRenderer;
    private readonly variableRenderer: VariableParserSettingsRenderer;
    private readonly templateRenderer: TemplateCommandSettingsRenderer;
    private readonly magicWikilinkRenderer: MagicWikilinkSettingsRenderer;
    private readonly codeExecutorRenderer: CodeExecutorSettingsRenderer;
    private readonly fileTreeColorRenderer: FileTreeColorSettingsRenderer;
    private readonly autoFolderNoteAndRenameSettingsRenderer: autoFolderNoteAndRenameSettingsRenderer;
    private readonly assistantDotRenderer: AssistantDotSettingsRenderer;
    private readonly instaNoteRenderer: InstaNoteSettingsRenderer;
    private readonly transcribeRenderer: TranscribeSettingsRenderer;
    private readonly homepageRenderer: HomepageSettingsRenderer;

    constructor(app: App, plugin: MyPlugin) {
        super(app, plugin);
        this.plugin = plugin;
        this.slashRenderer = new SlashModuleSettingsRenderer(plugin);
        this.variableRenderer = new VariableParserSettingsRenderer(plugin);
        this.templateRenderer = new TemplateCommandSettingsRenderer(plugin);
        this.magicWikilinkRenderer = new MagicWikilinkSettingsRenderer(plugin);
        this.codeExecutorRenderer = new CodeExecutorSettingsRenderer(plugin);
        this.fileTreeColorRenderer = new FileTreeColorSettingsRenderer(plugin);
        this.autoFolderNoteAndRenameSettingsRenderer = new autoFolderNoteAndRenameSettingsRenderer(plugin);
        this.assistantDotRenderer = new AssistantDotSettingsRenderer(plugin);
        this.instaNoteRenderer = new InstaNoteSettingsRenderer(plugin);
        this.transcribeRenderer = new TranscribeSettingsRenderer(plugin);
        this.homepageRenderer = new HomepageSettingsRenderer(plugin);
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();

        // Top header with unified Export / Import for all WOP modules.
        new Setting(containerEl)
            .setName("WOP configuration")
            .setDesc("Switch between modules below or back up / restore all module settings in one JSON file.")
            .setHeading()
            .addButton((btn) =>
                btn.setButtonText("Export all").onClick(() => {
                    this.exportAllSettings();
                }),
            )
            .addButton((btn) =>
                btn.setButtonText("Import all").onClick(() => {
                    this.importAllSettings();
                }),
            );

        const moduleTabsEl = containerEl.createDiv({ cls: "wop-module-tabs" });
        for (const tab of MODULE_TABS) {
            const btn = moduleTabsEl.createEl("button", { cls: "wop-module-tab" });
            const dot = btn.createSpan({
                cls: tab.isEnabled(this.plugin.settings)
                    ? "wop-module-status-dot is-on"
                    : "wop-module-status-dot",
            });
            dot.title = tab.isEnabled(this.plugin.settings) ? "Enabled" : "Disabled";
            btn.createSpan({ text: tab.label });

            if (this.activeModuleId === tab.id) {
                btn.addClass("is-active");
            }
            btn.addEventListener("click", () => {
                this.activeModuleId = tab.id;
                this.display();
            });
        }

        containerEl.createEl("hr", { cls: "wop-section-divider" });

        const modulePanelEl = containerEl.createDiv({ cls: "wop-module-panel" });
        if (this.activeModuleId === MODULE_SLASH) {
            this.slashRenderer.render(modulePanelEl, () => this.display());
        } else if (this.activeModuleId === MODULE_VARIABLE_PARSER) {
            this.variableRenderer.render(modulePanelEl, () => this.display());
        } else if (this.activeModuleId === MODULE_TEMPLATE_COMMAND) {
            this.templateRenderer.render(modulePanelEl);
        } else if (this.activeModuleId === MODULE_MAGIC_WIKILINK) {
            this.magicWikilinkRenderer.render(modulePanelEl);
        } else if (this.activeModuleId === MODULE_CODE_EXECUTOR) {
            this.codeExecutorRenderer.render(modulePanelEl);
        } else if (this.activeModuleId === MODULE_FILE_TREE_COLORS) {
            this.fileTreeColorRenderer.render(modulePanelEl);
        } else if (this.activeModuleId === MODULE_AUTO_FOLDERNOTE_N_RENAME) {
            this.autoFolderNoteAndRenameSettingsRenderer.render(modulePanelEl, () => this.display());
        } else if (this.activeModuleId === MODULE_ASSISTANT_DOT) {
            this.assistantDotRenderer.render(modulePanelEl);
        } else if (this.activeModuleId === MODULE_INSTA_NOTE) {
            this.instaNoteRenderer.render(modulePanelEl);
        } else if (this.activeModuleId === MODULE_TRANSCRIBE) {
            this.transcribeRenderer.render(modulePanelEl, () => this.display());
        } else if (this.activeModuleId === MODULE_HOMEPAGE) {
            this.homepageRenderer.render(modulePanelEl, () => this.display());
        }
    }

    private exportAllSettings(): void {
        const payload: UnifiedBackupPayload = {
            schema: "wop-settings-v1",
            exportedAt: new Date().toISOString(),
            settings: this.plugin.settings,
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = "wop-settings-backup.json";
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        new Notice("Exported all WOP settings.");
    }

    private importAllSettings(): void {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".json,application/json";

        input.addEventListener("change", () => {
            const file = input.files?.[0];
            if (!file) {
                return;
            }

            void (async () => {
                try {
                    const raw = await readFileAsText(file);
                    const parsed = JSON.parse(raw) as Partial<UnifiedBackupPayload> & Partial<MyPluginSettings>;
                    const source: Partial<MyPluginSettings> =
                        parsed && typeof parsed === "object" && parsed.settings && typeof parsed.settings === "object"
                            ? parsed.settings
                            : parsed;

                    if (!source || typeof source !== "object") {
                        new Notice("Invalid WOP settings JSON file.");
                        return;
                    }

                    const current = this.plugin.settings;
                    this.plugin.settings = {
                        slash: source.slash ? normalizeSlashSettings(source.slash) : current.slash,
                        variableParser: source.variableParser
                            ? normalizeVariableParserSettings(source.variableParser)
                            : current.variableParser,
                        templateCommand: source.templateCommand
                            ? normalizeTemplateCommandSettings(source.templateCommand)
                            : current.templateCommand,
                        magicWikilink: source.magicWikilink
                            ? normalizeMagicWikilinkSettings(source.magicWikilink)
                            : current.magicWikilink,
                        codeExecutor: source.codeExecutor
                            ? normalizeCodeExecutorSettings(source.codeExecutor)
                            : current.codeExecutor,
                        fileTreeColoring: source.fileTreeColoring
                            ? normalizeFileTreeColorSettings(source.fileTreeColoring)
                            : current.fileTreeColoring,
                        autoFolderNoteAndRename: source.autoFolderNoteAndRename
                            ? normalizeAutoFolderNoteAndRenameSettings(source.autoFolderNoteAndRename)
                            : current.autoFolderNoteAndRename,
                        assistantDot: source.assistantDot
                            ? normalizeAssistantDotSettings(source.assistantDot)
                            : current.assistantDot,
                        instaNote: source.instaNote
                            ? normalizeInstaNoteSettings(source.instaNote)
                            : current.instaNote,
                        transcribe: source.transcribe
                            ? normalizeTranscribeSettings(source.transcribe)
                            : current.transcribe,
                        homepage: source.homepage
                            ? normalizeHomepageSettings(source.homepage)
                            : current.homepage,
                    };

                    await this.plugin.saveSettings();
                    this.plugin.fileTreeColoring?.refresh();
                    this.plugin.assistantDot?.applySettings();
                    this.plugin.homepage?.applySettings();
                    this.plugin.autoFolderRename?.refreshExplorerDecorations();
                    this.display();
                    new Notice("Imported WOP settings successfully.");
                } catch {
                    new Notice("Failed to import settings. Invalid JSON file.");
                }
            })();
        });

        input.click();
    }
}
