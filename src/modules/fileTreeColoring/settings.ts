import { App, Notice, Setting, TFolder, normalizePath } from "obsidian";
import { applyColorOpacity, generateRandomFolderColor } from "./fileTreeColoring";
import type { FileTreeColoringModule } from "./fileTreeColoring";

interface FileTreeColoringSettingsPluginApi {
    app: App;
    settings: {
        fileTreeColoring: FileTreeColorSettings;
    };
    saveSettings: () => Promise<void>;
    fileTreeColoring: FileTreeColoringModule;
}

export interface FileTreeGradientSettings {
    backgroundStart: string;
    backgroundEnd: string;
    textColor: string;
}

export interface FileTreeColorSettings {
    enabled: boolean;
    folder: FileTreeGradientSettings;
    note: FileTreeGradientSettings;
    textColor: string;
    backgroundOpacity: number;
    folderSeeds: Record<string, string>;
    folderColors: Record<string, string>;
    folderTextColors: Record<string, string>;
}

const DEFAULT_FOLDER_SETTINGS: FileTreeGradientSettings = {
    backgroundStart: "#0f766e",
    backgroundEnd: "#14b8a6",
    textColor: "#f8fafc",
};

const DEFAULT_NOTE_SETTINGS: FileTreeGradientSettings = {
    backgroundStart: "#1d4ed8",
    backgroundEnd: "#38bdf8",
    textColor: "#f8fafc",
};

export const DEFAULT_FILE_TREE_COLOR_SETTINGS: FileTreeColorSettings = {
    enabled: true,
    folder: DEFAULT_FOLDER_SETTINGS,
    note: DEFAULT_NOTE_SETTINGS,
    textColor: "#f8fafc",
    backgroundOpacity: 0.72,
    folderSeeds: {},
    folderColors: {},
    folderTextColors: {},
};

const SAVE_DEBOUNCE_MS = 300;

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function normalizeColor(value: unknown, fallback: string): string {
    const text = String(value ?? "").trim();
    return text.length > 0 ? text : fallback;
}

function normalizeOpacity(value: unknown, fallback: number): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
        return fallback;
    }
    return clamp(parsed, 0.05, 1);
}

function normalizeGradientSettings(
    data: Partial<FileTreeGradientSettings> | null | undefined,
    fallback: FileTreeGradientSettings,
): FileTreeGradientSettings {
    return {
        backgroundStart: normalizeColor(data?.backgroundStart, fallback.backgroundStart),
        backgroundEnd: normalizeColor(data?.backgroundEnd, fallback.backgroundEnd),
        textColor: normalizeColor(data?.textColor, fallback.textColor),
    };
}

function normalizeStringMap(value: unknown): Record<string, string> {
    if (!value || typeof value !== "object") {
        return {};
    }

    return Object.entries(value as Record<string, unknown>).reduce<Record<string, string>>(
        (accumulator, [key, rawValue]) => {
            const normalizedKey = String(key ?? "").trim();
            const normalizedValue = String(rawValue ?? "").trim();

            if (!normalizedKey || !normalizedValue) {
                return accumulator;
            }

            accumulator[normalizedKey] = normalizedValue;
            return accumulator;
        },
        {},
    );
}

export function normalizeFileTreeColorSettings(
    data: Partial<FileTreeColorSettings> | null | undefined,
): FileTreeColorSettings {
    return {
        enabled:
            typeof data?.enabled === "boolean"
                ? data.enabled
                : DEFAULT_FILE_TREE_COLOR_SETTINGS.enabled,
        folder: normalizeGradientSettings(data?.folder, DEFAULT_FOLDER_SETTINGS),
        note: normalizeGradientSettings(data?.note, DEFAULT_NOTE_SETTINGS),
        textColor: normalizeColor(data?.textColor, DEFAULT_FILE_TREE_COLOR_SETTINGS.textColor),
        backgroundOpacity: normalizeOpacity(
            data?.backgroundOpacity,
            DEFAULT_FILE_TREE_COLOR_SETTINGS.backgroundOpacity,
        ),
        folderSeeds: normalizeStringMap(data?.folderSeeds),
        folderColors: normalizeStringMap(data?.folderColors),
        folderTextColors: normalizeStringMap(data?.folderTextColors),
    };
}

