import { App, Editor, MarkdownPostProcessorContext, MarkdownRenderChild, Menu, Notice } from "obsidian";
import type { CodeExecutorSettings } from "./settings";

interface CodeExecutorPluginApi {
    app: App;
    registerMarkdownCodeBlockProcessor: (
        language: string,
        handler: (source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) => void | Promise<void>,
    ) => void;
    registerEvent: (eventRef: unknown) => void;
    settings: {
        codeExecutor: CodeExecutorSettings;
    };
}

interface ConsoleProxy {
    log: (...args: unknown[]) => void;
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
}

interface InputSpec {
    key: string;
    defaultValue: string;
}

interface ParsedExecutorSource {
    executableSource: string;
    title: string;
    inputSpecs: InputSpec[];
    disableInputs: boolean;
}

class CodeExecutorRenderChild extends MarkdownRenderChild {
    private readonly onUnloadCallback: () => void;

    constructor(containerEl: HTMLElement, onUnloadCallback: () => void) {
        super(containerEl);
        this.onUnloadCallback = onUnloadCallback;
    }

    override onunload(): void {
        this.onUnloadCallback();
    }
}

const VALID_GROUPED_NUMBER_RE = /^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
const VALID_PLAIN_NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

function formatValue(value: unknown, seen: WeakSet<object> = new WeakSet()): string {
    if (value === undefined) {
        return "undefined";
    }

    if (value === null) {
        return "null";
    }

    if (typeof value === "string") {
        return value;
    }

    if (typeof value === "number") {
        if (Number.isNaN(value)) {
            return "NaN";
        }
        if (!Number.isFinite(value)) {
            return String(value);
        }
    }

    if (typeof value === "boolean" || typeof value === "bigint" || typeof value === "symbol") {
        return String(value);
    }

    if (typeof value === "function") {
        return value.name ? `[Function ${value.name}]` : "[Function anonymous]";
    }

    if (value instanceof Error) {
        return value.message ? `${value.name}: ${value.message}` : value.name;
    }

    if (value instanceof RegExp) {
        return value.toString();
    }

    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
    }

    if (value instanceof Promise) {
        return "[Promise]";
    }

    if (value instanceof Map) {
        if (seen.has(value)) {
            return "[Circular Map]";
        }
        seen.add(value);
        const entries = Array.from(value.entries())
            .map(([k, v]) => `${formatValue(k, seen)} => ${formatValue(v, seen)}`)
            .join(", ");
        return `Map(${value.size}) { ${entries} }`;
    }

    if (value instanceof Set) {
        if (seen.has(value)) {
            return "[Circular Set]";
        }
        seen.add(value);
        const items = Array.from(value.values())
            .map((v) => formatValue(v, seen))
            .join(", ");
        return `Set(${value.size}) { ${items} }`;
    }

    try {
        const serialized = JSON.stringify(value, null, 2);
        if (typeof serialized === "string") {
            return serialized;
        }
    } catch {
        // Fallback to String conversion below.
    }

    try {
        return String(value);
    } catch {
        return "[Unprintable value]";
    }
}

function normalizeLookupKey(value: string): string {
    return value.replace(/[^a-zA-Z0-9]+/g, "").toLowerCase();
}

function createInputLookupProxy(values: Record<string, string>): Record<string, string> {
    const canonical = new Map<string, string>();
    Object.entries(values).forEach(([key, val]) => {
        canonical.set(normalizeLookupKey(key), val);
    });

    return new Proxy(values, {
        get(target, prop: string | symbol): unknown {
            if (typeof prop !== "string") {
                return Reflect.get(target, prop);
            }

            if (Object.prototype.hasOwnProperty.call(target, prop)) {
                return target[prop];
            }

            const normalized = normalizeLookupKey(prop);
            if (canonical.has(normalized)) {
                return canonical.get(normalized);
            }

            return undefined;
        },
    });
}

function parseNumericCandidate(value: string): string | null {
    const trimmed = value.trim();
    if (!trimmed) {
        return null;
    }

    if (VALID_GROUPED_NUMBER_RE.test(trimmed)) {
        return trimmed.replace(/,/g, "");
    }

    if (VALID_PLAIN_NUMBER_RE.test(trimmed)) {
        return trimmed;
    }

    return null;
}

function formatNumericWithSeparators(value: string): string | null {
    const parsed = parseNumericCandidate(value);
    if (!parsed) {
        return null;
    }

    const sign = parsed.startsWith("-") ? "-" : "";
    const unsigned = sign ? parsed.slice(1) : parsed;
    const [integerPartRaw, fractionPart] = unsigned.split(".");
    const integerPart = (integerPartRaw ?? "0").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return fractionPart !== undefined ? `${sign}${integerPart}.${fractionPart}` : `${sign}${integerPart}`;
}

