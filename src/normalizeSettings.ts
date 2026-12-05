import { DEFAULT_SETTINGS, type MyPluginSettings } from "./settings";
import { mergeSettings } from "./utils/settings";
import { normalizeSlashSettings } from "./modules/slashCommand/settings";
import { normalizeVariableParserSettings } from "./modules/variableParser/settings";
import { normalizeTemplateCommandSettings } from "./modules/templateCommand/settings";
import { normalizeMagicWikilinkSettings } from "./modules/magicWikilink/settings";
import { normalizeCodeExecutorSettings } from "./modules/codeExecutor/settings";
import { normalizeFileTreeColorSettings } from "./modules/fileTreeColoring/settings";
import { normalizeAutoFolderNoteAndRenameSettings } from "./modules/autoNoteFolderNRename/settings";
import { normalizeAssistantDotSettings } from "./modules/assistantDot/settings";
import { normalizeInstaNoteSettings } from "./modules/instaNote/settings";
import { normalizeTranscribeSettings } from "./modules/transcribe/settings";
import { normalizeHomepageSettings } from "./modules/homepage/settings";
import { normalizePerNoteEncryptSettings } from "./modules/perNoteEncrypt/settings";
import { normalizeLlmSettings } from "./modules/llm/settings";
import { normalizeTranslateSettings } from "./modules/translate/settings";
import { normalizeTextFormatSettings } from "./modules/textFormat/settings";

export function normalizeSettings(value: unknown): MyPluginSettings {
    const raw = value && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    const legacyTranscribe = raw.transcribe && typeof raw.transcribe === "object" && !Array.isArray(raw.transcribe)
        ? (raw.transcribe as Record<string, unknown>)
        : undefined;
    const rawLlm = raw.llm && typeof raw.llm === "object" && !Array.isArray(raw.llm)
        ? (raw.llm as Partial<MyPluginSettings["llm"]>)
        : undefined;
    const data = mergeSettings(DEFAULT_SETTINGS, value);
    return {
        slash: normalizeSlashSettings(data.slash),
        variableParser: normalizeVariableParserSettings(data.variableParser),
        templateCommand: normalizeTemplateCommandSettings(data.templateCommand),
        magicWikilink: normalizeMagicWikilinkSettings(data.magicWikilink),
        codeExecutor: normalizeCodeExecutorSettings(data.codeExecutor),
        fileTreeColoring: normalizeFileTreeColorSettings(data.fileTreeColoring),
        autoFolderNoteAndRename: normalizeAutoFolderNoteAndRenameSettings(data.autoFolderNoteAndRename),
        assistantDot: normalizeAssistantDotSettings(data.assistantDot),
        instaNote: normalizeInstaNoteSettings(data.instaNote),
        transcribe: normalizeTranscribeSettings(data.transcribe),
        homepage: normalizeHomepageSettings(data.homepage),
        perNoteEncrypt: normalizePerNoteEncryptSettings(data.perNoteEncrypt),
        llm: normalizeLlmSettings(rawLlm, legacyTranscribe),
        translate: normalizeTranslateSettings(data.translate),
        textFormat: normalizeTextFormatSettings(data.textFormat),
    };
}