export class FileTreeColorSettingsRenderer {
    private saveTimer: number | null = null;

    constructor(private readonly plugin: FileTreeColoringSettingsPluginApi) {}

    render(containerEl: HTMLElement, onStatusChange?: () => void): void {
        containerEl.empty();
        this.plugin.fileTreeColoring.initializeMissingTopLevelColors();

        const panel = containerEl.createDiv({ cls: "wop-filetree-panel" });
        const textPickers = new Map<string, { setValue: (hex: string) => unknown }>();

        this.renderGeneralSettings(panel, textPickers, onStatusChange);
        this.renderFolderColors(panel, textPickers);
    }

    private renderGeneralSettings(
        panel: HTMLElement,
        textPickers: Map<string, { setValue: (hex: string) => unknown }>,
        onStatusChange?: () => void,
    ): void {
        new Setting(panel).setName("File tree coloring").setHeading();

        new Setting(panel)
            .setName("Enable coloring")
            .setDesc("Apply fixed per-folder colors to folders and notes in the file explorer.")
            .addToggle((toggle) => {
                toggle.setValue(this.plugin.settings.fileTreeColoring.enabled).onChange(async (value) => {
                    this.plugin.settings.fileTreeColoring.enabled = value;
                    if (value) {
                        this.plugin.fileTreeColoring.initializeMissingTopLevelColors();
                    }
                    await this.saveAndRefresh();
                    onStatusChange?.();
                });
            });

        new Setting(panel)
            .setName("Default text color")
            .setDesc("Fallback text color for folders that do not have a custom per-folder text color.")
            .addColorPicker((picker) => {
                picker.setValue(this.plugin.settings.fileTreeColoring.textColor).onChange((value) => {
                    this.plugin.settings.fileTreeColoring.textColor = value;
                    this.updateLivePreviews(panel, textPickers);
                    this.debouncedSaveAndReapply();
                });
            });

        new Setting(panel)
            .setName("Background opacity")
            .setDesc("Control folder and file background transparency.")
            .addSlider((slider) => {
                slider
                    .setLimits(0.1, 1, 0.05)
                    .setDynamicTooltip()
                    .setValue(this.plugin.settings.fileTreeColoring.backgroundOpacity)
                    .onChange((value) => {
                        this.plugin.settings.fileTreeColoring.backgroundOpacity = Number(value.toFixed(2));
                        this.updateLivePreviews(panel, textPickers);
                        this.debouncedSaveAndReapply();
                    });
            });
    }

