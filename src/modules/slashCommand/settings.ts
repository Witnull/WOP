import { Notice, Setting } from "obsidian";
import slashSeedData from "./data.json";
import { uniqueIds as makeUniqueIds } from "../../utils/settings";

interface SlashSettingsPluginApi {
    settings: {
        slash: SlashModuleSettings;
    };
    saveSettings: () => Promise<void>;
}

export interface SlashCommandConfig {
    id: string;
    command: string;
    alias: string;
    value: string;
    enabled: boolean;
}

export interface TriggerGroupConfig {
    id: string;
    trigger: string;
    enabled: boolean;
    commands: SlashCommandConfig[];
}

export interface SlashModuleSettings {
    enabled: boolean;
    triggerGroups: TriggerGroupConfig[];
}

interface SlashSeedCommand {
    command: string;
    alias: string | null;
    value: string;
}

interface SlashSeedData {
    hotKey: string;
    commands: Record<string, SlashSeedCommand>;
}

const seed = slashSeedData as SlashSeedData;
const FALLBACK_TRIGGERS = [">", "@", ":", ";", "+", "~", "$"];

function toSafeId(value: string, fallback: string): string {
    const id = value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
    return id || fallback;
}


function readFileAsText(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
        reader.readAsText(file);
    });
}

function toSeedDataFromGroup(group: TriggerGroupConfig): SlashSeedData {
    const commands = group.commands.reduce<Record<string, SlashSeedCommand>>((acc, command, index) => {
        const key = toSafeId(command.command || command.id, `command-${index + 1}`);
        acc[key] = {
            command: command.command,
            alias: command.alias?.trim() ? command.alias : null,
            value: command.value,
        };
        return acc;
    }, {});

    return {
        hotKey: group.trigger,
        commands,
    };
}

export function buildDefaultSlashCommands(data: SlashSeedData): SlashCommandConfig[] {
    const entries = Object.values(data.commands);

    return entries.map((entry, index) => {
        const command = entry.command?.trim() || `command-${index + 1}`;
        return {
            id: toSafeId(command, `cmd-${index + 1}`),
            command,
            alias: entry.alias?.trim() ?? "",
            value: entry.value ?? "",
            enabled: true,
        };
    });
}

export const DEFAULT_SLASH_SETTINGS: SlashModuleSettings = {
    enabled: true,
    triggerGroups: [
        {
            id: "slash",
            trigger: seed.hotKey?.slice(0, 1) || "/",
            enabled: true,
            commands: buildDefaultSlashCommands(seed),
        },
    ],
};

export function normalizeSlashSettings(data: Partial<SlashModuleSettings> | null | undefined): SlashModuleSettings {
    const sourceGroups = data?.triggerGroups ?? DEFAULT_SLASH_SETTINGS.triggerGroups;
    const merged: SlashModuleSettings = {
        enabled: data?.enabled ?? DEFAULT_SLASH_SETTINGS.enabled,
        triggerGroups: sourceGroups.map((group, groupIndex) => ({
            id: group.id || `group-${groupIndex + 1}`,
            trigger: (group.trigger ?? "/").slice(0, 1) || "/",
            enabled: group.enabled ?? true,
            commands: (group.commands ?? []).map((command, commandIndex) => ({
                id: command.id || `cmd-${groupIndex + 1}-${commandIndex + 1}`,
                command: command.command || "",
                alias: command.alias || "",
                value: command.value || "",
                enabled: command.enabled ?? true
            }))
        }))
    };

    const groupIds = makeUniqueIds(merged.triggerGroups.map((group) => group.id), "group");
    merged.triggerGroups.forEach((group, groupIndex) => {
        group.id = groupIds[groupIndex] ?? `group-${groupIndex + 1}`;
        const commandIds = makeUniqueIds(group.commands.map((command) => command.id), `${group.id}-cmd`);
        group.commands.forEach((command, commandIndex) => {
            command.id = commandIds[commandIndex] ?? `${group.id}-cmd-${commandIndex + 1}`;
        });
    });

    return merged;
}

export class SlashModuleSettingsRenderer {
    private readonly plugin: SlashSettingsPluginApi;
    private activeGroupId: string | null = null;

    constructor(plugin: SlashSettingsPluginApi) {
        this.plugin = plugin;
    }