function splitTopLevelCommas(raw: string): string[] {
    const chunks: string[] = [];
    let current = "";
    let quote: "'" | '"' | null = null;
    let escaped = false;
    let bracketDepth = 0;
    let braceDepth = 0;
    let parenDepth = 0;

    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i] ?? "";

        if (quote !== null) {
            current += ch;
            if (escaped) {
                escaped = false;
            } else if (ch === "\\") {
                escaped = true;
            } else if (ch === quote) {
                quote = null;
            }
            continue;
        }

        if (ch === "'" || ch === '"') {
            quote = ch;
            current += ch;
            continue;
        }

        if (ch === "[") {
            bracketDepth++;
            current += ch;
            continue;
        }
        if (ch === "]" && bracketDepth > 0) {
            bracketDepth--;
            current += ch;
            continue;
        }
        if (ch === "{") {
            braceDepth++;
            current += ch;
            continue;
        }
        if (ch === "}" && braceDepth > 0) {
            braceDepth--;
            current += ch;
            continue;
        }
        if (ch === "(") {
            parenDepth++;
            current += ch;
            continue;
        }
        if (ch === ")" && parenDepth > 0) {
            parenDepth--;
            current += ch;
            continue;
        }

        if (ch === "," && bracketDepth === 0 && braceDepth === 0 && parenDepth === 0) {
            const trimmed = current.trim();
            if (trimmed) {
                chunks.push(trimmed);
            }
            current = "";
            continue;
        }

        current += ch;
    }

    const tail = current.trim();
    if (tail) {
        chunks.push(tail);
    }

    return chunks;
}

function stripMatchingQuotes(value: string): string {
    if (
        value.length >= 2 &&
        ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
    ) {
        return value.slice(1, -1);
    }
    return value;
}

function isWrappedInBrackets(value: string): boolean {
    if (value.length < 2) {
        return false;
    }
    return (
        (value.startsWith("[") && value.endsWith("]")) ||
        (value.startsWith("{") && value.endsWith("}")) ||
        (value.startsWith("(") && value.endsWith(")"))
    );
}

function formatInputDefaultForDirective(value: string): string {
    if (!value) {
        return "";
    }
    if (!value.includes(",")) {
        return value;
    }
    if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")) ||
        isWrappedInBrackets(value)
    ) {
        return value;
    }
    return JSON.stringify(value);
}

export class CodeExecutorModule {
    private readonly plugin: CodeExecutorPluginApi;
    private nextCardId = 1;

    constructor(plugin: CodeExecutorPluginApi) {
        this.plugin = plugin;
    }

    register(): void {
        const language = this.plugin.settings.codeExecutor.codeBlockLanguage;
        this.plugin.registerMarkdownCodeBlockProcessor(language, (source, el, ctx) => {
            this.renderExecutor(source, el, ctx);
        });

        this.plugin.registerEvent(
            this.plugin.app.workspace.on("editor-menu", (menu: Menu, editor: Editor) => {
                this.onEditorMenu(menu, editor);
            }),
        );
    }

    private onEditorMenu(menu: Menu, editor: Editor): void {
        if (!this.plugin.settings.codeExecutor.enabled) {
            return;
        }

        const selection = editor.getSelection();
        if (!selection.trim()) {
            return;
        }

        if (!this.isSelectionInsideExecutorBlock(editor)) {
            return;
        }

        const replacement = this.convertConstSelectionToInputsDirective(selection);
        if (!replacement) {
            return;
        }

        menu.addItem((item) => {
            item
                .setTitle("Code executor: Convert const to @inputs")
                .setIcon("wand-sparkles")
                .onClick(() => {
                    editor.replaceSelection(replacement);
                    new Notice("Converted const declaration(s) to @inputs.");
                });
        });
    }

