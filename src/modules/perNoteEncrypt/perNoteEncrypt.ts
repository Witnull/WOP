import {
	ButtonComponent,
	EventRef,
	MarkdownView,
	Notice,
	TFile,
} from "obsidian";
import type MyPlugin from "../../main";
import { NoteController } from "./noteController";

export class PerNoteEncryptModule {
	private static instance: PerNoteEncryptModule | null = null;
	private plugin: MyPlugin;
	private controller: NoteController | null = null;
	private headerHosts = new Set<HTMLElement>();
	private ribbonEl: HTMLElement | null = null;
	private workspaceEventRefs: EventRef[] = [];
	private commandsRegistered = false;

	private constructor(plugin: MyPlugin) {
		this.plugin = plugin;
	}

	public static getInstance(plugin: MyPlugin): PerNoteEncryptModule {
		if (!PerNoteEncryptModule.instance) {
			PerNoteEncryptModule.instance = new PerNoteEncryptModule(plugin);
		}
		return PerNoteEncryptModule.instance;
	}

	async register(): Promise<void> {
		if (this.controller) {
			this.destroy();
		}

		try {
			const controller = new NoteController(this.plugin, () => {
				this.syncAllHeaderButtons();
			});
			await controller.initialize();
			this.controller = controller;

			this.registerCommands();
			this.registerRibbon();
			this.registerWorkspaceEvents();

			this.plugin.app.workspace.onLayoutReady(() => {
				this.syncAllHeaderButtons();
			});
		} catch (error) {
			this.reportError("Per-note encryption failed to load", error);
			throw error;
		}
	}

	destroy(): void {
		for (const ref of this.workspaceEventRefs) {
			this.plugin.app.workspace.offref(ref);
		}
		this.workspaceEventRefs = [];

		this.controller?.destroy();
		this.controller = null;

		this.clearHeaderButtons();

		this.ribbonEl?.remove();
		this.ribbonEl = null;

		this.commandsRegistered = false;
		PerNoteEncryptModule.instance = null;
	}

	private reportError(message: string, error: unknown): void {
		console.error(`[PerNoteEncrypt] ${message}:`, error);
		new Notice(`${message}: ${error instanceof Error ? error.message : String(error)}`);
	}

	private registerRibbon(): void {
		this.ribbonEl?.remove();
		this.ribbonEl = this.plugin.addRibbonIcon(
			"lock",
			"Per-note encryption",
			() => {
				void this.toggleCurrentNote();
			},
		);
	}

	private registerCommands(): void {
		if (this.commandsRegistered) {
			return;
		}
		this.commandsRegistered = true;

		this.plugin.addCommand({
			id: "per-note-encrypt-current-note",
			name: "Encrypt current note",
			callback: () => {
				this.encryptCurrentNote();
			},
		});

		this.plugin.addCommand({
			id: "per-note-unlock-current-note",
			name: "Unlock current note",
			callback: () => {
				void this.unlockCurrentNote();
			},
		});

		this.plugin.addCommand({
			id: "per-note-lock-current-note",
			name: "Lock current note",
			callback: () => {
				void this.lockCurrentNote();
			},
		});

		this.plugin.addCommand({
			id: "per-note-reset-current-note-password",
			name: "Reset current note password",
			callback: () => {
				void this.resetCurrentNotePassword();
			},
		});

		this.plugin.addCommand({
			id: "per-note-remove-encryption-current-note",
			name: "Remove encryption from current note",
			callback: () => {
				void this.removeEncryptionFromCurrentNote();
			},
		});
	}

	private registerWorkspaceEvents(): void {
		const syncHandler = (): void => {
			this.syncAllHeaderButtons();
		};

		this.workspaceEventRefs.push(
			this.plugin.app.workspace.on("active-leaf-change", syncHandler),
			this.plugin.app.workspace.on("file-open", syncHandler),
			this.plugin.app.workspace.on("layout-change", syncHandler),
			this.plugin.app.workspace.on("editor-menu", (menu, _editor, info) => {
				if (!this.controller) {
					return;
				}
				const file = info.file;
				if (!file) {
					return;
				}

				const isEncrypted = this.controller.isNoteEncryptedSync(file.path);
				if (!isEncrypted) {
					menu.addItem((item) =>
						item
							.setTitle("Encrypt note")
							.setIcon("lock")
							.onClick(() => {
								this.controller?.promptEncrypt(file);
							}),
					);
					return;
				}

				const unlocked = this.controller.isNoteUnlocked(file.path);
				if (unlocked) {
					menu.addItem((item) =>
						item
							.setTitle("Lock note")
							.setIcon("lock")
							.onClick(() => {
								void this.controller?.lockNote(file);
							}),
					);
					menu.addItem((item) =>
						item
							.setTitle("Reset password")
							.setIcon("key-round")
							.onClick(() => {
								void this.controller?.resetPassword(file);
							}),
					);
				} else {
					menu.addItem((item) =>
						item
							.setTitle("Unlock note")
							.setIcon("unlock")
							.onClick(() => {
								void this.controller?.promptUnlock(file);
							}),
					);
				}

				menu.addItem((item) =>
					item
						.setTitle("Remove encryption (decrypt to plain text)")
						.setIcon("shield-off")
						.onClick(() => {
							void this.controller?.removeEncryption(file);
						}),
				);
			}),
		);
	}

