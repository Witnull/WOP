import type { CryptoKey } from "./polyfill";
import { isPlaceholder } from "./placeholder";
import type { RuntimeNoteState } from "./types";

export class RuntimeStore {
	private states = new Map<string, RuntimeNoteState>();

	getIfExists(path: string): RuntimeNoteState | undefined {
		return this.states.get(path);
	}

	isUnlocked(path: string): boolean {
		const state = this.states.get(path);
		return state !== undefined && !state.locked;
	}

	isDirty(path: string): boolean {
		return this.states.get(path)?.dirty === true;
	}

	markUnlocked(path: string, id: string, plaintext: string, cryptoKey: CryptoKey): void {
		const existing = this.states.get(path);
		if (existing) {
			this.clearTimersOnState(existing);
		}
		this.states.set(path, {
			id,
			locked: false,
			dirty: false,
			plaintext,
			cryptoKey,
			lastActivity: Date.now(),
		});
	}

	markLocked(path: string): void {
		const state = this.states.get(path);
		if (!state) {
			return;
		}
		this.clearTimersOnState(state);
		delete state.plaintext;
		delete state.cryptoKey;
		delete state.lastActivity;
		state.locked = true;
		state.dirty = false;
		this.states.delete(path);
	}

	remove(path: string): void {
		this.markLocked(path);
	}

	clearAll(): void {
		for (const state of this.states.values()) {
			this.clearTimersOnState(state);
			delete state.plaintext;
			delete state.cryptoKey;
			delete state.lastActivity;
		}
		this.states.clear();
	}

	rename(oldPath: string, newPath: string): void {
		if (oldPath === newPath) {
			return;
		}
		const state = this.states.get(oldPath);
		if (!state) {
			return;
		}
		const existingTarget = this.states.get(newPath);
		if (existingTarget) {
			this.clearTimersOnState(existingTarget);
		}
		this.states.delete(oldPath);
		this.states.set(newPath, state);
	}

	updateContent(path: string, content: string): boolean {
		const state = this.states.get(path);
		if (!state || state.locked) {
			return false;
		}
		if (isPlaceholder(content)) {
			return false;
		}
		state.plaintext = content;
		state.dirty = true;
		state.lastActivity = Date.now();
		return true;
	}

	clearDirty(path: string): void {
		const state = this.states.get(path);
		if (state) {
			state.dirty = false;
		}
	}

	updateCryptoKey(path: string, cryptoKey: CryptoKey): void {
		const state = this.states.get(path);
		if (state && !state.locked) {
			state.cryptoKey = cryptoKey;
		}
	}

	// ---------- Three-timer management ----------

	clearIdleLockTimer(path: string): void {
		const state = this.states.get(path);
		if (state?.idleLockTimer !== undefined) {
			window.clearTimeout(state.idleLockTimer);
			delete state.idleLockTimer;
		}
	}

	clearFastSyncTimer(path: string): void {
		const state = this.states.get(path);
		if (state?.fastSyncTimer !== undefined) {
			window.clearTimeout(state.fastSyncTimer);
			delete state.fastSyncTimer;
		}
	}

	clearSafeBackupTimer(path: string): void {
		const state = this.states.get(path);
		if (state?.safeBackupTimer !== undefined) {
			window.clearTimeout(state.safeBackupTimer);
			delete state.safeBackupTimer;
		}
	}

	clearAllTimers(path: string): void {
		const state = this.states.get(path);
		if (state) {
			this.clearTimersOnState(state);
		}
	}

	scheduleIdleLock(path: string, delayMs: number, callback: () => void): void {
		const state = this.states.get(path);
		if (!state || state.locked) {
			return;
		}
		if (state.idleLockTimer !== undefined) {
			window.clearTimeout(state.idleLockTimer);
		}
		state.idleLockTimer = window.setTimeout(() => {
			delete state.idleLockTimer;
			callback();
		}, delayMs);
	}

	scheduleFastSync(path: string, delayMs: number, callback: () => void): void {
		const state = this.states.get(path);
		if (!state || state.locked) {
			return;
		}
		if (state.fastSyncTimer !== undefined) {
			window.clearTimeout(state.fastSyncTimer);
		}
		state.fastSyncTimer = window.setTimeout(() => {
			delete state.fastSyncTimer;
			callback();
		}, delayMs);
	}

	/**
	 * Schedules Tier 2 delayed safe backup without resetting an already-pending timer,
	 * so long continuous editing sessions still receive periodic safe backups.
	 */
	scheduleSafeBackup(path: string, delayMs: number, callback: () => void): void {
		const state = this.states.get(path);
		if (!state || state.locked) {
			return;
		}
		if (state.safeBackupTimer !== undefined) {
			return;
		}
		state.safeBackupTimer = window.setTimeout(() => {
			delete state.safeBackupTimer;
			callback();
		}, delayMs);
	}

	getAllUnlocked(): string[] {
		const result: string[] = [];
		for (const [path, state] of this.states) {
			if (!state.locked) {
				result.push(path);
			}
		}
		return result;
	}

	private clearTimersOnState(state: RuntimeNoteState): void {
		if (state.idleLockTimer !== undefined) {
			window.clearTimeout(state.idleLockTimer);
			delete state.idleLockTimer;
		}
		if (state.fastSyncTimer !== undefined) {
			window.clearTimeout(state.fastSyncTimer);
			delete state.fastSyncTimer;
		}
		if (state.safeBackupTimer !== undefined) {
			window.clearTimeout(state.safeBackupTimer);
			delete state.safeBackupTimer;
		}
	}
}