    private isSelectionInsideExecutorBlock(editor: Editor): boolean {
        const targetLanguage = this.plugin.settings.codeExecutor.codeBlockLanguage.trim().toLowerCase();
        if (!targetLanguage) {
            return false;
        }

        const from = editor.getCursor("from");
        const to = editor.getCursor("to");
        const startLine = Math.min(from.line, to.line);
        const endLine = Math.max(from.line, to.line);

        let inFence = false;
        let fenceChar = "";
        let fenceLength = 0;
        let fenceLang = "";
        let openLine = -1;

        const totalLines = editor.lineCount();
        for (let lineIdx = 0; lineIdx < totalLines; lineIdx++) {
            const text = editor.getLine(lineIdx);
            if (!inFence) {
                const openMatch = text.match(/^\s*(`{3,}|~{3,})\s*([^\s`~]*)/);
                if (openMatch) {
                    const marker = openMatch[1] ?? "";
                    inFence = true;
                    fenceChar = marker[0] ?? "`";
                    fenceLength = marker.length;
                    fenceLang = (openMatch[2] ?? "").trim().toLowerCase();
                    openLine = lineIdx;
                }
                continue;
            }

            const trimmed = text.trim();
            const isClosingFence =
                trimmed.length >= fenceLength && [...trimmed].every((ch) => ch === fenceChar);

            if (isClosingFence) {
                if (startLine > openLine && endLine < lineIdx) {
                    return fenceLang === targetLanguage;
                }
                inFence = false;
                fenceChar = "";
                fenceLength = 0;
                fenceLang = "";
                openLine = -1;
                if (lineIdx >= endLine) {
                    return false;
                }
            }
        }

        if (inFence && startLine > openLine && endLine < totalLines) {
            return fenceLang === targetLanguage;
        }

