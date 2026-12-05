import { App, FileSystemAdapter, Notice } from "obsidian";
import type * as FsPromisesMod from "fs/promises";
import type * as PathMod from "path";
import { lazyNodeModule } from "../../utils/nodeModules";

const fs = lazyNodeModule<typeof FsPromisesMod>("fs/promises");
const path = lazyNodeModule<typeof PathMod>("path");

import { base64ToBytes } from "./crypto";
import {
	BACKUP_DIR,
	ENC_DIR,
	ENC_ROOT,
	INDEX_PATH,
	type EncIndex,
	type EncIndexEntry,
	type EncPayload,
	type PayloadCandidate,
} from "./types";

function isNodeErrorWithCode(error: unknown, code: string): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		(error as { code?: unknown }).code === code
	);
}

function isValidIndex(value: unknown): value is EncIndex {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const record = value as Record<string, unknown>;
	if (typeof record.version !== "number") {
		return false;
	}
	if (typeof record.notes !== "object" || record.notes === null || Array.isArray(record.notes)) {
		return false;
	}
	return true;
}

function isNonEmptyBase64(value: unknown): value is string {
	if (typeof value !== "string" || value.trim().length === 0) {
		return false;
	}
	try {
		return base64ToBytes(value).byteLength > 0;
	} catch {
		return false;
	}
}

export function isValidPayload(value: unknown, expectedId?: string): value is EncPayload {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const record = value as Record<string, unknown>;
	if (typeof record.id !== "string" || record.id.trim().length === 0) {
		return false;
	}
	if (expectedId !== undefined && record.id !== expectedId) {
		return false;
	}
	if (typeof record.version !== "number") {
		return false;
	}
	if (!isNonEmptyBase64(record.iv)) {
		return false;
	}
	if (!isNonEmptyBase64(record.salt)) {
		return false;
	}
	if (!isNonEmptyBase64(record.ciphertext)) {
		return false;
	}
	if (typeof record.verifier !== "string" || record.verifier.trim().length === 0) {
		return false;
	}
	return true;
}

export class EncStore {
	private vaultRoot: string;
	private indexLock: Promise<void> = Promise.resolve();
	private payloadLocks = new Map<string, Promise<void>>();
	private cachedIndex: EncIndex | null = null;

