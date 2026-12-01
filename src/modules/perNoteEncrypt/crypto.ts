import type { CryptoKey } from "./polyfill";
import {
	AES_KEY_LENGTH,
	ENC_VERSION,
	PBKDF2_HASH,
	PBKDF2_ITERATIONS,
	type DecryptionResult,
	type EncPayload,
	type EncryptionResult,
	type KdfHash,
	type KdfInfo,
} from "./types";

const VERIFY_STRING = "WOP_VERIFY_V2";

function encoder(): TextEncoder {
	return new TextEncoder();
}

function decoder(): TextDecoder {
	return new TextDecoder();
}

export function bytesToBase64(bytes: Uint8Array): string {
	return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

export function base64ToBytes(value: string): Uint8Array {
	const buf = Buffer.from(value, "base64");
	return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
}

export function stringToBytes(value: string): Uint8Array {
	return encoder().encode(value);
}

export function bytesToString(bytes: Uint8Array): string {
	return decoder().decode(bytes);
}

export function randomBytes(length: number): Uint8Array {
	const bytes = new Uint8Array(length);
	crypto.getRandomValues(bytes);
	return bytes;
}

export function uuid(): string {
	return crypto.randomUUID();
}

function normalizeKdf(kdf?: KdfInfo): KdfInfo {
	const hash: KdfHash =
		kdf?.hash === "SHA-384" || kdf?.hash === "SHA-512" || kdf?.hash === "SHA-256"
			? kdf.hash
			: PBKDF2_HASH;
	const iterations =
		typeof kdf?.iterations === "number" &&
		Number.isFinite(kdf.iterations) &&
		kdf.iterations >= 10_000
			? Math.floor(kdf.iterations)
			: PBKDF2_ITERATIONS;

	return {
		algorithm: "PBKDF2",
		hash,
		iterations,
	};
}

function buildPayloadAad(version: number, id: string, kdf: KdfInfo): Uint8Array {
	return stringToBytes(
		JSON.stringify({
			version,
			id,
			kdf: {
				algorithm: kdf.algorithm,
				hash: kdf.hash,
				iterations: kdf.iterations,
			},
		}),
	);
}

export async function deriveKey(
	password: string,
	salt: Uint8Array,
	kdf?: KdfInfo,
): Promise<CryptoKey> {
	const resolved = normalizeKdf(kdf);
	const baseKey = await crypto.subtle.importKey(
		"raw",
		stringToBytes(password),
		"PBKDF2",
		false,
		["deriveKey"],
	);

	return crypto.subtle.deriveKey(
		{
			name: "PBKDF2",
			hash: resolved.hash,
			iterations: resolved.iterations,
			salt,
		},
		baseKey,
		{
			name: "AES-GCM",
			length: AES_KEY_LENGTH,
		},
		false,
		["encrypt", "decrypt"],
	);
}

async function encryptText(
	key: CryptoKey,
	plaintext: string,
	additionalData?: Uint8Array,
): Promise<{
	iv: Uint8Array;
	ciphertext: Uint8Array;
}> {
	const iv = randomBytes(12);
	const params: AesGcmParams = additionalData
		? { name: "AES-GCM", iv, additionalData }
		: { name: "AES-GCM", iv };

	const encrypted = await crypto.subtle.encrypt(
		params,
		key,
		stringToBytes(plaintext),
	);

	return {
		iv,
		ciphertext: new Uint8Array(encrypted),
	};
}

async function decryptText(
	key: CryptoKey,
	iv: Uint8Array,
	ciphertext: Uint8Array,
	additionalData?: Uint8Array,
): Promise<string> {
	const params: AesGcmParams = additionalData
		? { name: "AES-GCM", iv, additionalData }
		: { name: "AES-GCM", iv };

	const decrypted = await crypto.subtle.decrypt(
		params,
		key,
		ciphertext,
	);

	return bytesToString(new Uint8Array(decrypted));
}

async function decryptTextWithLegacyFallback(
	key: CryptoKey,
	iv: Uint8Array,
	ciphertext: Uint8Array,
	aad: Uint8Array,
): Promise<string> {
	try {
		return await decryptText(key, iv, ciphertext, aad);
	} catch {
		// Backward-compatible fallback for older payloads encrypted without AAD.
		return decryptText(key, iv, ciphertext);
	}
}

export async function encryptPayload(
	id: string,
	plaintext: string,
	password: string,
	createdAt?: string,
): Promise<EncryptionResult> {
	const salt = randomBytes(16);
	const kdf: KdfInfo = {
		algorithm: "PBKDF2",
		hash: PBKDF2_HASH,
		iterations: PBKDF2_ITERATIONS,
	};
	const aad = buildPayloadAad(ENC_VERSION, id, kdf);
	const key = await deriveKey(password, salt, kdf);

	const payloadEnc = await encryptText(key, plaintext, aad);
	const verifierEnc = await encryptText(key, VERIFY_STRING, aad);

	const now = new Date().toISOString();

	return {
		cryptoKey: key,
		payload: {
			version: ENC_VERSION,
			id,
			salt: bytesToBase64(salt),
			iv: bytesToBase64(payloadEnc.iv),
			ciphertext: bytesToBase64(payloadEnc.ciphertext),
			verifier: JSON.stringify({
				iv: bytesToBase64(verifierEnc.iv),
				data: bytesToBase64(verifierEnc.ciphertext),
			}),
			createdAt: createdAt ?? now,
			updatedAt: now,
			kdf,
		},
	};
}

export async function decryptPayload(
	payload: EncPayload,
	password: string,
): Promise<DecryptionResult> {
	const salt = base64ToBytes(payload.salt);
	const kdf = normalizeKdf(payload.kdf);
	const key = await deriveKey(password, salt, kdf);
	const aad = buildPayloadAad(payload.version, payload.id, kdf);

	let verifier: { iv?: unknown; data?: unknown };
	try {
		verifier = JSON.parse(payload.verifier) as { iv?: unknown; data?: unknown };
	} catch {
		throw new Error("Invalid payload verifier");
	}

	if (typeof verifier.iv !== "string" || typeof verifier.data !== "string") {
		throw new Error("Invalid payload verifier");
	}

	const verifierText = await decryptTextWithLegacyFallback(
		key,
		base64ToBytes(verifier.iv),
		base64ToBytes(verifier.data),
		aad,
	);

	if (verifierText !== VERIFY_STRING) {
		throw new Error("Invalid password");
	}

	const plaintext = await decryptTextWithLegacyFallback(
		key,
		base64ToBytes(payload.iv),
		base64ToBytes(payload.ciphertext),
		aad,
	);

	return {
		plaintext,
		cryptoKey: key,
	};
}

export async function encryptWithExistingKey(
	plaintext: string,
	key: CryptoKey,
	existing: EncPayload,
): Promise<EncPayload> {
	const kdf = normalizeKdf(existing.kdf);
	const version = existing.version || ENC_VERSION;
	const aad = buildPayloadAad(version, existing.id, kdf);
	const payloadEnc = await encryptText(key, plaintext, aad);

	// Omit cleartext plaintextHash from newly written payloads.
	return {
		version,
		id: existing.id,
		salt: existing.salt,
		iv: bytesToBase64(payloadEnc.iv),
		ciphertext: bytesToBase64(payloadEnc.ciphertext),
		verifier: existing.verifier,
		createdAt: existing.createdAt,
		updatedAt: new Date().toISOString(),
		kdf,
	};
}

export async function reencryptPayload(
	payload: EncPayload,
	plaintext: string,
	newPassword: string,
): Promise<EncryptionResult> {
	return encryptPayload(
		payload.id,
		plaintext,
		newPassword,
		payload.createdAt,
	);
}