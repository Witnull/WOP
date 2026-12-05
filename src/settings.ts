import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import type MyPlugin from "./main";
import { normalizeSettings } from "./normalizeSettings";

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
import {
    DEFAULT_HOMEPAGE_SETTINGS,
    HomepageSettings,
    HomepageSettingsRenderer,
} from "./modules/homepage/settings";
import {
    DEFAULT_PER_NOTE_ENCRYPT_SETTINGS,
    PerNoteEncryptSettings,
    PerNoteEncryptSettingsRenderer,
} from "./modules/perNoteEncrypt/settings";
import {
    DEFAULT_LLM_SETTINGS,
    LlmSettings,
    LlmSettingsRenderer,
    isLlmConfigured,
} from "./modules/llm/settings";
import {
    DEFAULT_TRANSLATE_SETTINGS,
    TranslateSettings,
    TranslateSettingsRenderer,
} from "./modules/translate/settings";
import {
    DEFAULT_TEXT_FORMAT_SETTINGS,
    TextFormatSettings,
    TextFormatSettingsRenderer,
} from "./modules/textFormat/settings";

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
const MODULE_PER_NOTE_ENCRYPT = "per-note-encrypt";
const MODULE_LLM = "llm";
const MODULE_TRANSLATE = "translate";
const MODULE_TEXT_FORMAT = "text-format";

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
    | typeof MODULE_HOMEPAGE
    | typeof MODULE_PER_NOTE_ENCRYPT
    | typeof MODULE_LLM
    | typeof MODULE_TRANSLATE
    | typeof MODULE_TEXT_FORMAT;

interface ModuleTabSpec {
    id: ModuleId;
    label: string;
    desktopOnly?: boolean;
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
    { id: MODULE_ASSISTANT_DOT, label: "Assistant dot", desktopOnly: true, isEnabled: (s) => Platform.isDesktopApp && s.assistantDot.enabled },
    { id: MODULE_INSTA_NOTE, label: "Insta note", desktopOnly: true, isEnabled: (s) => Platform.isDesktopApp && s.instaNote.enabled },
    { id: MODULE_TRANSCRIBE, label: "Transcribe", desktopOnly: true, isEnabled: (s) => Platform.isDesktopApp && s.transcribe.enabled },
    { id: MODULE_HOMEPAGE, label: "Homepage", isEnabled: (s) => s.homepage.enabled },
    { id: MODULE_PER_NOTE_ENCRYPT, label: "Encrypt", desktopOnly: true, isEnabled: (s) => Platform.isDesktopApp && s.perNoteEncrypt.enabled },
    { id: MODULE_LLM, label: "LLM", isEnabled: (s) => isLlmConfigured(s.llm) },
    { id: MODULE_TRANSLATE, label: "Translate", isEnabled: (s) => s.translate.enabled && isLlmConfigured(s.llm) },
    { id: MODULE_TEXT_FORMAT, label: "Text format", isEnabled: (s) => s.textFormat.enabled },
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
    perNoteEncrypt: PerNoteEncryptSettings;
    llm: LlmSettings;
    translate: TranslateSettings;
    textFormat: TextFormatSettings;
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
    perNoteEncrypt: DEFAULT_PER_NOTE_ENCRYPT_SETTINGS,
    llm: DEFAULT_LLM_SETTINGS,
    translate: DEFAULT_TRANSLATE_SETTINGS,
    textFormat: DEFAULT_TEXT_FORMAT_SETTINGS,
};

const MODULE_SETTINGS_KEYS: ReadonlyArray<keyof MyPluginSettings> = [
    "slash",
    "variableParser",
    "templateCommand",
    "magicWikilink",
    "codeExecutor",
    "fileTreeColoring",
    "autoFolderNoteAndRename",
    "assistantDot",
    "instaNote",
    "transcribe",
    "homepage",
    "perNoteEncrypt",
    "llm",
    "translate",
    "textFormat",
];

