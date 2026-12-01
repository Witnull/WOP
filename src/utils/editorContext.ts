import type { Editor, EditorPosition } from "obsidian";

/** Match fence character and length; a triple backtick inside a tilde fence cannot close it. */
export function isInsideCode(editor: Editor, position: EditorPosition): boolean {
    let fence: { char: string; length: number } | null = null;
    for (let line = 0; line <= position.line; line++) {
        const text = editor.getLine(line).replace(/^\s*(?:>\s*)+/, "");
        const match = text.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
        if (!match) continue;
        const marker = match[1]!;
        const info = match[2] ?? "";
        if (!fence) {
            if (marker[0] === "`" && info.includes("`")) continue;
            fence = { char: marker[0]!, length: marker.length };
        } else if (marker[0] === fence.char && marker.length >= fence.length && !info.trim()) {
            fence = null;
        }
        if (line === position.line) return true;
    }
    if (fence) return true;
    let inlineLength = 0;
    const prefix = editor.getLine(position.line).slice(0, position.ch);
    let i = 0;
    while (i < prefix.length) {
        if (inlineLength === 0 && prefix[i] === "\\") {
            i += 2;
            continue;
        }
        if (prefix[i] === "`") {
            let run = 0;
            while (i + run < prefix.length && prefix[i + run] === "`") {
                run++;
            }
            if (!inlineLength) {
                inlineLength = run;
            } else if (inlineLength === run) {
                inlineLength = 0;
            }
            i += run;
            continue;
        }
        i++;
    }
    return inlineLength > 0;
}

export function isInsideLink(prefix: string): boolean {
    const stack: Array<"wikilink" | "bracket"> = [];
    let i = 0;
    while (i < prefix.length) {
        if (prefix[i] === "\\") {
            i += 2;
            continue;
        }
        if (prefix[i] === "[") {
            if (prefix[i + 1] === "[" && stack[stack.length - 1] !== "wikilink") {
                stack.push("wikilink");
                i += 2;
                continue;
            }
            stack.push("bracket");
            i += 1;
            continue;
        }
        if (prefix[i] === "]") {
            if (prefix[i + 1] === "]" && stack[stack.length - 1] === "wikilink") {
                stack.pop();
                i += 2;
                continue;
            }
            if (stack[stack.length - 1] === "bracket") {
                stack.pop();
                i += 1;
                continue;
            }
        }
        i++;
    }
    return stack.length > 0
        || /\]\([^)]*$/.test(prefix)
        || /(?:https?:\/\/|www\.)\S*$/.test(prefix);
}
