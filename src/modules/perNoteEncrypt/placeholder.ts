import { TFile } from "obsidian";
import { ENC_VERSION, PLACEHOLDER_MARKER } from "./types";

const FRONTMATTER_REGEX = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const ENCRYPTED_FLAG_REGEX = /^wopEncrypted\s*:\s*true\s*$/m;
const EXACT_MARKER_LINE = `<!-- ${PLACEHOLDER_MARKER} -->`;

export function buildPlaceholder(updatedAt?: string): string {
	return `---
wopEncrypted: true
wopVersion: ${ENC_VERSION}
---

# Encrypted note

${EXACT_MARKER_LINE}

This note is encrypted with AES-256-GCM.

Unlock it from the view header button, the editor menu, or the command palette.

Last updated: ${updatedAt ?? "Unknown"}
`;
}

export function isPlaceholder(content: string): boolean {
	const frontmatterMatch = FRONTMATTER_REGEX.exec(content);
	if (!frontmatterMatch) {
		return false;
	}
	const frontmatterBody = frontmatterMatch[1];
	if (frontmatterBody === undefined || !ENCRYPTED_FLAG_REGEX.test(frontmatterBody)) {
		return false;
	}

	const body = content.slice(frontmatterMatch[0].length);
	return body.split(/\r?\n/).some((line) => line.trim() === EXACT_MARKER_LINE);
}

export function isMarkdown(file: TFile | null): file is TFile {
	return file !== null && file.extension.toLowerCase() === "md";
}