interface UnifiedBackupPayload {
    schema: "wop-settings-v1";
    exportedAt: string;
    settings: Partial<MyPluginSettings>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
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
    private modulePanelEl: HTMLElement | null = null;
    private readonly tabButtons = new Map<ModuleId, HTMLButtonElement>();
    private readonly statusDots = new Map<ModuleId, HTMLSpanElement>();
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
    private readonly perNoteEncryptRenderer: PerNoteEncryptSettingsRenderer;
    private readonly llmRenderer: LlmSettingsRenderer;
    private readonly translateRenderer: TranslateSettingsRenderer;
    private readonly textFormatRenderer: TextFormatSettingsRenderer;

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
        this.perNoteEncryptRenderer = new PerNoteEncryptSettingsRenderer(plugin);
        this.llmRenderer = new LlmSettingsRenderer(plugin);
        this.translateRenderer = new TranslateSettingsRenderer(plugin);
        this.textFormatRenderer = new TextFormatSettingsRenderer(plugin);
    }

    display(): void {
        const { containerEl } = this;
        containerEl.empty();
        this.tabButtons.clear();
        this.statusDots.clear();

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

        const moduleTabsEl = containerEl.createDiv({
            cls: "wop-module-tabs",
            attr: { role: "tablist" },
        });
        for (const tab of MODULE_TABS) {
            const isActive = this.activeModuleId === tab.id;
            const btn = moduleTabsEl.createEl("button", {
                cls: "wop-module-tab",
                attr: {
                    type: "button",
                    role: "tab",
                    "aria-selected": String(isActive),
                },
            });
            const enabled = tab.isEnabled(this.plugin.settings);
            const dot = btn.createSpan({
                cls: enabled ? "wop-module-status-dot is-on" : "wop-module-status-dot",
            });
            dot.title = enabled ? "Enabled" : "Disabled";
            btn.createSpan({ text: tab.label });

            if (isActive) {
                btn.addClass("is-active");
            }
            this.tabButtons.set(tab.id, btn);
            this.statusDots.set(tab.id, dot);

            btn.addEventListener("click", () => {
                if (this.activeModuleId === tab.id) {
                    return;
                }
                this.activeModuleId = tab.id;
                this.updateActiveTabState();
                this.renderActivePanel();
            });
        }

        containerEl.createEl("hr", { cls: "wop-section-divider" });

        this.modulePanelEl = containerEl.createDiv({
            cls: "wop-module-panel",
            attr: { role: "tabpanel" },
        });
        this.renderActivePanel();
    }

    private updateActiveTabState(): void {
        for (const [id, btn] of this.tabButtons) {
            const isActive = id === this.activeModuleId;
            btn.toggleClass("is-active", isActive);
            btn.setAttribute("aria-selected", String(isActive));
        }
    }

    private refreshStatusDots(): void {
        for (const tab of MODULE_TABS) {
            const dot = this.statusDots.get(tab.id);
            if (!dot) {
                continue;
            }
            const enabled = tab.isEnabled(this.plugin.settings);
            dot.toggleClass("is-on", enabled);
            dot.title = enabled ? "Enabled" : "Disabled";
        }
    }

    private renderActivePanel(): void {
        const modulePanelEl = this.modulePanelEl;
        if (!modulePanelEl) {
            return;
        }
        this.refreshStatusDots();
        modulePanelEl.empty();

        const activeSpec = MODULE_TABS.find((t) => t.id === this.activeModuleId);
        if (activeSpec?.desktopOnly && !Platform.isDesktopApp) {
            const banner = modulePanelEl.createDiv({ cls: "wop-llm-status-banner is-missing" });
            banner.setText(
                `${activeSpec.label} requires Obsidian Desktop and is automatically disabled on mobile.`,
            );
            return;
        }

        const rerenderPanel = () => this.renderActivePanel();
        const refreshDots = () => this.refreshStatusDots();
        const openLlmTab = () => {
            this.activeModuleId = MODULE_LLM;
            this.updateActiveTabState();
            this.renderActivePanel();
        };

        if (this.activeModuleId === MODULE_SLASH) {
            this.slashRenderer.render(modulePanelEl, rerenderPanel);
        } else if (this.activeModuleId === MODULE_VARIABLE_PARSER) {
            this.variableRenderer.render(modulePanelEl, rerenderPanel);
        } else if (this.activeModuleId === MODULE_TEMPLATE_COMMAND) {
            this.templateRenderer.render(modulePanelEl, refreshDots);
        } else if (this.activeModuleId === MODULE_MAGIC_WIKILINK) {
            this.magicWikilinkRenderer.render(modulePanelEl, refreshDots);
        } else if (this.activeModuleId === MODULE_CODE_EXECUTOR) {
            this.codeExecutorRenderer.render(modulePanelEl, refreshDots);
        } else if (this.activeModuleId === MODULE_FILE_TREE_COLORS) {
            this.fileTreeColorRenderer.render(modulePanelEl, refreshDots);
        } else if (this.activeModuleId === MODULE_AUTO_FOLDERNOTE_N_RENAME) {
            this.autoFolderNoteAndRenameSettingsRenderer.render(modulePanelEl, rerenderPanel);
        } else if (this.activeModuleId === MODULE_ASSISTANT_DOT) {
            this.assistantDotRenderer.render(modulePanelEl, refreshDots);
        } else if (this.activeModuleId === MODULE_INSTA_NOTE) {
            this.instaNoteRenderer.render(modulePanelEl, refreshDots);
        } else if (this.activeModuleId === MODULE_TRANSCRIBE) {
            this.transcribeRenderer.render(modulePanelEl, rerenderPanel, openLlmTab);
        } else if (this.activeModuleId === MODULE_HOMEPAGE) {
            this.homepageRenderer.render(modulePanelEl, rerenderPanel);
        } else if (this.activeModuleId === MODULE_PER_NOTE_ENCRYPT) {
            this.perNoteEncryptRenderer.render(modulePanelEl, refreshDots);
        } else if (this.activeModuleId === MODULE_LLM) {
            this.llmRenderer.render(modulePanelEl, rerenderPanel);
        } else if (this.activeModuleId === MODULE_TRANSLATE) {
            this.translateRenderer.render(modulePanelEl, rerenderPanel, openLlmTab);
        } else if (this.activeModuleId === MODULE_TEXT_FORMAT) {
            this.textFormatRenderer.render(modulePanelEl, rerenderPanel);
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
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        new Notice("Exported all WOP settings.");
    }

    private importAllSettings(): void {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".json,application/json";
        input.style.display = "none";
        document.body.appendChild(input);

        const cleanup = () => {
            input.remove();
        };

        input.addEventListener("cancel", cleanup, { once: true });
        input.addEventListener(
            "change",
            () => {
                const file = input.files?.[0];
                cleanup();
                if (!file) {
                    return;
                }

                void (async () => {
                    let parsed: unknown;
                    try {
                        const raw = await readFileAsText(file);
                        parsed = JSON.parse(raw);
                    } catch {
                        new Notice("Failed to import settings. Invalid JSON file.");
                        return;
                    }

                    if (!isPlainObject(parsed)) {
                        new Notice("Invalid WOP settings JSON file.");
                        return;
                    }

                    let source: Record<string, unknown>;
                    if ("schema" in parsed || "settings" in parsed) {
                        if ("schema" in parsed && parsed.schema !== "wop-settings-v1") {
                            new Notice("Unsupported WOP settings backup schema.");
                            return;
                        }
                        if (!isPlainObject(parsed.settings)) {
                            new Notice("Invalid WOP settings JSON file.");
                            return;
                        }
                        source = parsed.settings;
                    } else {
                        source = parsed;
                    }

                    const recognizedKeys = MODULE_SETTINGS_KEYS.filter((key) => key in source);
                    if (recognizedKeys.length === 0) {
                        new Notice("No recognized WOP module settings found in file.");
                        return;
                    }

                    const mergedInput: Record<string, unknown> = { ...this.plugin.settings };
                    for (const key of recognizedKeys) {
                        const section = source[key];
                        if (!isPlainObject(section)) {
                            new Notice(`Invalid settings section for "${key}".`);
                            return;
                        }
                        mergedInput[key] = section;
                    }

                    try {
                        this.plugin.settings = normalizeSettings(mergedInput);
                        await this.plugin.saveSettings();
                        this.plugin.fileTreeColoring?.refresh();
                        this.plugin.assistantDot?.applySettings();
                        this.plugin.homepage?.applySettings();
                        this.plugin.autoFolderRename?.refreshExplorerDecorations();
                        this.renderActivePanel();
                        new Notice("Imported WOP settings successfully.");
                    } catch (err) {
                        console.error("[WOP] Failed to apply imported settings:", err);
                        new Notice(
                            `Failed to apply imported settings: ${err instanceof Error ? err.message : String(err)}`,
                        );
                    }
                })();
            },
            { once: true },
        );

        input.click();
    }
}
