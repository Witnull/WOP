import type { Editor, EditorPosition } from "obsidian";

/** Match fence character and length; a triple backtick inside a tilde fence cannot close it. */
export function isInsideCode(editor: Editor, position: EditorPosition): boolean {
    let fence: { char: string; length: number } | null = null;
    for (let line = 0; line <= position.line; line++) {
        const text = editor.getLine(line);
        const match = text.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
        if (!match) continue;
        const marker = match[1]!;
        if (!fence) fence = { char: marker[0]!, length: marker.length };
        else if (marker[0] === fence.char && marker.length >= fence.length && !match[2]?.trim()) fence = null;
        if (line === position.line) return true;
    }
    if (fence) return true;
    let inlineLength = 0;
    const prefix = editor.getLine(position.line).slice(0, position.ch);
    for (const match of prefix.matchAll(/`+/g)) {
        if (!inlineLength) inlineLength = match[0].length;
        else if (inlineLength === match[0].length) inlineLength = 0;
    }
    return inlineLength > 0;
}

export function isInsideLink(prefix: string): boolean {
    return prefix.lastIndexOf("[") > prefix.lastIndexOf("]")
        || /\]\([^)]*$/.test(prefix) || /(?:https?:\/\/|www\.)\S*$/.test(prefix);
}
