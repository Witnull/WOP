import { App, FileView, Notice, TFile, WorkspaceLeaf, normalizePath } from "obsidian";
import { AssistantDotModule, focusMainObsidianWindow } from "../assistantDot/assistantDot";
import type { HomepageSettings } from "./settings";

interface HomepagePluginApi {
    app: App;
    settings: {
        homepage: HomepageSettings;
    };
    saveSettings: () => Promise<void>;
    addCommand: (command: { id: string; name: string; callback: () => void }) => unknown;
    addRibbonIcon: (icon: string, title: string, callback: (evt: MouseEvent) => void) => HTMLElement;
    registerEvent: (eventRef: unknown) => void;
    assistantDot?: AssistantDotModule;
}

interface ObsidianCommandsInternal {
    executeCommandById?: (id: string) => boolean;
}

interface OpenHomepageOptions {
    automatic?: boolean;
}

export class HomepageModule {
    private static readonly EMPTY_TRIGGER_COOLDOWN_MS = 1000;

    private readonly plugin: HomepagePluginApi;
    private readonly pendingTimers = new Set<number>();
    private ribbonEl: HTMLElement | null = null;
    private isOpening = false;
    private destroyed = false;
    private lastEmptyTriggerAt = 0;

    constructor(plugin: HomepagePluginApi) {
        this.plugin = plugin;
    }

    register(): void {
        this.plugin.addCommand({
            id: "wop-homepage-open",
            name: "Homepage: Open homepage",
            callback: () => {
                void this.openHomepage();
            },
        });

        this.applySettings();

        this.plugin.app.workspace.onLayoutReady(() => {
            if (this.destroyed) {
                return;
            }
            const cfg = this.plugin.settings.homepage;
            if (cfg.enabled && cfg.openOnStartup) {
                void this.openHomepage({ automatic: true });
            }
        });

        this.plugin.registerEvent(
            this.plugin.app.workspace.on("layout-change", () => {
                if (this.destroyed || !this.plugin.app.workspace.layoutReady) {
                    return;
                }
                const cfg = this.plugin.settings.homepage;
                if (!cfg.enabled || !cfg.openWhenEmpty || this.isOpening) {
                    return;
                }
                const now = Date.now();
                if (now - this.lastEmptyTriggerAt < HomepageModule.EMPTY_TRIGGER_COOLDOWN_MS) {
                    return;
                }
                const leaves = this.getMainAreaLeaves();
                const allEmpty = leaves.length === 0 || leaves.every((l) => l.view.getViewType() === "empty");
                if (allEmpty) {
                    this.lastEmptyTriggerAt = now;
                    void this.openHomepage({ automatic: true });
                }
            }),
        );

        this.plugin.registerEvent(
            this.plugin.app.vault.on("rename", (file, oldPath) => {
                if (this.destroyed || !(file instanceof TFile)) {
                    return;
                }
                const cfg = this.plugin.settings.homepage;
                if (!cfg.homepageNotePath) {
                    return;
                }
                const configuredPath = normalizePath(cfg.homepageNotePath);
                const normalizedOldPath = normalizePath(oldPath);
                if (
                    configuredPath === normalizedOldPath ||
                    (!configuredPath.endsWith(".md") && normalizePath(`${configuredPath}.md`) === normalizedOldPath)
                ) {
                    cfg.homepageNotePath = file.path;
                    void this.plugin.saveSettings();
                }
            }),
        );
    }

    applySettings(): void {
        if (this.destroyed) {
            return;
        }
        const cfg = this.plugin.settings.homepage;

        if (cfg.enabled && cfg.showRibbonIcon) {
            if (!this.ribbonEl) {
                this.ribbonEl = this.plugin.addRibbonIcon("home", "Open homepage", () => {
                    void this.openHomepage();
                });
            }
        } else if (this.ribbonEl) {
            this.ribbonEl.remove();
            this.ribbonEl = null;
        }

        if (cfg.enabled && cfg.registerInAssistantDot) {
            this.plugin.assistantDot?.registerMode({
                id: "homepage",
                label: "Homepage",
                icon: "⌂",
                order: 30,
                onTrigger: () => {
                    focusMainObsidianWindow();
                    return this.openHomepage();
                },
            });
        } else {
            this.plugin.assistantDot?.unregisterMode("homepage");
        }
    }

    destroy(): void {
        this.destroyed = true;
        for (const timerId of this.pendingTimers) {
            window.clearTimeout(timerId);
        }
        this.pendingTimers.clear();

        if (this.ribbonEl) {
            this.ribbonEl.remove();
            this.ribbonEl = null;
        }
        this.plugin.assistantDot?.unregisterMode("homepage");
    }

