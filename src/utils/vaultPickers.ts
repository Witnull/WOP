import { App, FuzzySuggestModal, Notice, Setting, TFile, TFolder, normalizePath } from "obsidian";
import { getElectronRemote } from "../modules/assistantDot/assistantDot";

interface ElectronDialogLike {
    showOpenDialog: (options: {
        title?: string;
        properties?: string[];
        filters?: Array<{ name: string; extensions: string[] }>;
    }) => Promise<{ canceled: boolean; filePaths: string[] }>;
}

/**
 * Native Obsidian FuzzySuggestModal for selecting an existing vault folder (or vault root).
 */
export class VaultFolderSuggestModal extends FuzzySuggestModal<string> {
    private readonly folderPaths: string[];
    private readonly onChoose: (folderPath: string) => void;

    constructor(app: App, onChoose: (folderPath: string) => void) {
        super(app);
        this.onChoose = onChoose;
        this.setPlaceholder("Select a vault folder...");

        const folders = app.vault
            .getAllLoadedFiles()
            .filter((f): f is TFolder => f instanceof TFolder)
            .map((f) => (f.isRoot() || f.path === "/" ? "" : normalizePath(f.path)))
            .sort((a, b) => a.localeCompare(b));

        this.folderPaths = Array.from(new Set(["", ...folders]));
    }

    getItems(): string[] {
        return this.folderPaths;
    }

    getItemText(item: string): string {
        return item === "" ? "(Vault root)" : item;
    }

    onChooseItem(item: string): void {
        this.onChoose(item);
    }
}

/**
 * Native Obsidian FuzzySuggestModal for selecting an existing Markdown note in the vault.
 */
export class VaultNoteSuggestModal extends FuzzySuggestModal<TFile> {
    private readonly notes: TFile[];
    private readonly onChoose: (file: TFile) => void;

    constructor(app: App, onChoose: (file: TFile) => void) {
        super(app);
        this.onChoose = onChoose;
        this.setPlaceholder("Select a vault note...");
        this.notes = app.vault.getMarkdownFiles().sort((a, b) => a.path.localeCompare(b.path));
    }

    getItems(): TFile[] {
        return this.notes;
    }

    getItemText(item: TFile): string {
        return item.path;
    }

    onChooseItem(item: TFile): void {
        this.onChoose(item);
    }
}

/**
 * Renders a read-only selected folder badge + Select / Clear buttons using VaultFolderSuggestModal.
 */
export function addVaultFolderPickerSetting(
    containerEl: HTMLElement,
    app: App,
    options: {
        name: string;
        desc: string;
        value: string;
        onSelect: (folderPath: string) => Promise<void>;
    },
): Setting {
    const setting = new Setting(containerEl).setName(options.name).setDesc(options.desc);

    const badge = setting.controlEl.createSpan({
        cls: "wop-picker-value",
        text: options.value || "(Vault root)",
    });

    setting.addButton((btn) =>
        btn.setButtonText("Select folder").onClick(() => {
            new VaultFolderSuggestModal(app, (chosen) => {
                badge.setText(chosen || "(Vault root)");
                void options.onSelect(chosen);
            }).open();
        }),
    );

    setting.addExtraButton((btn) =>
        btn
            .setIcon("x")
            .setTooltip("Reset to vault root")
            .onClick(() => {
                badge.setText("(Vault root)");
                void options.onSelect("");
            }),
    );

    return setting;
}

/**
 * Renders a read-only selected note badge + Select / Clear buttons using VaultNoteSuggestModal.
 */
export function addVaultNotePickerSetting(
    containerEl: HTMLElement,
    app: App,
    options: {
        name: string;
        desc: string;
        value: string;
        onSelect: (notePath: string) => Promise<void>;
    },
): Setting {
    const setting = new Setting(containerEl).setName(options.name).setDesc(options.desc);

    const badge = setting.controlEl.createSpan({
        cls: "wop-picker-value",
        text: options.value || "(None)",
    });

    setting.addButton((btn) =>
        btn.setButtonText("Select note").onClick(() => {
            new VaultNoteSuggestModal(app, (file) => {
                badge.setText(file.path);
                void options.onSelect(file.path);
            }).open();
        }),
    );

    setting.addExtraButton((btn) =>
        btn
            .setIcon("x")
            .setTooltip("Clear selection")
            .onClick(() => {
                badge.setText("(None)");
                void options.onSelect("");
            }),
    );

    return setting;
}

/**
 * Opens the native OS file picker via Electron dialog so users can pick executables/models without typing paths.
 */
export async function browseLocalFile(options: {
    title: string;
    filters?: Array<{ name: string; extensions: string[] }>;
}): Promise<string | null> {
    const remote = getElectronRemote(window) as ({ dialog?: ElectronDialogLike } | null);
    const dialog = remote?.dialog;
    if (!dialog?.showOpenDialog) {
        new Notice("Native file browser is unavailable in this environment.");
        return null;
    }

    const result = await dialog.showOpenDialog({
        title: options.title,
        properties: ["openFile"],
        filters: options.filters,
    });

    if (result.canceled || !result.filePaths?.[0]) {
        return null;
    }
    return result.filePaths[0];
}
