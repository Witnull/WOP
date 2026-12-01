import {
	App,
	Editor,
	EventRef,
	MarkdownFileInfo,
	MarkdownView,
	Notice,
	TAbstractFile,
	TFile,
} from "obsidian";
import type MyPlugin from "../../main";

import {
	decryptPayload,
	encryptPayload,
	encryptWithExistingKey,
	reencryptPayload,
	uuid,
} from "./crypto";
import { EncStore } from "./encStore";
import {
	PasswordModal,
	SetPasswordModal,
	promptCrashRecovery,
} from "./passwordModal";
import { buildPlaceholder, isMarkdown, isPlaceholder } from "./placeholder";
import { RuntimeStore } from "./runtime";
import {
	normalizePerNoteEncryptSettings,
	type PerNoteEncryptSettings,
} from "./settings";
import type { CryptoKey } from "./polyfill";
import type { EncPayload, PayloadSource } from "./types";

interface PluginWithOptionalEncryptSettings {
	settings?: {
		perNoteEncrypt?: Partial<PerNoteEncryptSettings>;
	};
}

interface VerifiedDecryption {
	plaintext: string;
	cryptoKey: CryptoKey;
	payload: EncPayload;
	source: PayloadSource;
}

export class NoteController {
	private plugin: MyPlugin;
	private app: App;
	private store: EncStore;
	private runtime = new RuntimeStore();
	private onStateChange?: () => void;

	private internalWrite = new Set<string>();
	private pathQueues = new Map<string, Promise<unknown>>();
	private activeFile: string | null = null;
	private openToken = 0;
	private openDialogs = new Set<string>();

	private vaultEventRefs: EventRef[] = [];
	private workspaceEventRefs: EventRef[] = [];

	constructor(plugin: MyPlugin, onStateChange?: () => void) {
		this.plugin = plugin;
		this.app = plugin.app;
		this.store = new EncStore(this.app);
		this.onStateChange = onStateChange;
	}

	private getSettings(): PerNoteEncryptSettings {
		const raw = (this.plugin as unknown as PluginWithOptionalEncryptSettings).settings
			?.perNoteEncrypt;
		return normalizePerNoteEncryptSettings(raw);
	}

	private getAutoLockMs(): number {
		return this.getSettings().autoLockMinutes * 60 * 1000;
	}

	private getFastSyncMs(): number {
		return this.getSettings().fastSyncSeconds * 1000;
	}

	private getSafeBackupMs(): number {
		return this.getSettings().safeBackupSeconds * 1000;
	}

	private notifyStateChange(): void {
		this.onStateChange?.();
	}

	// ---------- Per-path self-recovering serializer ----------

	private runSerialized<T>(notePath: string, fn: () => Promise<T>): Promise<T> {
		const previous = this.pathQueues.get(notePath) ?? Promise.resolve();
		const next = previous
			.catch(() => undefined)
			.then(() => fn());

		const tail = next.then(
			() => undefined,
			() => undefined,
		);
		this.pathQueues.set(notePath, tail);

		void tail.finally(() => {
			if (this.pathQueues.get(notePath) === tail) {
				this.pathQueues.delete(notePath);
			}
		});

		return next;
	}

	// ---------- Lifecycle ----------

