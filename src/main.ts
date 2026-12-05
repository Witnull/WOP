import { Platform, Plugin } from "obsidian";
import { MyPluginSettings, WopSettingTab } from "./settings";
import { normalizeSettings } from "./normalizeSettings";
import { SlashCommandSuggest } from "./modules/slashCommand/slashCommand";
import { VariableParserModule } from "./modules/variableParser/variableParser";
import { TemplateCommandSuggest } from "./modules/templateCommand/templateCommand";
import { MagicWikilinkModule } from "./modules/magicWikilink/magicWikilink";
import { CodeExecutorModule } from "./modules/codeExecutor/codeExecutor";
import { FileTreeColoringModule } from "./modules/fileTreeColoring/fileTreeColoring";
import { PerNoteEncryptModule } from "./modules/perNoteEncrypt/perNoteEncrypt";
import { AutoNoteFolderNRenameModule } from "./modules/autoNoteFolderNRename/autoNoteFolderNRename";
import { AssistantDotModule } from "./modules/assistantDot/assistantDot";
import { InstaNoteModule } from "./modules/instaNote/instaNote";
import { TranscribeModule } from "./modules/transcribe/transcribe";

import { HomepageModule } from "./modules/homepage/homepage";
import { TranslateModule } from "./modules/translate/translate";
import { TextFormatModule } from "./modules/textFormat/textFormat";

export default class MyPlugin extends Plugin {
	settings!: MyPluginSettings;
	fileTreeColoring!: FileTreeColoringModule;
	autoFolderRename!: AutoNoteFolderNRenameModule;
	assistantDot?: AssistantDotModule;
	instaNote?: InstaNoteModule;
	transcribe?: TranscribeModule;
	homepage!: HomepageModule;
	translate!: TranslateModule;
	encryptModule?: PerNoteEncryptModule;
	private saveQueue: Promise<void> = Promise.resolve();
	private unloaded = false;

	async onload() {
		this.unloaded = false;
		await this.loadSettings();
		if (this.unloaded) {
			return;
		}
		this.fileTreeColoring = new FileTreeColoringModule(this);
		this.fileTreeColoring.register();
		this.autoFolderRename = new AutoNoteFolderNRenameModule(this);
		this.autoFolderRename.register();

		new SlashCommandSuggest(this).register();
		new TemplateCommandSuggest(this).register();
		new VariableParserModule(this).register();
		new MagicWikilinkModule(this).register();
		new CodeExecutorModule(this).register();

		this.homepage = new HomepageModule(this);
		this.homepage.register();

		this.translate = new TranslateModule(this);
		this.translate.register();

		new TextFormatModule(this).register();

		// Desktop-only modules are automatically disabled on mobile (iOS/Android).
		if (Platform.isDesktopApp) {
			// Register Assistant Dot host first so mode modules can attach to it.
			this.assistantDot = new AssistantDotModule(this);
			this.assistantDot.register();

			this.instaNote = new InstaNoteModule(this);
			this.instaNote.register();

			this.transcribe = new TranscribeModule(this);
			this.transcribe.register();

			this.encryptModule = PerNoteEncryptModule.getInstance(this);
			void this.encryptModule.register().catch((err) => {
				console.error("[WOP] Failed to register perNoteEncrypt module:", err);
			});
		}

		// Add plugin settings UI for triggers and command lists.
		this.addSettingTab(new WopSettingTab(this.app, this));
	}

	onunload() {
		this.unloaded = true;
		try {
			this.translate?.destroy();
		} catch (err) {
			console.error("[WOP] Failed to destroy translate module:", err);
		}
		try {
			this.homepage?.destroy();
		} catch (err) {
			console.error("[WOP] Failed to destroy homepage module:", err);
		}
		try {
			this.transcribe?.destroy();
		} catch (err) {
			console.error("[WOP] Failed to destroy transcribe module:", err);
		}
		try {
			this.instaNote?.destroy();
		} catch (err) {
			console.error("[WOP] Failed to destroy instaNote module:", err);
		}
		try {
			this.assistantDot?.destroy();
		} catch (err) {
			console.error("[WOP] Failed to destroy assistantDot module:", err);
		}
		try {
			this.fileTreeColoring?.destroy();
		} catch (err) {
			console.error("[WOP] Failed to destroy fileTreeColoring module:", err);
		}
		try {
			this.autoFolderRename?.destroy();
		} catch (err) {
			console.error("[WOP] Failed to destroy autoFolderRename module:", err);
		}
		try {
			this.encryptModule?.destroy();
		} catch (err) {
			console.error("[WOP] Failed to destroy perNoteEncrypt module:", err);
		}
	}

	async loadSettings() {
		this.settings = normalizeSettings(await this.loadData());
	}

	async saveSettings() {
		const snapshot = JSON.parse(JSON.stringify(this.settings)) as MyPluginSettings;
		const save = this.saveQueue.catch(() => undefined).then(() => this.saveData(snapshot));
		this.saveQueue = save;
		await save;
	}
}