    render(containerEl: HTMLElement, refresh: () => void): void {
        new Setting(containerEl)
            .setName("Enable slash command suggestions")
            .setDesc("Turn slash command suggestions on or off.")
            .addToggle((toggle) =>
                toggle.setValue(this.plugin.settings.slash.enabled).onChange(async (value) => {
                    this.plugin.settings.slash.enabled = value;
                    await this.plugin.saveSettings();
                }),
            );

        new Setting(containerEl).setName("Trigger groups").setHeading();

        new Setting(containerEl)
            .setName("Add trigger group")
            .setDesc("Create another command list per trigger character, for example '>'.")
            .addButton((button) =>
                button.setButtonText("+ Add group").onClick(async () => {
                    const usedTriggers = new Set(
                        this.plugin.settings.slash.triggerGroups.map((g) => g.trigger),
                    );
                    const nextTrigger =
                        FALLBACK_TRIGGERS.find((ch) => !usedTriggers.has(ch)) ?? ">";
                    const nextNumber = this.plugin.settings.slash.triggerGroups.length + 1;
                    const nextId = `group-${Date.now().toString(36)}-${nextNumber}`;
                    this.plugin.settings.slash.triggerGroups.push({
                        id: nextId,
                        trigger: nextTrigger,
                        enabled: false,
                        commands: [
                            {
                                id: `${nextId}-cmd-1`,
                                command: "new-command",
                                alias: "",
                                value: "",
                                enabled: false,
                            },
                        ],
                    });
                    this.plugin.settings.slash = normalizeSlashSettings(this.plugin.settings.slash);
                    const lastGroup =
                        this.plugin.settings.slash.triggerGroups[
                            this.plugin.settings.slash.triggerGroups.length - 1
                        ];
                    this.activeGroupId = lastGroup?.id ?? null;
                    await this.plugin.saveSettings();
                    refresh();
                }),
            );

        if (this.plugin.settings.slash.triggerGroups.length === 0) {
            return;
        }

        const hasActiveGroup = this.plugin.settings.slash.triggerGroups.some((group) => group.id === this.activeGroupId);
        if (!hasActiveGroup) {
            this.activeGroupId = this.plugin.settings.slash.triggerGroups[0]?.id ?? null;
        }

        const tabsEl = containerEl.createDiv({ cls: "wop-group-tabs" });
        this.plugin.settings.slash.triggerGroups.forEach((group, groupIndex) => {
            const label = `${group.trigger} Group ${groupIndex + 1}`;
            const tabButton = tabsEl.createEl("button", {
                text: label,
                cls: "wop-group-tab",
            });
            if (group.id === this.activeGroupId) {
                tabButton.addClass("is-active");
            }
            tabButton.addEventListener("click", () => {
                this.activeGroupId = group.id;
                refresh();
            });
        });

        this.renderTriggerGroup(containerEl, this.activeGroupId, refresh);
    }

