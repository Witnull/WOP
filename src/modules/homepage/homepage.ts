import { App, Notice, TFile, WorkspaceLeaf, normalizePath } from "obsidian";
import { AssistantDotModule, focusMainObsidianWindow } from "../assistantDot/assistantDot";
import type { HomepageSettings } from "./settings";

interface HomepagePluginApi {
    app: App;
    settings: {
        homepage: HomepageSettings;
    };
    addCommand: (command: { id: string; name: string; callback: () => void }) => unknown;
    addRibbonIcon: (icon: string, title: string, callback: (evt: MouseEvent) => void) => HTMLElement;
    registerEvent: (eventRef: unknown) => void;
    assistantDot?: AssistantDotModule;
}

interface ObsidianCommandsInternal {
    executeCommandById?: (id: string) => boolean;
}

export class HomepageModule {
    private readonly plugin: HomepagePluginApi;
    private ribbonEl: HTMLElement | null = null;
    private isOpening = false;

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
            const cfg = this.plugin.settings.homepage;
            if (cfg.enabled && cfg.openOnStartup) {
                void this.openHomepage();
            }
        });

        this.plugin.registerEvent(
            this.plugin.app.workspace.on("layout-change", () => {
                const cfg = this.plugin.settings.homepage;
                if (!cfg.enabled || !cfg.openWhenEmpty || this.isOpening) {
                    return;
                }
                const leaves = this.getMainAreaLeaves();
                const allEmpty = leaves.length === 0 || leaves.every((l) => l.view.getViewType() === "empty");
                if (allEmpty) {
                    void this.openHomepage();
                }
            }),
        );
    }

    applySettings(): void {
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
        if (this.ribbonEl) {
            this.ribbonEl.remove();
            this.ribbonEl = null;
        }
        this.plugin.assistantDot?.unregisterMode("homepage");
    }

    async openHomepage(): Promise<void> {
        const cfg = this.plugin.settings.homepage;
        if (!cfg.enabled || this.isOpening) {
            return;
        }

        this.isOpening = true;
        try {
            if (cfg.kind === "daily-note") {
                this.executeCommand("daily-notes");
                this.runPostOpenCommand(cfg.commandOnOpen);
                return;
            }

            if (cfg.kind === "graph") {
                this.executeCommand("graph:open");
                this.runPostOpenCommand(cfg.commandOnOpen);
                return;
            }

            const targetFile = this.resolveTargetFile(cfg);
            if (!targetFile) {
                new Notice(
                    cfg.kind === "random"
                        ? "No markdown notes found in vault."
                        : "Homepage note not configured or not found. Select one in WOP → Homepage.",
                );
                return;
            }

            const leaf = this.prepareTargetLeaf(cfg);
            await leaf.openFile(targetFile, {
                active: true,
                state: this.buildViewState(cfg),
            });

            if (cfg.pinTab) {
                leaf.setPinned(true);
            }

            this.runPostOpenCommand(cfg.commandOnOpen);
        } finally {
            this.isOpening = false;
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

    private prepareTargetLeaf(cfg: HomepageSettings): WorkspaceLeaf {
        if (cfg.openMode === "replace-all") {
            const existing = this.getMainAreaLeaves();
            const keeper = existing[0] ?? this.plugin.app.workspace.getLeaf(false);
            for (let i = 1; i < existing.length; i += 1) {
                existing[i]?.detach();
            }
            return keeper;
        }

        if (cfg.openMode === "retain") {
            return this.plugin.app.workspace.getLeaf("tab");
        }

        return this.plugin.app.workspace.getLeaf(false);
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
        if (!commandId) {
            return;
        }
        window.setTimeout(() => {
            this.executeCommand(commandId);
        }, 120);
    }
}