	constructor(private app: App) {
		const adapter = this.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) {
			throw new Error("Per-note encryption requires desktop Obsidian.");
		}
		this.vaultRoot = adapter.getBasePath();
	}

	private abs(relativePath: string): string {
		return path.join(this.vaultRoot, relativePath);
	}

	async initialize(): Promise<void> {
		await fs.mkdir(this.abs(ENC_ROOT), { recursive: true });
		await fs.mkdir(this.abs(ENC_DIR), { recursive: true });
		await fs.mkdir(this.abs(BACKUP_DIR), { recursive: true });
		await this.loadIndex();
	}

	// ---------- Atomic I/O ----------

	async atomicWriteFile(targetPath: string, data: string): Promise<void> {
		const dir = path.dirname(targetPath);
		await fs.mkdir(dir, { recursive: true });
		const tmpPath = `${targetPath}.tmp.${Date.now()}.${crypto.randomUUID()}`;

		try {
			await fs.writeFile(tmpPath, data, "utf8");
			const handle = await fs.open(tmpPath, "r+");
			try {
				await handle.sync();
			} finally {
				await handle.close();
			}
			await fs.rename(tmpPath, targetPath);
		} catch (error) {
			try {
				await fs.unlink(tmpPath);
			} catch {
				// Best-effort cleanup of temp file.
			}
			throw error;
		}
	}

	// ---------- Lock helpers ----------

	private async withIndexLock<T>(fn: () => Promise<T>): Promise<T> {
		const previous = this.indexLock;
		let release!: () => void;
		this.indexLock = new Promise<void>((resolve) => {
			release = resolve;
		});

		await previous.catch(() => undefined);
		try {
			return await fn();
		} finally {
			release();
		}
	}

	private async withPayloadLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
		const previous = this.payloadLocks.get(id) ?? Promise.resolve();
		let release!: () => void;
		const current = new Promise<void>((resolve) => {
			release = resolve;
		});
		this.payloadLocks.set(id, current);

		await previous.catch(() => undefined);
		try {
			return await fn();
		} finally {
			release();
			if (this.payloadLocks.get(id) === current) {
				this.payloadLocks.delete(id);
			}
		}
	}

	private cloneIndex(index: EncIndex): EncIndex {
		const notes: Record<string, EncIndexEntry> = {};
		for (const [key, entry] of Object.entries(index.notes)) {
			notes[key] = { ...entry };
		}
		return {
			version: index.version,
			notes,
		};
	}

	// ---------- Unlocked index helpers (must only be called inside withIndexLock) ----------

	private async loadIndexUnlocked(): Promise<EncIndex> {
		const file = this.abs(INDEX_PATH);
		let raw: string;

		try {
			raw = await fs.readFile(file, "utf8");
		} catch (error) {
			if (isNodeErrorWithCode(error, "ENOENT")) {
				const empty: EncIndex = { version: 1, notes: {} };
				await this.saveIndexUnlocked(empty);
				return this.cloneIndex(empty);
			}
			throw error;
		}

		try {
			const parsed: unknown = JSON.parse(raw);
			if (!isValidIndex(parsed)) {
				throw new Error("Invalid index structure");
			}
			this.cachedIndex = this.cloneIndex(parsed);
			return this.cloneIndex(parsed);
		} catch (parseError) {
			const corruptBackupPath = this.abs(`${ENC_ROOT}/index.corrupt.${Date.now()}.json`);
			try {
				await this.atomicWriteFile(corruptBackupPath, raw);
			} catch (backupError) {
				console.error("[PerNoteEncrypt] Failed to back up corrupt index.json:", backupError);
			}
			new Notice("Encryption index is corrupted. A backup was saved in .wop/ and the index was not overwritten.");
			throw new Error(
				`Corrupted encryption index backed up to ${path.basename(corruptBackupPath)}: ${
					parseError instanceof Error ? parseError.message : String(parseError)
				}`,
			);
		}
	}

	private async saveIndexUnlocked(index: EncIndex): Promise<void> {
		const file = this.abs(INDEX_PATH);
		await this.atomicWriteFile(file, JSON.stringify(index, null, 2));
		this.cachedIndex = this.cloneIndex(index);
	}

	// ---------- Public index API ----------

	async loadIndex(): Promise<EncIndex> {
		return this.withIndexLock(async () => {
			return this.loadIndexUnlocked();
		});
	}

	async saveIndex(index: EncIndex): Promise<void> {
		await this.withIndexLock(async () => {
			await this.saveIndexUnlocked(index);
		});
	}

	findByPathSync(notePath: string): EncIndexEntry | null {
		const entry = this.cachedIndex?.notes[notePath];
		return entry ? { ...entry } : null;
	}

	async findByPath(notePath: string): Promise<EncIndexEntry | null> {
		if (this.cachedIndex !== null) {
			const cached = this.cachedIndex.notes[notePath];
			return cached ? { ...cached } : null;
		}
		const index = await this.loadIndex();
		const entry = index.notes[notePath];
		return entry ? { ...entry } : null;
	}

	async register(notePath: string, id: string): Promise<EncIndexEntry> {
		return this.withIndexLock(async () => {
			const index = await this.loadIndexUnlocked();
			const now = new Date().toISOString();
			const entry: EncIndexEntry = {
				id,
				notePath,
				createdAt: now,
				updatedAt: now,
			};
			index.notes[notePath] = entry;
			await this.saveIndexUnlocked(index);
			return { ...entry };
		});
	}

	async unregister(notePath: string): Promise<void> {
		await this.withIndexLock(async () => {
			const index = await this.loadIndexUnlocked();
			if (!(notePath in index.notes)) {
				return;
			}
			delete index.notes[notePath];
			await this.saveIndexUnlocked(index);
		});
	}

	async updatePath(oldPath: string, newPath: string): Promise<void> {
		await this.withIndexLock(async () => {
			const index = await this.loadIndexUnlocked();
			const entry = index.notes[oldPath];
			if (!entry) {
				return;
			}
			delete index.notes[oldPath];
			entry.notePath = newPath;
			entry.updatedAt = new Date().toISOString();
			index.notes[newPath] = entry;
			await this.saveIndexUnlocked(index);
		});
	}

	// ---------- Payload & two-tier backup paths ----------

	payloadPath(id: string): string {
		return `${ENC_DIR}/${id}.enc`;
	}

	safeBackupPath(id: string): string {
		return `${BACKUP_DIR}/${id}.safe.enc`;
	}

	safeBackupPrevPath(id: string): string {
		return `${BACKUP_DIR}/${id}.safe.bak1.enc`;
	}

	private async readPayloadFile(filePath: string, expectedId: string): Promise<EncPayload | null> {
		try {
			const raw = await fs.readFile(filePath, "utf8");
			if (raw.trim().length === 0) {
				return null;
			}
			const parsed: unknown = JSON.parse(raw);
			if (!isValidPayload(parsed, expectedId)) {
				return null;
			}
			return parsed;
		} catch {
			return null;
		}
	}

	// ---------- Tier 1 & Tier 2 payload storage ----------

	async savePayload(id: string, payload: EncPayload): Promise<void> {
		await this.withPayloadLock(id, async () => {
			const target = this.abs(this.payloadPath(id));
			await this.atomicWriteFile(target, JSON.stringify(payload, null, 2));
		});
	}

	async saveDelayedSafeBackup(id: string): Promise<boolean> {
		return this.withPayloadLock(id, async () => {
			const primaryFile = this.abs(this.payloadPath(id));
			let raw: string;
			try {
				raw = await fs.readFile(primaryFile, "utf8");
			} catch {
				return false;
			}

			if (raw.trim().length === 0) {
				return false;
			}

			let parsed: unknown;
			try {
				parsed = JSON.parse(raw);
			} catch {
				return false;
			}

			if (!isValidPayload(parsed, id)) {
				return false;
			}

			const safeFile = this.abs(this.safeBackupPath(id));
			const bak1File = this.abs(this.safeBackupPrevPath(id));

			try {
				await fs.access(safeFile);
				await fs.rename(safeFile, bak1File);
			} catch {
				// No previous safe backup to rotate.
			}

			await this.atomicWriteFile(safeFile, raw);
			return true;
		});
	}

	async loadBackupCandidates(id: string): Promise<PayloadCandidate[]> {
		return this.withPayloadLock(id, async () => {
			const candidates: PayloadCandidate[] = [];
			const sources: Array<{ source: PayloadCandidate["source"]; filePath: string }> = [
				{ source: "primary", filePath: this.abs(this.payloadPath(id)) },
				{ source: "safe", filePath: this.abs(this.safeBackupPath(id)) },
				{ source: "safe-bak1", filePath: this.abs(this.safeBackupPrevPath(id)) },
			];

			for (const entry of sources) {
				const payload = await this.readPayloadFile(entry.filePath, id);
				if (payload) {
					candidates.push({ source: entry.source, payload });
				}
			}

			return candidates;
		});
	}

	async loadPayloadWithFallback(id: string): Promise<EncPayload | null> {
		const candidates = await this.loadBackupCandidates(id);
		const first = candidates[0];
		return first ? first.payload : null;
	}

	async loadPayload(id: string): Promise<EncPayload | null> {
		return this.loadPayloadWithFallback(id);
	}

	async deletePayloadAndBackups(id: string): Promise<void> {
		await this.withPayloadLock(id, async () => {
			const filesToDelete = [
				this.abs(this.payloadPath(id)),
				this.abs(this.safeBackupPath(id)),
				this.abs(this.safeBackupPrevPath(id)),
			];

			for (const filePath of filesToDelete) {
				try {
					await fs.unlink(filePath);
				} catch (error) {
					if (!isNodeErrorWithCode(error, "ENOENT")) {
						console.error(`[PerNoteEncrypt] Failed to delete ${filePath}:`, error);
					}
				}
			}

			// Clean up any legacy <id>-*.enc backups.
			const backupDir = this.abs(BACKUP_DIR);
			let entries: string[];
			try {
				entries = await fs.readdir(backupDir);
			} catch {
				return;
			}

			for (const name of entries) {
				if (name.startsWith(`${id}-`) && name.endsWith(".enc")) {
					try {
						await fs.unlink(path.join(backupDir, name));
					} catch (error) {
						if (!isNodeErrorWithCode(error, "ENOENT")) {
							console.error(`[PerNoteEncrypt] Failed to delete legacy backup ${name}:`, error);
						}
					}
				}
			}
		});
	}
}