        return false;
    }

    private renderExecutor(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext): void {
        if (!this.plugin.settings.codeExecutor.enabled) {
            el.empty();
            const preEl = el.createEl("pre");
            preEl.createEl("code", { text: source });
            return;
        }

        el.empty();
        const cardId = this.nextCardId++;
        const parsed = this.parseExecutorSource(source);
        const cardEl = el.createDiv({ cls: "wop-exec" });

        let isMounted = true;
        let currentRunId = 0;
        let activeController: AbortController | null = null;

        ctx.addChild(
            new CodeExecutorRenderChild(cardEl, () => {
                isMounted = false;
                currentRunId++;
                activeController?.abort();
                activeController = null;
            }),
        );

        const headerEl = cardEl.createDiv({ cls: "wop-exec-header" });
        const titleEl = headerEl.createDiv({ cls: "wop-exec-title" });
        titleEl.setText(parsed.title || "Code executor");

        const headerActionsEl = headerEl.createDiv({ cls: "wop-exec-header-actions" });
        const toggleBtn = headerActionsEl.createEl("button", {
            text: this.plugin.settings.codeExecutor.autoShowCard ? "Hide" : "Show",
            cls: "wop-exec-toggle",
        });

        const bodyEl = cardEl.createDiv({ cls: "wop-exec-body" });
        const controlsEl = bodyEl.createDiv({ cls: "wop-exec-controls" });

        const inputValues: Record<string, string> = {};
        if (!parsed.disableInputs) {
            if (parsed.inputSpecs.length === 0) {
                const inputEl = controlsEl.createEl("input", {
                    type: "text",
                    placeholder: "Input value",
                    cls: "wop-exec-input",
                });
                inputValues.input = "";
                this.bindInputFormatting(inputEl, "input", inputValues, "");
            } else {
                parsed.inputSpecs.forEach((spec, index) => {
                    const inputId = `wop-exec-input-${cardId}-${index}-${spec.key}`;
                    const fieldEl = controlsEl.createDiv({ cls: "wop-exec-field" });
                    const labelEl = fieldEl.createEl("label", {
                        cls: "wop-exec-field-label",
                        text: spec.key,
                    });
                    labelEl.htmlFor = inputId;
                    const inputEl = fieldEl.createEl("input", {
                        type: "text",
                        placeholder: spec.defaultValue || spec.key,
                        cls: "wop-exec-input",
                    });
                    inputEl.id = inputId;
                    this.bindInputFormatting(inputEl, spec.key, inputValues, spec.defaultValue);
                });
            }
        }

        const outputActionsEl = bodyEl.createDiv({ cls: "wop-exec-output-actions" });
        const runBtnParent =
            this.plugin.settings.codeExecutor.activateButtonPlacement === "header"
                ? headerActionsEl
                : outputActionsEl;
        const runBtn = runBtnParent.createEl("button", {
            text: "Activate",
            cls: "mod-cta wop-exec-run",
        });

        const outputWrapEl = bodyEl.createDiv({ cls: "wop-exec-output-wrap" });
        const outputLabelEl = outputWrapEl.createDiv({ cls: "wop-exec-output-label" });
        outputLabelEl.setText("Console");
        const outputEl = outputWrapEl.createEl("pre", { cls: "wop-exec-output" });

        let isExpanded = this.plugin.settings.codeExecutor.autoShowCard;
        if (!isExpanded) {
            bodyEl.addClass("is-collapsed");
        }

        toggleBtn.addEventListener("click", () => {
            isExpanded = !isExpanded;
            bodyEl.toggleClass("is-collapsed", !isExpanded);
            toggleBtn.setText(isExpanded ? "Hide" : "Show");
        });

        runBtn.addEventListener("click", () => {
            if (!isMounted) {
                return;
            }

            if (!isExpanded) {
                isExpanded = true;
                bodyEl.removeClass("is-collapsed");
                toggleBtn.setText("Hide");
            }

            currentRunId++;
            const runId = currentRunId;
            activeController?.abort();
            const controller = new AbortController();
            activeController = controller;

            const isStale = (): boolean =>
                !isMounted || runId !== currentRunId || !outputEl.isConnected;

            void this.executeSource(
                parsed.executableSource,
                inputValues,
                outputEl,
                controller.signal,
                isStale,
            ).finally(() => {
                if (activeController === controller) {
                    activeController = null;
                }
            });
        });
    }

    private async executeSource(
        source: string,
        inputValues: Record<string, string>,
        outputEl: HTMLElement,
        signal: AbortSignal,
        isStale: () => boolean,
    ): Promise<void> {
        if (isStale()) {
            return;
        }

        outputEl.setText("");

        const lines: string[] = [];
        const maxLines = this.plugin.settings.codeExecutor.maxOutputLines;

        const appendLine = (line: string): void => {
            if (isStale()) {
                return;
            }
            lines.push(line);
            if (lines.length > maxLines) {
                lines.splice(0, lines.length - maxLines);
            }
            outputEl.setText(lines.join("\n"));
        };

        const proxy: ConsoleProxy = {
            log: (...args) => appendLine(args.map((arg) => formatValue(arg)).join(" ")),
            info: (...args) => appendLine(args.map((arg) => formatValue(arg)).join(" ")),
            warn: (...args) => appendLine(`WARN: ${args.map((arg) => formatValue(arg)).join(" ")}`),
            error: (...args) => appendLine(`ERROR: ${args.map((arg) => formatValue(arg)).join(" ")}`),
        };

        try {
            const fn = new Function(
                "input",
                "inputs",
                "console",
                "signal",
                `"use strict";\n${source}`,
            ) as (
                inputValue: string,
                inputsMap: Record<string, string>,
                scopedConsole: ConsoleProxy,
                abortSignal: AbortSignal,
            ) => unknown;

            const snapshot = { ...inputValues };
            const legacyInput = snapshot.input ?? "";
            const proxiedInputs = createInputLookupProxy(snapshot);
            const result = await Promise.resolve(fn(legacyInput, proxiedInputs, proxy, signal));

            if (isStale()) {
                return;
            }

            if (result !== undefined) {
                appendLine(`=> ${formatValue(result)}`);
            }
        } catch (error) {
            if (isStale()) {
                return;
            }
            appendLine(`ERROR: ${formatValue(error)}`);
            new Notice("Code executor failed. Check output panel for details.");
        }
    }

    private parseExecutorSource(source: string): ParsedExecutorSource {
        const lines = source.split("\n");
        let title = "Code executor";
        let disableInputs = false;
        let parsedSpecs: InputSpec[] = [];

        for (const line of lines) {
            const trimmed = line.trim();

            const titleMatch = trimmed.match(/^\/\/\s*@title\s*:?[ \t]*(.+)$/i);
            if (titleMatch) {
                const parsedTitle = (titleMatch[1] ?? "").trim();
                if (parsedTitle) {
                    title = parsedTitle;
                }
                continue;
            }

            const inputsMatch = trimmed.match(/^\/\/\s*@inputs\s*:\s*(.+)$/i);
            if (!inputsMatch) {
                continue;
            }

            const rawValue = (inputsMatch[1] ?? "").trim();
            if (!rawValue) {
                continue;
            }

            if (rawValue.toLowerCase() === "none") {
                disableInputs = true;
                parsedSpecs = [];
                continue;
            }

            disableInputs = false;
            const specsOnLine = splitTopLevelCommas(rawValue)
                .map((chunk) => {
                    const eqIndex = chunk.indexOf("=");
                    if (eqIndex < 0) {
                        return { key: this.toSafeInputKey(chunk), defaultValue: "" };
                    }

                    const key = this.toSafeInputKey(chunk.slice(0, eqIndex).trim());
                    const rawDefault = chunk.slice(eqIndex + 1).trim();
                    const defaultValue = stripMatchingQuotes(rawDefault);
                    return { key, defaultValue };
                })
                .filter((spec) => spec.key.length > 0);

            parsedSpecs.push(...specsOnLine);
        }

        return {
            executableSource: source,
            title,
            inputSpecs: this.uniqueInputSpecs(parsedSpecs),
            disableInputs,
        };
    }

    private toSafeInputKey(value: string): string {
        return value
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_]+/g, "_")
            .replace(/^_+|_+$/g, "");
    }

    private uniqueInputSpecs(specs: InputSpec[]): InputSpec[] {
        const seen = new Set<string>();
        const unique: InputSpec[] = [];

        for (const spec of specs) {
            if (!spec.key || seen.has(spec.key)) {
                continue;
            }
            seen.add(spec.key);
            unique.push(spec);
        }

        return unique;
    }

    private bindInputFormatting(
        inputEl: HTMLInputElement,
        key: string,
        inputValues: Record<string, string>,
        initialValue: string,
    ): void {
        const normalizedInitial = parseNumericCandidate(initialValue) ?? initialValue;
        inputValues[key] = normalizedInitial;
        inputEl.value = formatNumericWithSeparators(initialValue) ?? initialValue;

        inputEl.addEventListener("focus", () => {
            const parsed = parseNumericCandidate(inputEl.value);
            if (parsed !== null) {
                inputEl.value = parsed;
            }
        });

        inputEl.addEventListener("input", () => {
            const parsed = parseNumericCandidate(inputEl.value);
            inputValues[key] = parsed ?? inputEl.value;
        });

        inputEl.addEventListener("blur", () => {
            const parsed = parseNumericCandidate(inputEl.value);
            if (parsed !== null) {
                inputValues[key] = parsed;
                inputEl.value = formatNumericWithSeparators(parsed) ?? parsed;
                return;
            }
            inputValues[key] = inputEl.value;
        });
    }

    private convertConstSelectionToInputsDirective(selection: string): string | null {
        const lines = selection.split("\n");
        const orderedKeys: string[] = [];
        const valueByKey = new Map<string, string>();
        const preservedLines: string[] = [];
        let matchedConstCount = 0;

        const pushEntry = (key: string, value: string): void => {
            if (!key) {
                return;
            }
            if (!valueByKey.has(key)) {
                orderedKeys.push(key);
                valueByKey.set(key, value);
                return;
            }

            const prev = valueByKey.get(key) ?? "";
            // Prefer a non-empty default value when multiple candidates exist.
            if (!prev && value) {
                valueByKey.set(key, value);
            }
        };

        const constLineRe = /^const\s+([A-Za-z_$][\w$]*)(?:\s*:[^=;]+)?(?:\s*=\s*([^;\n]+))?\s*;?$/;

        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) {
                preservedLines.push(rawLine);
                continue;
            }

            const inputsDirective = line.match(/^\/\/\s*@inputs\s*:\s*(.+)$/i);
            if (inputsDirective) {
                const body = (inputsDirective[1] ?? "").trim();
                if (body.toLowerCase() === "none") {
                    continue;
                }

                splitTopLevelCommas(body).forEach((chunk) => {
                    const eqIndex = chunk.indexOf("=");
                    if (eqIndex < 0) {
                        const key = this.toSafeInputKey(chunk);
                        pushEntry(key, "");
                        return;
                    }

                    const key = this.toSafeInputKey(chunk.slice(0, eqIndex));
                    const value = stripMatchingQuotes(chunk.slice(eqIndex + 1).trim());
                    pushEntry(key, value);
                });
                continue;
            }

            const constMatch = line.match(constLineRe);
            if (constMatch) {
                const key = this.toSafeInputKey(constMatch[1] ?? "");
                if (key) {
                    const rawDefault = (constMatch[2] ?? "").trim();
                    const isQuoted =
                        rawDefault.length >= 2 &&
                        ((rawDefault.startsWith('"') && rawDefault.endsWith('"')) ||
                            (rawDefault.startsWith("'") && rawDefault.endsWith("'")));
                    const value = isQuoted ? stripMatchingQuotes(rawDefault) : rawDefault;
                    pushEntry(key, value);
                    matchedConstCount++;
                    continue;
                }
            }

            preservedLines.push(rawLine);
        }

        if (matchedConstCount === 0 || orderedKeys.length === 0) {
            return null;
        }

        const merged = orderedKeys.map((key) => {
            const value = valueByKey.get(key) ?? "";
            const formatted = formatInputDefaultForDirective(value);
            return formatted ? `${key}=${formatted}` : key;
        });

        const directive = `// @inputs: ${merged.join(", ")}`;
        if (preservedLines.length === 0) {
            return directive;
        }

        return [directive, ...preservedLines].join("\n");
    }
}
