import { App, PluginSettingTab, Setting } from "obsidian";
import type MyPlugin from "./main";

import {
    DEFAULT_SLASH_SETTINGS,
    SlashModuleSettings,
    SlashModuleSettingsRenderer,
} from "./modules/slashCommand/settings";
import {
    DEFAULT_VARIABLE_PARSER_SETTINGS,
    VariableParserSettings,
    VariableParserSettingsRenderer,
} from "./modules/variableParser/settings";
import {
    DEFAULT_TEMPLATE_COMMAND_SETTINGS,
    TemplateCommandSettings,
    TemplateCommandSettingsRenderer,
} from "./modules/templateCommand/settings";
import {
    DEFAULT_MAGIC_WIKILINK_SETTINGS,
    MagicWikilinkSettings,
    MagicWikilinkSettingsRenderer,
} from "./modules/magicWikilink/settings";
import {
    CodeExecutorSettings,
    CodeExecutorSettingsRenderer,
    DEFAULT_CODE_EXECUTOR_SETTINGS,
} from "./modules/codeExecutor/settings";
import {
    DEFAULT_FILE_TREE_COLOR_SETTINGS,
    FileTreeColorSettings,
    FileTreeColorSettingsRenderer,
} from "./modules/fileTreeColoring/settings";
// import {
//     DEFAULT_PER_NOTE_ENCRYPT_SETTINGS,
//     PerNoteEncryptSettings,
//     PerNoteEncryptSettingsRenderer,
//     normalizePerNoteEncryptSettings,
// } from "./modules/perNoteEncrypt/settings";
import {
    autoFolderNoteAndRenameSettings,
    autoFolderNoteAndRenameSettingsRenderer,
    DEFAULT_AUTO_FOLDER_RENAME_SETTINGS,
} from "./modules/autoNoteFolderNRename/settings";
import {
    AssistantDotSettings,
    AssistantDotSettingsRenderer,
    DEFAULT_ASSISTANT_DOT_SETTINGS,
} from "./modules/assistantDot/settings";
import {
    DEFAULT_INSTA_NOTE_SETTINGS,
    InstaNoteSettings,
    InstaNoteSettingsRenderer,
} from "./modules/instaNote/settings";
import {
    DEFAULT_TRANSCRIBE_SETTINGS,
    TranscribeSettings,
    TranscribeSettingsRenderer,
} from "./modules/transcribe/settings";

const MODULE_SLASH = "slash";
const MODULE_VARIABLE_PARSER = "variable-parser";
const MODULE_TEMPLATE_COMMAND = "template-command";
const MODULE_MAGIC_WIKILINK = "magic-wikilink";
const MODULE_CODE_EXECUTOR = "code-executor";
const MODULE_FILE_TREE_COLORS = "file-tree-colors";
// const MODULE_PER_NOTE_ENCRYPT = "per-note-encrypt";
const MODULE_AUTO_FOLDERNOTE_N_RENAME = "folder-note-n-rename";
const MODULE_ASSISTANT_DOT = "assistant-dot";
const MODULE_INSTA_NOTE = "insta-note";
const MODULE_TRANSCRIBE = "transcribe";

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
    | typeof MODULE_TRANSCRIBE;

interface ModuleTabSpec {
    id: ModuleId;
    label: string;
}

const MODULE_TABS: ModuleTabSpec[] = [
    { id: MODULE_SLASH, label: "/ Slash commands" },
    { id: MODULE_VARIABLE_PARSER, label: "* Variable parser" },
    { id: MODULE_TEMPLATE_COMMAND, label: "! Templates importer" },
    { id: MODULE_MAGIC_WIKILINK, label: "[[ Magic wikilink" },
    { id: MODULE_CODE_EXECUTOR, label: "[<> Code executor" },
    { id: MODULE_FILE_TREE_COLORS, label: "Tree colors" },
    { id: MODULE_AUTO_FOLDERNOTE_N_RENAME, label: "Auto folder note" },
    { id: MODULE_ASSISTANT_DOT, label: "Assistant dot" },
    { id: MODULE_INSTA_NOTE, label: "Insta note" },
    { id: MODULE_TRANSCRIBE, label: "Transcribe" },
];

export interface MyPluginSettings {
    slash: SlashModuleSettings;
    variableParser: VariableParserSettings;
    templateCommand: TemplateCommandSettings;
    magicWikilink: MagicWikilinkSettings;
    codeExecutor: CodeExecutorSettings;
    fileTreeColoring: FileTreeColorSettings;
    //perNoteEncrypt: PerNoteEncryptSettings;
    autoFolderNoteAndRename: autoFolderNoteAndRenameSettings;
    assistantDot: AssistantDotSettings;
    instaNote: InstaNoteSettings;
    transcribe: TranscribeSettings;
}

export const DEFAULT_SETTINGS: MyPluginSettings = {
    slash: DEFAULT_SLASH_SETTINGS,
    variableParser: DEFAULT_VARIABLE_PARSER_SETTINGS,
    templateCommand: DEFAULT_TEMPLATE_COMMAND_SETTINGS,
    magicWikilink: DEFAULT_MAGIC_WIKILINK_SETTINGS,
    codeExecutor: DEFAULT_CODE_EXECUTOR_SETTINGS,
    fileTreeColoring: DEFAULT_FILE_TREE_COLOR_SETTINGS,
    //perNoteEncrypt: DEFAULT_PER_NOTE_ENCRYPT_SETTINGS,
    autoFolderNoteAndRename: DEFAULT_AUTO_FOLDER_RENAME_SETTINGS,
    assistantDot: DEFAULT_ASSISTANT_DOT_SETTINGS,
    instaNote: DEFAULT_INSTA_NOTE_SETTINGS,
    transcribe: DEFAULT_TRANSCRIBE_SETTINGS,
};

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
    }

    display(): void {
        const { containerEl } = this;

        containerEl.empty();
        new Setting(containerEl).setName("WOP modules").setHeading();

        const moduleTabsEl = containerEl.createDiv({ cls: "wop-module-tabs" });
        for (const tab of MODULE_TABS) {
            const btn = moduleTabsEl.createEl("button", {
                text: tab.label,
                cls: "wop-module-tab",
            });
            if (this.activeModuleId === tab.id) {
                btn.addClass("is-active");
            }
            btn.addEventListener("click", () => {
                this.activeModuleId = tab.id;
                this.display();
            });
        }

        window.requestAnimationFrame(() => {
            const activeTab = moduleTabsEl.querySelector<HTMLButtonElement>(".wop-module-tab.is-active");
            activeTab?.scrollIntoView({ block: "nearest", inline: "center" });
        });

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
        }
    }
}
