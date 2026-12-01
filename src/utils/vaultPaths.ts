import { TFolder, normalizePath, type Vault } from "obsidian";

const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?=\.|$)/i;

/** Accept vault-relative folders only; an empty path denotes the vault root. */
export function vaultFolder(value: string): string {
    const trimmed = value.trim();
    if (!trimmed || trimmed === "/") {
        return "";
    }
    const path = trimmed.replace(/\\/g, "/");
    const segments = path.split("/");
    if (
        /^[a-z]:/i.test(path)
        || path.startsWith("/")
        || segments.includes("..")
        || segments.includes(".")
    ) {
        throw new Error("Choose a folder inside the vault.");
    }
    return normalizePath(path).replace(/^\/+|\/+$/g, "");
}

export async function ensureVaultFolder(vault: Vault, value: string): Promise<string> {
    const folder = vaultFolder(value);
    let current = "";
    for (const segment of folder.split("/").filter(Boolean)) {
        current = current ? `${current}/${segment}` : segment;
        const existing = vault.getAbstractFileByPath(current);
        if (existing && !(existing instanceof TFolder)) {
            throw new Error(`Cannot create folder: '${current}' is a file.`);
        }
        if (!existing) {
            try {
                await vault.createFolder(current);
            } catch (error) {
                // Another module may have created the folder while we awaited I/O.
                if (!(vault.getAbstractFileByPath(current) instanceof TFolder)) throw error;
            }
        }
    }
    return folder;
}

export function safeNoteTitle(value: string, fallback = "Untitled"): string {
    const title = value
        .replace(/[\\/:*?"<>|\[\]#^\u0000-\u001f]/g, " ")
        .replace(/\s+/g, " ")
        .replace(/^[. ]+|[. ]+$/g, "")
        .slice(0, 180)
        .replace(/[. ]+$/g, "")
        .trim();
    if (!title) {
        return fallback;
    }
    if (WINDOWS_RESERVED_NAME_RE.test(title)) {
        return title.replace(WINDOWS_RESERVED_NAME_RE, "$1_");
    }
    return title;
}

export function notePath(folder: string, name: string): string {
    return folder ? `${folder}/${name}` : name;
}
