import { App, Notice, Setting } from "obsidian";

export interface TextFormatSettings {
    enabled: boolean;
    specialDelimiters: string[];
    spaceReplacements: string[];
}

export const DEFAULT_TEXT_FORMAT_SETTINGS: TextFormatSettings = {
    enabled: true,
    specialDelimiters: [",", ".", ";", "|"],
    spaceReplacements: [",", ".", ";", "|"],
};

interface TextFormatSettingsPluginApi {
    app: App;
    settings: {
        textFormat: TextFormatSettings;
    };
    saveSettings: () => Promise<void>;
}

function normalizeTokenList(raw: unknown, fallback: string[]): string[] {
    if (!Array.isArray(raw)) {
        return [...fallback];
    }
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item !== "string") {
            continue;
        }
        if (item.length === 0 || seen.has(item)) {
            continue;
        }
        seen.add(item);
        out.push(item);
    }
    return out;
}

export function normalizeTextFormatSettings(
    data: Partial<TextFormatSettings> | null | undefined,
): TextFormatSettings {
    return {
        enabled: data?.enabled ?? DEFAULT_TEXT_FORMAT_SETTINGS.enabled,
        specialDelimiters: normalizeTokenList(
            data?.specialDelimiters,
            DEFAULT_TEXT_FORMAT_SETTINGS.specialDelimiters,
        ),
        spaceReplacements: normalizeTokenList(
            data?.spaceReplacements,
            DEFAULT_TEXT_FORMAT_SETTINGS.spaceReplacements,
        ),
    };
}

export function formatTokenLabel(token: string): string {
    if (token === " ") return "Space ( )";
    if (token === "\t") return "Tab (\\t)";
    if (token === "\n") return "Newline (\\n)";
    if (token === ",") return "Comma (,)";
    if (token === ".") return "Period (.)";
    if (token === ";") return "Semicolon (;)";
    if (token === "|") return "Pipe (|)";
    return token;
}

export class TextFormatSettingsRenderer {
    private readonly plugin: TextFormatSettingsPluginApi;

    constructor(plugin: TextFormatSettingsPluginApi) {
        this.plugin = plugin;
    }

    private renderTokenListSection(
        containerEl: HTMLElement,
        options: {
            title: string;
            desc: string;
            tokens: string[];
            placeholder: string;
            onSave: (next: string[]) => Promise<void>;
            rerender: () => void;
        },
    ): void {
        let inputValue = "";
        new Setting(containerEl)
            .setName(options.title)
            .setDesc(options.desc)
            .addText((text) =>
                text
                    .setPlaceholder(options.placeholder)
                    .onChange((val) => {
                        inputValue = val;
                    }),
            )
            .addButton((btn) =>
                btn.setButtonText("Add").onClick(async () => {
                    const token = inputValue;
                    if (!token) {
                        new Notice("Enter a separator or character to add.");
                        return;
                    }
                    if (options.tokens.includes(token)) {
                        new Notice(`"${formatTokenLabel(token)}" is already in the list.`);
                        return;
                    }
                    await options.onSave([...options.tokens, token]);
                    options.rerender();
                }),
            );

        const listEl = containerEl.createDiv({ cls: "wop-tf-token-list" });
        if (options.tokens.length === 0) {
            listEl.createSpan({
                cls: "wop-tf-token-empty",
                text: "No custom choices configured.",
            });
            return;
        }

        for (const token of options.tokens) {
            const chip = listEl.createDiv({ cls: "wop-tf-token-chip" });
            chip.createSpan({ cls: "wop-tf-token-label", text: formatTokenLabel(token) });
            const removeBtn = chip.createEl("button", {
                cls: "wop-tf-token-remove",
                text: "×",
                attr: { type: "button", title: `Remove ${formatTokenLabel(token)}` },
            });
            removeBtn.addEventListener("click", () => {
                void options
                    .onSave(options.tokens.filter((item) => item !== token))
                    .then(() => options.rerender());
            });
        }
    }

    render(containerEl: HTMLElement, rerender: () => void): void {
        const cfg = this.plugin.settings.textFormat;

        new Setting(containerEl)
            .setName("Enable text format")
            .setDesc("Add text formatting and alignment actions to the editor right-click menu.")
            .addToggle((toggle) =>
                toggle.setValue(cfg.enabled).onChange(async (value) => {
                    cfg.enabled = value;
                    await this.plugin.saveSettings();
                    rerender();
                }),
            );

        this.renderTokenListSection(containerEl, {
            title: "Special character (/n, /t) replacement choices",
            desc: "Choices shown when replacing newlines and tabs (Space is always included).",
            tokens: cfg.specialDelimiters,
            placeholder: "e.g. , or ->",
            onSave: async (next) => {
                cfg.specialDelimiters = next;
                await this.plugin.saveSettings();
            },
            rerender,
        });

        this.renderTokenListSection(containerEl, {
            title: "Space replacement choices",
            desc: "Choices shown when replacing spaces in selected text.",
            tokens: cfg.spaceReplacements,
            placeholder: "e.g. _ or -",
            onSave: async (next) => {
                cfg.spaceReplacements = next;
                await this.plugin.saveSettings();
            },
            rerender,
        });
    }
}
