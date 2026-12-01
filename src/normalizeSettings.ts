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

export function normalizeSettings(value: unknown): MyPluginSettings {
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
    };
}