    private renderTriggerGroup(containerEl: HTMLElement, groupId: string | null, refresh: () => void): void {
        if (!groupId) {
            return;
        }

        const group = this.plugin.settings.slash.triggerGroups.find((entry) => entry.id === groupId);
        if (!group) {
            return;
        }

        const groupIndex = this.plugin.settings.slash.triggerGroups.findIndex((entry) => entry.id === groupId);
        const panelEl = containerEl.createDiv({ cls: "wop-group-panel" });
        new Setting(panelEl).setName(`Group ${groupIndex + 1}: ${group.trigger}`).setHeading();

        new Setting(panelEl)
            .setName("Trigger")
            .setDesc("One character that opens this command list.")
            .addText((text) => {
                text.inputEl.addClass("wop-responsive-input");
                text.setPlaceholder("/").setValue(group.trigger).onChange(async (value) => {
                    if (!value) {
                        return;
                    }
                    const trigger = value.slice(0, 1);
                    if (value.length > 1) {
                        text.setValue(trigger);
                        new Notice("Trigger must be exactly 1 character.");
                    }

                    const isTriggerUsed = this.plugin.settings.slash.triggerGroups.some(
                        (entry) => entry.id !== group.id && entry.trigger === trigger,
                    );
                    if (isTriggerUsed) {
                        new Notice(`Trigger '${trigger}' is already used by another group.`);
                        text.setValue(group.trigger);
                        return;
                    }

                    group.trigger = trigger;
                    this.plugin.settings.slash = normalizeSlashSettings(this.plugin.settings.slash);
                    await this.plugin.saveSettings();
                });
                text.inputEl.addEventListener("blur", () => {
                    if (!text.getValue().trim()) {
                        text.setValue(group.trigger);
                    }
                    refresh();
                });
                return text;
            })
            .addToggle((toggle) =>
                toggle
                    .setTooltip("Enable this trigger group")
                    .setValue(group.enabled)
                    .onChange(async (value) => {
                        group.enabled = value;
                        await this.plugin.saveSettings();
                    }),
            )
            .addExtraButton((button) =>
                button.setIcon("trash").setTooltip("Delete group").onClick(async () => {
                    this.plugin.settings.slash.triggerGroups = this.plugin.settings.slash.triggerGroups.filter(
                        (entry) => entry.id !== group.id,
                    );
                    this.plugin.settings.slash = normalizeSlashSettings(this.plugin.settings.slash);
                    this.activeGroupId = this.plugin.settings.slash.triggerGroups[0]?.id ?? null;
                    await this.plugin.saveSettings();
                    refresh();
                }),
            );

        new Setting(panelEl)
            .setName("Commands")
            .setDesc("Manage commands in this trigger group.")
            .addButton((button) =>
                button.setButtonText("+ Add cmd").setCta().onClick(async () => {
                    const nextNumber = group.commands.length + 1;
                    group.commands.push({
                        id: `${group.id}-cmd-${Date.now().toString(36)}-${nextNumber}`,
                        command: `command-${nextNumber}`,
                        alias: "",
                        value: "",
                        enabled: true,
                    });
                    this.plugin.settings.slash = normalizeSlashSettings(this.plugin.settings.slash);
                    await this.plugin.saveSettings();
                    refresh();
                }),
            );

        group.commands.forEach((command) => {
            new Setting(panelEl)
                .addToggle((toggle) =>
                    toggle.setValue(command.enabled).setTooltip("Enable command").onChange(async (value) => {
                        command.enabled = value;
                        await this.plugin.saveSettings();
                    }),
                )
                .addText((text) => {
                    text.inputEl.addClass("wop-responsive-input");
                    return text.setPlaceholder("command").setValue(command.command).onChange(async (value) => {
                        command.command = value.trim();
                        await this.plugin.saveSettings();
                    });
                })
                .addText((text) => {
                    text.inputEl.addClass("wop-responsive-input");
                    return text.setPlaceholder("alias").setValue(command.alias).onChange(async (value) => {
                        command.alias = value.trim();
                        await this.plugin.saveSettings();
                    });
                })
                .addTextArea((text) => {
                    text.inputEl.addClass("wop-responsive-textarea");
                    text.inputEl.rows = 2;
                    return text
                        .setPlaceholder("inserted value (multiline supported)")
                        .setValue(command.value)
                        .onChange(async (value) => {
                            command.value = value;
                            await this.plugin.saveSettings();
                        });
                })
                .addExtraButton((button) =>
                    button.setIcon("trash").setTooltip("Delete command").onClick(async () => {
                        group.commands = group.commands.filter((entry) => entry.id !== command.id);
                        this.plugin.settings.slash = normalizeSlashSettings(this.plugin.settings.slash);
                        await this.plugin.saveSettings();
                        refresh();
                    }),
                );
        });

        new Setting(panelEl)
            .setName("Load default commands")
            .setDesc("Replace this group's command list with defaults from JSON.")
            .addButton((button) =>
                button.setButtonText("Load default commands").onClick(async () => {
                    group.commands = buildDefaultSlashCommands(seed);
                    this.plugin.settings.slash = normalizeSlashSettings(this.plugin.settings.slash);
                    await this.plugin.saveSettings();
                    refresh();
                }),
            );

        new Setting(panelEl)
            .setName("Import or export config")
            .setDesc("Import commands into this group or export this group as JSON.")
            .addButton((button) =>
                button.setButtonText("Export JSON").onClick(() => {
                    this.exportGroupDataJson(group, groupIndex);
                }),
            )
            .addButton((button) =>
                button.setButtonText("Import JSON").onClick(() => {
                    this.importGroupDataJson(group, refresh);
                }),
            );
    }

    private exportGroupDataJson(group: TriggerGroupConfig, groupIndex: number): void {
        const payload = toSeedDataFromGroup(group);
        const data = JSON.stringify(payload, null, 2);
        const blob = new Blob([data], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        const safeGroup = toSafeId(group.id, `group-${groupIndex + 1}`);
        link.href = url;
        link.download = `${safeGroup}-data.json`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        new Notice("Exported group data.json.");
    }

    private importGroupDataJson(group: TriggerGroupConfig, refresh: () => void): void {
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
                    const parsed = JSON.parse(raw) as Partial<SlashSeedData>;
                    if (!parsed || typeof parsed !== "object" || !parsed.commands || typeof parsed.commands !== "object") {
                        new Notice("Invalid data.json format.");
                        return;
                    }

                    const importedCommands = buildDefaultSlashCommands({
                        hotKey: String(parsed.hotKey ?? (group.trigger || "/")),
                        commands: parsed.commands as Record<string, SlashSeedCommand>,
                    });

                    group.commands = importedCommands;
                    const importedTrigger = String(parsed.hotKey ?? "").slice(0, 1);
                    if (importedTrigger) {
                        const alreadyUsed = this.plugin.settings.slash.triggerGroups.some(
                            (entry) => entry.id !== group.id && entry.trigger === importedTrigger,
                        );
                        if (!alreadyUsed) {
                            group.trigger = importedTrigger;
                        }
                    }

                    this.plugin.settings.slash = normalizeSlashSettings(this.plugin.settings.slash);
                    await this.plugin.saveSettings();
                    refresh();
                    new Notice("Imported data.json into this group.");
                } catch {
                    new Notice("Failed to import JSON.");
                }
            })();
        });

        input.click();
    }
}
