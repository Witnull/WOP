import {
    App,
    FuzzySuggestModal,
    Notice,
    SearchResult,
    Setting,
    SuggestModal,
    TFile,
    TFolder,
    normalizePath,
    prepareFuzzySearch,
    renderMatches,
} from "obsidian";
import { getElectronRemote } from "../modules/assistantDot/assistantDot";

interface ElectronDialogLike {
    showOpenDialog: (options: {
        title?: string;
        properties?: string[];
        filters?: Array<{ name: string; extensions: string[] }>;
    }) => Promise<{ canceled: boolean; filePaths: string[] }>;
}

interface FolderOption {
    path: string;
    isCreate: boolean;
    match?: SearchResult;
}

function sanitizeNewFolderPath(raw: string): string {
    const cleaned = raw
        .trim()
        .replace(/\\/g, "/")
        .replace(/[:*?"<>|]+/g, "")
        .replace(/^\/+|\/+$/g, "");
    return cleaned ? normalizePath(cleaned) : "";
}

async function ensureFolderCreated(app: App, folderPath: string): Promise<boolean> {
    if (!folderPath) {
        return true;
    }

    const segments = folderPath.split("/").filter(Boolean);
    let current = "";
    for (const seg of segments) {
        current = current ? `${current}/${seg}` : seg;
        const existing = app.vault.getAbstractFileByPath(current);
        if (!existing) {
            await app.vault.createFolder(current);
        } else if (!(existing instanceof TFolder)) {
            new Notice(`Cannot create folder '${folderPath}' because '${current}' is a file.`);
            return false;
        }
    }
    return true;
}

/**
 * Native Obsidian SuggestModal for selecting an existing vault folder (or creating a new one inline).
 */
export class VaultFolderSuggestModal extends SuggestModal<FolderOption> {
    private readonly folderPaths: string[];
    private readonly folderSet: Set<string>;
    private readonly onChoose: (folderPath: string) => void;

    constructor(app: App, onChoose: (folderPath: string) => void) {
        super(app);
        this.onChoose = onChoose;
        this.setPlaceholder("Select a vault folder or type a new path to create...");

        const folders = app.vault
            .getAllLoadedFiles()
            .filter((f): f is TFolder => f instanceof TFolder)
            .map((f) => (f.isRoot() || f.path === "/" ? "" : normalizePath(f.path)))
            .sort((a, b) => a.localeCompare(b));

        this.folderPaths = Array.from(new Set(["", ...folders]));
        this.folderSet = new Set(this.folderPaths.map((p) => p.toLowerCase()));
    }

    getSuggestions(query: string): FolderOption[] {
        const trimmed = query.trim();
        if (!trimmed) {
            return this.folderPaths.map((path) => ({ path, isCreate: false }));
        }

        const fuzzy = prepareFuzzySearch(trimmed);
        const matches: FolderOption[] = [];

        for (const path of this.folderPaths) {
            const label = path === "" ? "(Vault root)" : path;
            const match = fuzzy(label);
            if (match) {
                matches.push({ path, isCreate: false, match });
            }
        }

        matches.sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0));

        const candidatePath = sanitizeNewFolderPath(trimmed);
        if (candidatePath && !this.folderSet.has(candidatePath.toLowerCase())) {
            matches.push({ path: candidatePath, isCreate: true });
        }

        return matches;
    }

    renderSuggestion(item: FolderOption, el: HTMLElement): void {
        if (item.isCreate) {
            el.createEl("div", {
                cls: "suggestion-title",
                text: `+ Create folder "${item.path}"`,
            });
            el.createEl("div", {
                cls: "suggestion-description",
                text: "Creates this folder in your vault and selects it",
            });
            return;
        }

        const label = item.path === "" ? "(Vault root)" : item.path;
        const titleEl = el.createEl("div", { cls: "suggestion-title" });
        if (item.match) {
            renderMatches(titleEl, label, item.match.matches);
        } else {
            titleEl.setText(label);
        }
    }

    onChooseSuggestion(item: FolderOption): void {
        if (!item.isCreate) {
            this.onChoose(item.path);
            return;
        }

        void (async () => {
            try {
                const created = await ensureFolderCreated(this.app, item.path);
                if (created) {
                    new Notice(`Created folder '${item.path}'.`);
                    this.onChoose(item.path);
                }
            } catch (err) {
                new Notice(`Failed to create folder: ${err instanceof Error ? err.message : String(err)}`);
            }
        })();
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