	private getActiveMarkdownFile(): TFile | null {
		const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView);
		return view?.file ?? null;
	}

	private async toggleCurrentNote(): Promise<void> {
		if (!this.controller) {
			return;
		}
		const file = this.getActiveMarkdownFile();
		if (!file) {
			new Notice("Open a note first.");
			return;
		}

		const encrypted = await this.controller.isNoteEncrypted(file.path);
		if (!encrypted) {
			this.controller.promptEncrypt(file);
			return;
		}

		if (this.controller.isNoteUnlocked(file.path)) {
			await this.controller.lockNote(file);
		} else {
			await this.controller.promptUnlock(file);
		}
	}

	private encryptCurrentNote(): void {
		if (!this.controller) {
			return;
		}
		const file = this.getActiveMarkdownFile();
		if (!file) {
			new Notice("Open a note first.");
			return;
		}
		this.controller.promptEncrypt(file);
	}

	private async unlockCurrentNote(): Promise<void> {
		try {
			if (!this.controller) {
				return;
			}
			const file = this.getActiveMarkdownFile();
			if (!file) {
				new Notice("Open a note first.");
				return;
			}
			await this.controller.promptUnlock(file);
		} catch (error) {
			this.reportError("Unlock current note failed", error);
		}
	}

	private async lockCurrentNote(): Promise<void> {
		try {
			if (!this.controller) {
				return;
			}
			const file = this.getActiveMarkdownFile();
			if (!file) {
				new Notice("Open a note first.");
				return;
			}
			if (!this.controller.isNoteUnlocked(file.path)) {
				new Notice("This note is not unlocked.");
				return;
			}
			await this.controller.lockNote(file);
		} catch (error) {
			this.reportError("Lock current note failed", error);
		}
	}

	private async resetCurrentNotePassword(): Promise<void> {
		try {
			if (!this.controller) {
				return;
			}
			const file = this.getActiveMarkdownFile();
			if (!file) {
				new Notice("Open a note first.");
				return;
			}
			await this.controller.resetPassword(file);
		} catch (error) {
			this.reportError("Reset current note password failed", error);
		}
	}

	private async removeEncryptionFromCurrentNote(): Promise<void> {
		try {
			if (!this.controller) {
				return;
			}
			const file = this.getActiveMarkdownFile();
			if (!file) {
				new Notice("Open a note first.");
				return;
			}
			await this.controller.removeEncryption(file);
		} catch (error) {
			this.reportError("Remove encryption failed", error);
		}
	}

	private syncAllHeaderButtons(): void {
		this.clearHeaderButtons();
		if (!this.controller) {
			return;
		}

		this.plugin.app.workspace.iterateAllLeaves((leaf) => {
			if (!(leaf.view instanceof MarkdownView)) {
				return;
			}
			const view = leaf.view;
			const file = view.file;
			if (!file) {
				return;
			}

			const actions = view.containerEl.querySelector<HTMLElement>(
				".view-header .view-actions",
			);
			if (!actions || !this.controller) {
				return;
			}

			const encrypted = this.controller.isNoteEncryptedSync(file.path);
			const unlocked = encrypted && this.controller.isNoteUnlocked(file.path);
			this.renderHeaderButtons(actions, file, encrypted, unlocked);
		});
	}

	private clearHeaderButtons(): void {
		for (const host of this.headerHosts) {
			host.remove();
		}
		this.headerHosts.clear();
	}

	private renderHeaderButtons(
		actions: HTMLElement,
		file: TFile,
		encrypted: boolean,
		unlocked: boolean,
	): void {
		const host = document.createElement("div");
		host.className = "wop-per-note-encrypt-header-actions";
		host.setCssStyles({ display: "inline-flex", alignItems: "center", gap: "2px" });

		const addButton = (icon: string, label: string, onClick: () => void): void => {
			new ButtonComponent(host).setIcon(icon).setTooltip(label).onClick(onClick);
		};

		if (!encrypted) {
			addButton("lock", "Encrypt note", () => {
				this.controller?.promptEncrypt(file);
			});
		} else if (!unlocked) {
			addButton("unlock", "Unlock note", () => {
				void this.controller?.promptUnlock(file);
			});
			addButton("shield-off", "Remove encryption (decrypt to plain text)", () => {
				void this.controller?.removeEncryption(file);
			});
		} else {
			addButton("lock", "Lock note", () => {
				void this.controller?.lockNote(file);
			});
			addButton("key-round", "Reset password", () => {
				void this.controller?.resetPassword(file);
			});
			addButton("shield-off", "Remove encryption (decrypt to plain text)", () => {
				void this.controller?.removeEncryption(file);
			});
		}

		actions.appendChild(host);
		this.headerHosts.add(host);
	}
}