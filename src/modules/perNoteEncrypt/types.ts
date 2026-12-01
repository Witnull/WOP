import type { CryptoKey } from "./polyfill";

export const ENC_VERSION = 2;

export const ENC_ROOT = ".wop";
export const ENC_DIR = ".wop/encrypted";
export const INDEX_PATH = ".wop/index.json";
export const BACKUP_DIR = ".wop/backups";

export const PBKDF2_ITERATIONS = 200_000;
export const PBKDF2_HASH: KdfHash = "SHA-256";
export const AES_KEY_LENGTH = 256;

export const DEFAULT_AUTO_LOCK_MS = 5 * 60 * 1000;
export const DEFAULT_FAST_SYNC_MS = 2_000;
export const DEFAULT_SAFE_BACKUP_MS = 45_000;

export const PLACEHOLDER_MARKER = "WOP_ENCRYPTED_NOTE";

export type KdfHash = "SHA-256" | "SHA-384" | "SHA-512";

export interface EncIndexEntry {
	id: string;
	notePath: string;
	createdAt: string;
	updatedAt: string;
}

export interface EncIndex {
	version: number;
	notes: Record<string, EncIndexEntry>;
}

export interface KdfInfo {
	algorithm: "PBKDF2";
	hash: KdfHash;
	iterations: number;
}

export interface EncPayload {
	version: number;
	id: string;
	salt: string;
	iv: string;
	ciphertext: string;
	verifier: string;
	/** Legacy v1/early-v2 field only; omitted on all newly written payloads. */
	plaintextHash?: string;
	createdAt: string;
	updatedAt: string;
	kdf?: KdfInfo;
}

export interface RuntimeNoteState {
	id: string;
	locked: boolean;
	dirty: boolean;
	plaintext?: string;
	cryptoKey?: CryptoKey;
	idleLockTimer?: number;
	fastSyncTimer?: number;
	safeBackupTimer?: number;
	lastActivity?: number;
}

export interface EncryptionResult {
	payload: EncPayload;
	cryptoKey: CryptoKey;
}

export interface DecryptionResult {
	plaintext: string;
	cryptoKey: CryptoKey;
}

export type PayloadSource = "primary" | "safe" | "safe-bak1";

export interface PayloadCandidate {
	source: PayloadSource;
	payload: EncPayload;
}