	async initialize(): Promise<void> {
		await this.store.initialize();

		this.vaultEventRefs.push(
			this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
				if (file instanceof TFile) {
					void this.onRename(file, oldPath);
				}
			}),
			this.app.vault.on("delete", (file: TAbstractFile) => {
				if (file instanceof TFile) {
					void this.onDelete(file);
				}
			}),
		);

		this.workspaceEventRefs.push(
			this.app.workspace.on("file-open", (file: TFile | null) => {
				void this.onFileOpen(file);
			}),
			this.app.workspace.on(
				"editor-change",
				(editor: Editor, info: MarkdownView | MarkdownFileInfo) => {
					this.onEditorChange(editor, info);
				},
			),
			this.app.workspace.on("quit", (tasks) => {
				tasks.addPromise(this.lockAll());
			}),
		);
	}

	destroy(): void {
		// Flush and lock any unlocked notes (best-effort on unload).
		const unlockedPaths = this.runtime.getAllUnlocked();
		if (unlockedPaths.length > 0) {
			void this.lockAll();
		}

		for (const ref of this.vaultEventRefs) {
			this.app.vault.offref(ref);
		}
		this.vaultEventRefs = [];

		for (const ref of this.workspaceEventRefs) {
			this.app.workspace.offref(ref);
		}
		this.workspaceEventRefs = [];

		this.runtime.clearAll();
		this.internalWrite.clear();
		this.openDialogs.clear();
		this.activeFile = null;
	}

	// ---------- Query API ----------

	isNoteEncryptedSync(notePath: string): boolean {
		return this.store.findByPathSync(notePath) !== null;
	}

	async isNoteEncrypted(notePath: string): Promise<boolean> {
		const entry = await this.store.findByPath(notePath);
		return entry !== null;
	}

	isNoteUnlocked(notePath: string): boolean {
		return this.runtime.isUnlocked(notePath);
	}

	// ---------- User actions ----------

	promptEncrypt(file: TFile): void {
		if (!isMarkdown(file)) {
			new Notice("Only Markdown notes can be encrypted.");
			return;
		}
		if (this.store.findByPathSync(file.path) !== null) {
			new Notice("This note is already encrypted.");
			return;
		}
		if (this.openDialogs.has(file.path)) {
			return;
		}

		this.openDialogs.add(file.path);
		const modal = new SetPasswordModal(
			this.app,
			"Encrypt note",
			"Encrypt",
			async (password) => {
				try {
					await this.createEncryptedNote(file, password);
					return true;
				} catch (error) {
					return error instanceof Error ? error.message : "Failed to encrypt note.";
				}
			},
		);

		const originalClose = modal.onClose.bind(modal);
		modal.onClose = () => {
			this.openDialogs.delete(file.path);
			originalClose();
		};
		modal.open();
	}

	async promptUnlock(file: TFile): Promise<void> {
		const entry = await this.store.findByPath(file.path);
		if (!entry) {
			new Notice("This note is not encrypted.");
			return;
		}
		if (this.runtime.isUnlocked(file.path)) {
			new Notice("This note is already unlocked.");
			return;
		}

		const content = await this.app.vault.read(file);
		if (!isPlaceholder(content)) {
			this.showCrashRecoveryPasswordDialog(file, entry.id, content);
			return;
		}
		this.showUnlockDialog(file, entry.id);
	}

	async lockNote(file: TFile): Promise<void> {
		await this.runSerialized(file.path, async () => {
			await this.lockNoteUnlocked(file);
		});
	}

	async lockAll(): Promise<void> {
		const unlocked = this.runtime.getAllUnlocked();
		for (const notePath of unlocked) {
			const file = this.app.vault.getAbstractFileByPath(notePath);
			if (file instanceof TFile) {
				try {
					await this.lockNote(file);
				} catch (error) {
					console.error(`[PerNoteEncrypt] Failed to lock ${notePath}:`, error);
				}
			}
		}
	}

	async resetPassword(file: TFile): Promise<void> {
		const state = this.runtime.getIfExists(file.path);
		if (!state || state.locked) {
			new Notice("Unlock the note before resetting its password.");
			return;
		}
		if (this.openDialogs.has(file.path)) {
			return;
		}

		this.openDialogs.add(file.path);
		const modal = new SetPasswordModal(
			this.app,
			"Reset password",
			"Update password",
			async (newPassword) => {
				try {
					await this.runSerialized(file.path, async () => {
						const current = this.runtime.getIfExists(file.path);
						if (!current || current.locked || current.plaintext === undefined) {
							throw new Error("Note is no longer unlocked.");
						}

						const existing = await this.store.loadPayloadWithFallback(current.id);
						if (!existing) {
							throw new Error("Encrypted payload is missing.");
						}

						const result = await reencryptPayload(
							existing,
							current.plaintext,
							newPassword,
						);

						await this.store.savePayload(current.id, result.payload);
						this.runtime.updateCryptoKey(file.path, result.cryptoKey);
						this.runtime.clearDirty(file.path);
						await this.store.saveDelayedSafeBackup(current.id);
					});

					new Notice("Password updated.");
					return true;
				} catch (error) {
					console.error("[PerNoteEncrypt] Reset password failed:", error);
					return error instanceof Error ? error.message : "Failed to update password.";
				}
			},
		);

		const originalClose = modal.onClose.bind(modal);
		modal.onClose = () => {
			this.openDialogs.delete(file.path);
			originalClose();
		};
		modal.open();
	}

	async removeEncryption(file: TFile): Promise<void> {
		const entry = await this.store.findByPath(file.path);
		if (!entry) {
			new Notice("This note is not encrypted.");
			return;
		}

		const state = this.runtime.getIfExists(file.path);
		if (state && !state.locked) {
			let plaintext = state.plaintext;
			if (plaintext === undefined) {
				const disk = await this.app.vault.read(file);
				if (isPlaceholder(disk)) {
					new Notice("Unable to recover plaintext from unlocked state.");
					return;
				}
				plaintext = disk;
			}
			await this.executePermanentDecrypt(file, entry.id, plaintext);
			return;
		}

		// Locked note: prompt password and decrypt in memory first.
		if (this.openDialogs.has(file.path)) {
			return;
		}
		this.openDialogs.add(file.path);

		const modal = new PasswordModal(
			this.app,
			"Remove encryption",
			"Decrypt permanently",
			async (password) => {
				try {
					const verified = await this.decryptWithFallback(entry.id, password);
					await this.executePermanentDecrypt(file, entry.id, verified.plaintext);
					return true;
				} catch (error) {
					console.error("[PerNoteEncrypt] Permanent decrypt failed:", error);
					return "Invalid password or corrupted payload.";
				}
			},
			{
				description:
					"Enter the note password to permanently decrypt this note back to plain text and remove its encrypted backups.",
			},
		);

		const originalClose = modal.onClose.bind(modal);
		modal.onClose = () => {
			this.openDialogs.delete(file.path);
			originalClose();
		};
		modal.open();
	}

	// ---------- Core serialized state transitions ----------

	private async createEncryptedNote(file: TFile, password: string): Promise<void> {
		await this.runSerialized(file.path, async () => {
			const existingEntry = await this.store.findByPath(file.path);
			if (existingEntry) {
				throw new Error("This note is already encrypted.");
			}

			const plaintext = await this.app.vault.read(file);
			if (isPlaceholder(plaintext)) {
				throw new Error("This note already contains an encryption placeholder.");
			}

			const id = uuid();
			const result = await encryptPayload(id, plaintext, password);

			// Strict crash-safe order: .enc -> index.json -> placeholder .md (with rollback).
			await this.store.savePayload(id, result.payload);

			try {
				await this.store.register(file.path, id);
			} catch (registerError) {
				await this.store.deletePayloadAndBackups(id);
				throw registerError;
			}

			try {
				await this.writeFileInternal(file, buildPlaceholder(result.payload.updatedAt));
			} catch (placeholderError) {
				await this.store.unregister(file.path);
				await this.store.deletePayloadAndBackups(id);
				throw placeholderError;
			}

			this.runtime.markLocked(file.path);
			this.notifyStateChange();
			new Notice("Note encrypted.");

			// Immediately create Tier 2 verified safe backup.
			void this.store.saveDelayedSafeBackup(id).catch((error) => {
				console.error("[PerNoteEncrypt] Initial safe backup failed:", error);
			});
		});
	}

	private async unlockNote(
		file: TFile,
		id: string,
		password: string,
	): Promise<boolean | string> {
		return this.runSerialized(file.path, async () => {
			try {
				const verified = await this.decryptWithFallback(id, password);

				if (verified.source !== "primary") {
					new Notice("Recovered note from encrypted backup.");
					await this.store.savePayload(id, verified.payload);
				}

				this.runtime.markUnlocked(
					file.path,
					id,
					verified.plaintext,
					verified.cryptoKey,
				);

				await this.writeFileInternal(file, verified.plaintext);
				this.scheduleIdleLock(file);
				this.notifyStateChange();
				new Notice("Note unlocked.");
				return true;
			} catch (error) {
				console.error("[PerNoteEncrypt] Unlock failed:", error);
				return "Invalid password.";
			}
		});
	}

	private async syncDirtyNote(file: TFile): Promise<void> {
		await this.runSerialized(file.path, async () => {
			await this.syncDirtyNoteUnlocked(file);
		});
	}

	private async syncDirtyNoteUnlocked(file: TFile): Promise<boolean> {
		const state = this.runtime.getIfExists(file.path);
		if (
			!state ||
			state.locked ||
			!state.dirty ||
			state.plaintext === undefined ||
			!state.cryptoKey
		) {
			return false;
		}

		const snapshotPlaintext = state.plaintext;
		const existing = await this.store.loadPayloadWithFallback(state.id);
		if (!existing) {
			throw new Error("Encrypted payload is missing.");
		}

		const updated = await encryptWithExistingKey(
			snapshotPlaintext,
			state.cryptoKey,
			existing,
		);
		await this.store.savePayload(state.id, updated);

		if (state.plaintext === snapshotPlaintext) {
			this.runtime.clearDirty(file.path);
		}
		return true;
	}

	private async runSafeBackup(file: TFile): Promise<void> {
		await this.runSerialized(file.path, async () => {
			const state = this.runtime.getIfExists(file.path);
			if (!state || state.locked) {
				return;
			}

			if (state.dirty) {
				await this.syncDirtyNoteUnlocked(file);
			}
			await this.store.saveDelayedSafeBackup(state.id);
		});
	}

	private async lockNoteUnlocked(file: TFile): Promise<void> {
		const state = this.runtime.getIfExists(file.path);
		if (!state || state.locked) {
			return;
		}

		this.runtime.clearAllTimers(file.path);
		const noteId = state.id;

		try {
			if (state.plaintext !== undefined && state.cryptoKey) {
				const existing = await this.store.loadPayloadWithFallback(noteId);
				if (!existing) {
					throw new Error("Encrypted payload is missing.");
				}
				if (state.dirty) {
					const updated = await encryptWithExistingKey(
						state.plaintext,
						state.cryptoKey,
						existing,
					);
					await this.store.savePayload(noteId, updated);
				}
				await this.store.saveDelayedSafeBackup(noteId);
			}

			await this.writeFileInternal(file, buildPlaceholder(new Date().toISOString()));
			this.runtime.markLocked(file.path);
			this.notifyStateChange();
			new Notice("Note locked.");
		} catch (error) {
			console.error(`[PerNoteEncrypt] Failed to lock ${file.path}:`, error);
			new Notice("Failed to lock note. Plain text was preserved on disk.");
			throw error;
		}
	}

	private async executePermanentDecrypt(
		file: TFile,
		id: string,
		plaintext: string,
	): Promise<void> {
		await this.runSerialized(file.path, async () => {
			// 1. Cancel all per-note timers first.
			this.runtime.clearAllTimers(file.path);

			// 2. Write verified plaintext to the note file on disk.
			await this.writeFileInternal(file, plaintext);

			// 3. Atomically unregister note path from index.json.
			await this.store.unregister(file.path);

			// 4. Clear RuntimeStore for this note path.
			this.runtime.remove(file.path);

			// 5. Delete primary .enc and all .safe.enc / .bak* backups ONLY after steps 2–3 succeed.
			await this.store.deletePayloadAndBackups(id);

			// 6. Notify UI and user.
			this.notifyStateChange();
			new Notice("Encryption removed; note restored to plain text.");
		});
	}

	private async handleCrashRecovery(
		file: TFile,
		id: string,
		diskContent: string,
		verified: VerifiedDecryption,
	): Promise<void> {
		await this.runSerialized(file.path, async () => {
			const latestDisk = await this.app.vault.read(file);
			const effectiveDisk = isPlaceholder(latestDisk) ? diskContent : latestDisk;

			if (effectiveDisk === verified.plaintext) {
				this.runtime.markUnlocked(
					file.path,
					id,
					effectiveDisk,
					verified.cryptoKey,
				);
				this.scheduleIdleLock(file);
				this.notifyStateChange();
				new Notice("Recovered unlocked note session.");
				return;
			}

			const choice = await promptCrashRecovery(this.app, file.basename);
			if (choice === "keep-disk") {
				const updated = await encryptWithExistingKey(
					effectiveDisk,
					verified.cryptoKey,
					verified.payload,
				);
				await this.store.savePayload(id, updated);
				await this.store.saveDelayedSafeBackup(id);

				this.runtime.markUnlocked(
					file.path,
					id,
					effectiveDisk,
					verified.cryptoKey,
				);
				this.scheduleIdleLock(file);
				this.notifyStateChange();
				new Notice("Kept disk text and updated encrypted backup.");
				return;
			}

			if (choice === "restore-backup") {
				await this.writeFileInternal(file, verified.plaintext);
				if (verified.source !== "primary") {
					await this.store.savePayload(id, verified.payload);
				}
				this.runtime.markUnlocked(
					file.path,
					id,
					verified.plaintext,
					verified.cryptoKey,
				);
				this.scheduleIdleLock(file);
				this.notifyStateChange();
				new Notice("Restored last encrypted backup.");
			}
		});
	}

	// ---------- Event handlers ----------

	private onEditorChange(editor: Editor, info: MarkdownView | MarkdownFileInfo): void {
		const file = info.file;
		if (!file) {
			return;
		}
		if (this.internalWrite.has(file.path)) {
			return;
		}
		if (!this.runtime.isUnlocked(file.path)) {
			return;
		}

		const updated = this.runtime.updateContent(file.path, editor.getValue());
		if (!updated) {
			return;
		}

		// Reset idle auto-lock timer on user activity.
		this.scheduleIdleLock(file);

		// Tier 1: debounced fast sync to primary .enc.
		this.runtime.scheduleFastSync(file.path, this.getFastSyncMs(), () => {
			void this.syncDirtyNote(file).catch((error) => {
				console.error(`[PerNoteEncrypt] Fast sync failed for ${file.path}:`, error);
			});
		});

		// Tier 2: periodic delayed safe backup (not reset while already pending).
		this.runtime.scheduleSafeBackup(file.path, this.getSafeBackupMs(), () => {
			void this.runSafeBackup(file).catch((error) => {
				console.error(`[PerNoteEncrypt] Safe backup failed for ${file.path}:`, error);
			});
		});
	}

	private async onFileOpen(file: TFile | null): Promise<void> {
		const token = ++this.openToken;
		if (!file) {
			return;
		}

		if (
			this.getSettings().lockOnTabSwitch &&
			this.activeFile &&
			this.activeFile !== file.path &&
			this.runtime.isUnlocked(this.activeFile)
		) {
			const prevFile = this.app.vault.getAbstractFileByPath(this.activeFile);
			if (prevFile instanceof TFile) {
				await this.lockNote(prevFile);
			}
		}

		this.activeFile = file.path;

		if (token !== this.openToken) {
			return;
		}

		// Already unlocked in memory: do nothing.
		if (this.runtime.isUnlocked(file.path)) {
			return;
		}

		const entry = await this.store.findByPath(file.path);
		if (!entry || token !== this.openToken) {
			return;
		}

		const diskContent = await this.app.vault.read(file);
		if (token !== this.openToken) {
			return;
		}

		if (isPlaceholder(diskContent)) {
			this.showUnlockDialog(file, entry.id);
			return;
		}

		// Unclean crash while unlocked: never overwrite disk content!
		this.showCrashRecoveryPasswordDialog(file, entry.id, diskContent);
	}

	private async onRename(file: TFile, oldPath: string): Promise<void> {
		await this.runSerialized(oldPath, async () => {
			const entry = await this.store.findByPath(oldPath);
			if (!entry) {
				return;
			}
			await this.store.updatePath(oldPath, file.path);
			this.runtime.rename(oldPath, file.path);
			if (this.activeFile === oldPath) {
				this.activeFile = file.path;
			}
			this.notifyStateChange();
		});
	}

	private async onDelete(file: TFile): Promise<void> {
		await this.runSerialized(file.path, async () => {
			const entry = await this.store.findByPath(file.path);
			if (!entry) {
				return;
			}
			this.runtime.remove(file.path);
			await this.store.unregister(file.path);
			await this.store.deletePayloadAndBackups(entry.id);
			if (this.activeFile === file.path) {
				this.activeFile = null;
			}
			this.notifyStateChange();
		});
	}

	// ---------- Dialog & crypto helpers ----------

	private showUnlockDialog(file: TFile, id: string): void {
		if (this.openDialogs.has(file.path)) {
			return;
		}
		this.openDialogs.add(file.path);

		const modal = new PasswordModal(
			this.app,
			"Unlock note",
			"Unlock",
			async (password) => this.unlockNote(file, id, password),
		);

		const originalClose = modal.onClose.bind(modal);
		modal.onClose = () => {
			this.openDialogs.delete(file.path);
			originalClose();
		};
		modal.open();
	}

	private showCrashRecoveryPasswordDialog(
		file: TFile,
		id: string,
		diskContent: string,
	): void {
		if (this.openDialogs.has(file.path)) {
			return;
		}
		this.openDialogs.add(file.path);

		const modal = new PasswordModal(
			this.app,
			"Recover encrypted note",
			"Verify password",
			async (password) => {
				try {
					const verified = await this.decryptWithFallback(id, password);
					void this.handleCrashRecovery(file, id, diskContent, verified);
					return true;
				} catch {
					return "Invalid password.";
				}
			},
			{
				description:
					"Unencrypted text was found on disk for this encrypted note. Enter your password to compare it against the encrypted backup.",
			},
		);

		const originalClose = modal.onClose.bind(modal);
		modal.onClose = () => {
			this.openDialogs.delete(file.path);
			originalClose();
		};
		modal.open();
	}

	private async decryptWithFallback(
		id: string,
		password: string,
	): Promise<VerifiedDecryption> {
		const candidates = await this.store.loadBackupCandidates(id);
		if (candidates.length === 0) {
			throw new Error("Encrypted payload and backups are missing.");
		}

		let lastError: unknown;
		for (const candidate of candidates) {
			try {
				const result = await decryptPayload(candidate.payload, password);
				return {
					plaintext: result.plaintext,
					cryptoKey: result.cryptoKey,
					payload: candidate.payload,
					source: candidate.source,
				};
			} catch (error) {
				lastError = error;
			}
		}

		throw lastError instanceof Error ? lastError : new Error("Invalid password");
	}

	private scheduleIdleLock(file: TFile): void {
		this.runtime.scheduleIdleLock(file.path, this.getAutoLockMs(), () => {
			void this.lockNote(file).catch((error) => {
				console.error(`[PerNoteEncrypt] Auto-lock failed for ${file.path}:`, error);
			});
		});
	}

	private async writeFileInternal(file: TFile, content: string): Promise<void> {
		this.internalWrite.add(file.path);
		try {
			await this.app.vault.modify(file, content);
		} finally {
			window.setTimeout(() => {
				this.internalWrite.delete(file.path);
			}, 0);
		}
	}
}