    private renderFolderColors(
        panel: HTMLElement,
        textPickers: Map<string, { setValue: (hex: string) => unknown }>,
    ): void {
        new Setting(panel)
            .setName("Top-level folders")
            .setDesc("Colors are randomized once on initial setup and stay fixed. Pick custom background and text colors per folder.")
            .setHeading();

        const folders = this.plugin.app.vault
            .getRoot()
            .children.filter((child): child is TFolder => child instanceof TFolder)
            .sort((a, b) => a.name.localeCompare(b.name));

        if (folders.length === 0) {
            panel.createEl("p", { text: "No top-level folders found." });
            return;
        }

        const cfg = this.plugin.settings.fileTreeColoring;

        folders.forEach((folder) => {
            const key = normalizePath(folder.path);
            const bgColor = this.plugin.fileTreeColoring.getMainFolderColor(key);
            const customText = cfg.folderTextColors[key];
            const effectiveText = customText || cfg.textColor;

            const setting = new Setting(panel).setName(folder.name);

            // Live preview chip right inside Settings so user sees exact contrast immediately.
            const previewEl = setting.descEl.createSpan({
                cls: "wop-filetree-live-preview",
                text: `${folder.name} / note.md`,
            });
            previewEl.dataset.folderKey = key;
            previewEl.dataset.folderBg = bgColor;
            previewEl.style.background = applyColorOpacity(bgColor, cfg.backgroundOpacity);
            previewEl.style.color = effectiveText;

            const bgLabel = setting.controlEl.createSpan({ cls: "wop-picker-label", text: "BG" });
            bgLabel.title = "Folder background color";

            let bgPickerRef: { setValue: (hex: string) => unknown } | null = null;
            setting.addColorPicker((picker) => {
                bgPickerRef = picker;
                picker.setValue(bgColor).onChange((value) => {
                    cfg.folderColors[key] = value;
                    previewEl.dataset.folderBg = value;
                    previewEl.style.background = applyColorOpacity(value, cfg.backgroundOpacity);
                    this.debouncedSaveAndReapply();
                });
            });

            const textLabel = setting.controlEl.createSpan({ cls: "wop-picker-label", text: "Text" });
            textLabel.title = "Per-folder text color";

            let textPickerRef: { setValue: (hex: string) => unknown } | null = null;
            setting.addColorPicker((picker) => {
                textPickerRef = picker;
                textPickers.set(key, picker);
                picker.setValue(effectiveText).onChange((value) => {
                    cfg.folderTextColors[key] = value;
                    previewEl.style.color = value;
                    this.debouncedSaveAndReapply();
                });
            });

            setting.addExtraButton((btn) =>
                btn
                    .setIcon("dices")
                    .setTooltip("Suggest a random background color")
                    .onClick(async () => {
                        const nextColor = generateRandomFolderColor();
                        cfg.folderColors[key] = nextColor;
                        bgPickerRef?.setValue(nextColor);
                        previewEl.dataset.folderBg = nextColor;
                        previewEl.style.background = applyColorOpacity(nextColor, cfg.backgroundOpacity);
                        await this.saveAndReapply();
                    }),
            );

            setting.addExtraButton((btn) =>
                btn
                    .setIcon("rotate-ccw")
                    .setTooltip("Reset per-folder text color to default")
                    .onClick(async () => {
                        delete cfg.folderTextColors[key];
                        textPickerRef?.setValue(cfg.textColor);
                        previewEl.style.color = cfg.textColor;
                        await this.saveAndReapply();
                        new Notice(`Reset text color for ${folder.name} to default.`);
                    }),
            );
        });
    }

    private updateLivePreviews(
        panel: HTMLElement,
        textPickers?: Map<string, { setValue: (hex: string) => unknown }>,
    ): void {
        const cfg = this.plugin.settings.fileTreeColoring;
        const opacity = cfg.backgroundOpacity;
        panel.querySelectorAll<HTMLElement>(".wop-filetree-live-preview").forEach((el) => {
            const bg = el.dataset.folderBg;
            if (bg) {
                el.style.background = applyColorOpacity(bg, opacity);
            }
            const folderKey = el.dataset.folderKey;
            if (folderKey) {
                const customText = cfg.folderTextColors[folderKey];
                const effectiveText = customText || cfg.textColor;
                el.style.color = effectiveText;
                if (!customText) {
                    textPickers?.get(folderKey)?.setValue(effectiveText);
                }
            }
        });
    }

    private debouncedSaveAndReapply(): void {
        this.plugin.fileTreeColoring.reapplyStyles();
        if (this.saveTimer !== null) {
            window.clearTimeout(this.saveTimer);
        }
        this.saveTimer = window.setTimeout(() => {
            this.saveTimer = null;
            void this.plugin.saveSettings();
        }, SAVE_DEBOUNCE_MS);
    }

    private async saveAndReapply(): Promise<void> {
        if (this.saveTimer !== null) {
            window.clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
        await this.plugin.saveSettings();
        this.plugin.fileTreeColoring.reapplyStyles();
    }

    private async saveAndRefresh(): Promise<void> {
        if (this.saveTimer !== null) {
            window.clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
        await this.plugin.saveSettings();
        this.plugin.fileTreeColoring.refresh();
    }
}