    async openHomepage(options?: OpenHomepageOptions): Promise<void> {
        const cfg = this.plugin.settings.homepage;
        if (this.destroyed || !cfg.enabled || this.isOpening) {
            return;
        }

        const isAutomatic = options?.automatic === true;

        this.isOpening = true;
        try {
            if (cfg.kind === "daily-note") {
                const ok = this.executeCommand("daily-notes");
                if (!ok) {
                    new Notice("Could not open daily note. Make sure the Daily notes core plugin is enabled.");
                    return;
                }
                this.runPostOpenCommand(cfg.commandOnOpen);
                return;
            }

            if (cfg.kind === "graph") {
                const ok = this.executeCommand("graph:open");
                if (!ok) {
                    new Notice("Could not open graph view. Make sure the Graph view core plugin is enabled.");
                    return;
                }
                this.runPostOpenCommand(cfg.commandOnOpen);
                return;
            }

            const targetFile = this.resolveTargetFile(cfg);
            if (!targetFile) {
                if (isAutomatic && cfg.kind === "note" && !cfg.homepageNotePath) {
                    return;
                }
                new Notice(
                    cfg.kind === "random"
                        ? "No markdown notes found in vault."
                        : "Homepage note not configured or not found. Select one in WOP → Homepage.",
                );
                return;
            }

            const existingLeaf = this.findExistingLeafForFile(targetFile);
            if (existingLeaf) {
                this.plugin.app.workspace.setActiveLeaf(existingLeaf, { focus: true });
                if (cfg.pinTab) {
                    existingLeaf.setPinned(true);
                }
                if (cfg.openMode === "replace-all") {
                    this.detachOtherUnpinnedLeaves(existingLeaf);
                }
                this.runPostOpenCommand(cfg.commandOnOpen);
                return;
            }

            const leaf = this.selectTargetLeaf(cfg);
            await leaf.openFile(targetFile, {
                active: true,
                state: this.buildViewState(cfg),
            });

            if (this.destroyed) {
                return;
            }

            if (cfg.pinTab) {
                leaf.setPinned(true);
            }

            if (cfg.openMode === "replace-all") {
                this.detachOtherUnpinnedLeaves(leaf);
            }

            this.runPostOpenCommand(cfg.commandOnOpen);
        } finally {
            this.isOpening = false;
            if (isAutomatic) {
                this.lastEmptyTriggerAt = Date.now();
            }
        }
    }

    private resolveTargetFile(cfg: HomepageSettings): TFile | null {
        if (cfg.kind === "random") {
            const files = this.plugin.app.vault.getMarkdownFiles();
            if (files.length === 0) {
                return null;
            }
            const idx = Math.floor(Math.random() * files.length);
            return files[idx] ?? null;
        }

        if (!cfg.homepageNotePath) {
            return null;
        }

        const normalized = normalizePath(cfg.homepageNotePath);
        const direct = this.plugin.app.vault.getAbstractFileByPath(normalized);
        if (direct instanceof TFile) {
            return direct;
        }
        return this.plugin.app.metadataCache.getFirstLinkpathDest(cfg.homepageNotePath, "");
    }

    private findExistingLeafForFile(targetFile: TFile): WorkspaceLeaf | null {
        for (const leaf of this.getMainAreaLeaves()) {
            if (leaf.view instanceof FileView && leaf.view.file?.path === targetFile.path) {
                return leaf;
            }
        }
        return null;
    }

    private isLeafPinned(leaf: WorkspaceLeaf): boolean {
        return Boolean(leaf.getViewState().pinned || (leaf as unknown as { pinned?: boolean }).pinned);
    }

    private selectTargetLeaf(cfg: HomepageSettings): WorkspaceLeaf {
        if (cfg.openMode === "replace-all") {
            const existing = this.getMainAreaLeaves();
            const unpinned = existing.find((leaf) => !this.isLeafPinned(leaf));
            return unpinned ?? this.plugin.app.workspace.getLeaf("tab");
        }

        if (cfg.openMode === "retain") {
            return this.plugin.app.workspace.getLeaf("tab");
        }

        return this.plugin.app.workspace.getLeaf(false);
    }

    private detachOtherUnpinnedLeaves(keeper: WorkspaceLeaf): void {
        for (const leaf of this.getMainAreaLeaves()) {
            if (leaf === keeper || this.isLeafPinned(leaf)) {
                continue;
            }
            leaf.detach();
        }
    }

    private getMainAreaLeaves(): WorkspaceLeaf[] {
        const leaves: WorkspaceLeaf[] = [];
        this.plugin.app.workspace.iterateRootLeaves((leaf) => {
            leaves.push(leaf);
        });
        return leaves;
    }

    private buildViewState(cfg: HomepageSettings): Record<string, unknown> | undefined {
        if (cfg.viewMode === "preview") {
            return { mode: "preview" };
        }
        if (cfg.viewMode === "source") {
            return { mode: "source", source: true };
        }
        if (cfg.viewMode === "live") {
            return { mode: "source", source: false };
        }
        return undefined;
    }

    private executeCommand(commandId: string): boolean {
        const commands = (this.plugin.app as unknown as { commands?: ObsidianCommandsInternal }).commands;
        return Boolean(commands?.executeCommandById?.(commandId));
    }

    private runPostOpenCommand(commandId: string): void {
        if (!commandId || this.destroyed) {
            return;
        }
        const timerId = window.setTimeout(() => {
            this.pendingTimers.delete(timerId);
            if (this.destroyed) {
                return;
            }
            this.executeCommand(commandId);
        }, 120);
        this.pendingTimers.add(timerId);
    }
}
