import { App, TAbstractFile, TFile, TFolder, normalizePath as obsidianNormalizePath } from "obsidian";
import type { FileTreeColorSettings } from "./settings";

interface FileTreeColoringPluginApi {
    app: App;
    settings: {
        fileTreeColoring: FileTreeColorSettings;
    };
    saveSettings: () => Promise<void>;
    registerEvent: (eventRef: unknown) => void;
}

interface HslColor {
    hue: number;
    saturation: number;
    lightness: number;
}

interface RgbColor {
    red: number;
    green: number;
    blue: number;
}

const FILE_EXPLORER_CONTAINER_SELECTOR = ".workspace-leaf-content[data-type='file-explorer']";
const FILE_EXPLORER_SELECTOR =
    ".workspace-leaf-content[data-type='file-explorer'] .nav-file-title, .workspace-leaf-content[data-type='file-explorer'] .nav-folder-title";

const SAFE_BG_LIGHTNESS = {
    min: 28,
    max: 72,
};

const SAFE_BG_SATURATION = {
    min: 35,
    max: 90,
};

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

function normalizePath(path: string): string {
    const trimmed = path.trim();
    if (!trimmed || trimmed === "/") {
        return "";
    }
    const normalized = obsidianNormalizePath(trimmed);
    return normalized === "/" ? "" : normalized;
}

function pathSegments(path: string): string[] {
    return normalizePath(path)
        .split("/")
        .map((segment) => segment.trim())
        .filter(Boolean);
}

function folderDepth(path: string): number {
    return Math.max(0, pathSegments(path).length - 1);
}

function rootFolderPath(path: string): string {
    return pathSegments(path)[0] ?? "";
}

function hashString(value: string): number {
    let hash = 0;
    for (let index = 0; index < value.length; index += 1) {
        hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0;
    }
    return hash >>> 0;
}

function hashRatio(value: string): number {
    return hashString(value) / 0xffffffff;
}

function hexToRgb(value: string): RgbColor | null {
    const hex = value.trim().replace(/^#/, "");
    if (!/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(hex)) {
        return null;
    }

    const normalized =
        hex.length === 3
            ? hex
                  .split("")
                  .map((part) => `${part}${part}`)
                  .join("")
            : hex;

    return {
        red: Number.parseInt(normalized.slice(0, 2), 16),
        green: Number.parseInt(normalized.slice(2, 4), 16),
        blue: Number.parseInt(normalized.slice(4, 6), 16),
    };
}

function rgbToHex(color: RgbColor): string {
    const toHex = (component: number): string =>
        clamp(Math.round(component), 0, 255).toString(16).padStart(2, "0");
    return `#${toHex(color.red)}${toHex(color.green)}${toHex(color.blue)}`;
}

function rgbToHsl(color: RgbColor): HslColor {
    const r = color.red / 255;
    const g = color.green / 255;
    const b = color.blue / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const delta = max - min;
    const lightness = (max + min) / 2;

    let hue = 0;
    let saturation = 0;

    if (delta !== 0) {
        saturation = delta / (1 - Math.abs(2 * lightness - 1));
        if (max === r) {
            hue = 60 * (((g - b) / delta) % 6);
        } else if (max === g) {
            hue = 60 * ((b - r) / delta + 2);
        } else {
            hue = 60 * ((r - g) / delta + 4);
        }
    }

    return {
        hue: (hue + 360) % 360,
        saturation: saturation * 100,
        lightness: lightness * 100,
    };
}

function hslToRgb(color: HslColor): RgbColor {
    const hue = ((color.hue % 360) + 360) % 360;
    const saturation = clamp(color.saturation, 0, 100) / 100;
    const lightness = clamp(color.lightness, 0, 100) / 100;

    const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
    const hPrime = hue / 60;
    const x = chroma * (1 - Math.abs((hPrime % 2) - 1));

    let red = 0;
    let green = 0;
    let blue = 0;

    if (hPrime >= 0 && hPrime < 1) {
        red = chroma;
        green = x;
    } else if (hPrime < 2) {
        red = x;
        green = chroma;
    } else if (hPrime < 3) {
        green = chroma;
        blue = x;
    } else if (hPrime < 4) {
        green = x;
        blue = chroma;
    } else if (hPrime < 5) {
        red = x;
        blue = chroma;
    } else {
        red = chroma;
        blue = x;
    }

    const match = lightness - chroma / 2;
    return {
        red: Math.round((red + match) * 255),
        green: Math.round((green + match) * 255),
        blue: Math.round((blue + match) * 255),
    };
}

export function applyColorOpacity(hex: string, opacity: number): string {
    const rgb = hexToRgb(hex);
    if (!rgb) {
        return hex;
    }
    return `rgba(${rgb.red}, ${rgb.green}, ${rgb.blue}, ${clamp(opacity, 0, 1).toFixed(2)})`;
}

function safeBackgroundColor(color: HslColor): string {
    return rgbToHex(
        hslToRgb({
            hue: color.hue,
            saturation: clamp(color.saturation, SAFE_BG_SATURATION.min, SAFE_BG_SATURATION.max),
            lightness: clamp(color.lightness, SAFE_BG_LIGHTNESS.min, SAFE_BG_LIGHTNESS.max),
        }),
    );
}

export function generateRandomFolderColor(): string {
    return safeBackgroundColor({
        hue: Math.floor(Math.random() * 360),
        saturation: SAFE_BG_SATURATION.min + Math.random() * (SAFE_BG_SATURATION.max - SAFE_BG_SATURATION.min),
        lightness: SAFE_BG_LIGHTNESS.min + Math.random() * (SAFE_BG_LIGHTNESS.max - SAFE_BG_LIGHTNESS.min),
    });
}

export class FileTreeColoringModule {
    private destroyed = false;
    private observer: MutationObserver | null = null;
    private observedContainers = new WeakSet<HTMLElement>();
    private scheduled = false;
    private applyRafId: number | null = null;
    private needsFullApply = false;
    private readonly pendingAddedNodes = new Set<HTMLElement>();
    private pendingInitSave = false;
    private initSaveTimer: number | null = null;

    private readonly folderColorCache = new Map<string, string>();
    private readonly textColorCache = new Map<string, string>();

    constructor(private readonly plugin: FileTreeColoringPluginApi) {}

    register(): void {
        this.plugin.app.workspace.onLayoutReady(() => {
            if (this.destroyed) {
                return;
            }
            if (this.plugin.settings.fileTreeColoring.enabled) {
                this.initializeMissingTopLevelColors();
            }
            this.refresh();
        });

        this.plugin.registerEvent(
            this.plugin.app.workspace.on("layout-change", () => {
                if (!this.destroyed && this.plugin.settings.fileTreeColoring.enabled) {
                    this.startObserver();
                    this.scheduleApply(true);
                }
            }),
        );

        this.plugin.registerEvent(
            this.plugin.app.vault.on("rename", (file, oldPath) => {
                this.handleVaultRename(file, oldPath);
            }),
        );
    }

    destroy(): void {
        this.destroyed = true;
        if (this.initSaveTimer !== null) {
            window.clearTimeout(this.initSaveTimer);
            this.initSaveTimer = null;
        }
        this.pendingInitSave = false;
        this.stopObserver();
        this.clearStyles();
        this.folderColorCache.clear();
        this.textColorCache.clear();
    }

    refresh(): void {
        if (this.destroyed) {
            return;
        }
        this.stopObserver();
        this.folderColorCache.clear();
        this.textColorCache.clear();

        if (!this.plugin.settings.fileTreeColoring.enabled) {
            this.clearStyles();
            return;
        }

        this.applyToVisibleItems();
        this.startObserver();
    }

    reapplyStyles(): void {
        if (this.destroyed) {
            return;
        }
        this.folderColorCache.clear();
        this.textColorCache.clear();

        if (!this.plugin.settings.fileTreeColoring.enabled) {
            this.clearStyles();
            return;
        }

        this.startObserver();
        this.scheduleApply(true);
    }

    initializeMissingTopLevelColors(): void {
        const colors = this.plugin.settings.fileTreeColoring.folderColors;
        const seeds = this.plugin.settings.fileTreeColoring.folderSeeds;
        let changed = false;

        const topFolders = this.plugin.app.vault
            .getRoot()
            .children.filter((child): child is TFolder => child instanceof TFolder);

        for (const folder of topFolders) {
            const key = normalizePath(folder.path);
            if (!key || colors[key]) {
                continue;
            }
            const legacySeed = seeds[key];
            colors[key] = legacySeed
                ? safeBackgroundColor(this.createBaseHsl(`${key}:${legacySeed}`))
                : generateRandomFolderColor();
            changed = true;
        }

        if (changed) {
            void this.plugin.saveSettings();
        }
    }

    getMainFolderColor(folderPath: string): string {
        const normalized = normalizePath(folderPath);
        if (!normalized) {
            return safeBackgroundColor(this.createBaseHsl("root"));
        }
        return this.getFolderColor(normalized);
    }

    getFolderTextColor(folderPath: string): string {
        return this.getTextColor(folderPath);
    }

    private handleVaultRename(file: TAbstractFile, oldPath: string): void {
        if (this.destroyed) {
            return;
        }
        if (file instanceof TFolder) {
            const oldKey = normalizePath(oldPath);
            const newKey = normalizePath(file.path);
            const isTopLevelRename =
                Boolean(oldKey) &&
                Boolean(newKey) &&
                oldKey !== newKey &&
                !oldKey.includes("/") &&
                !newKey.includes("/");

            if (isTopLevelRename) {
                const cfg = this.plugin.settings.fileTreeColoring;
                let migrated = false;

                if (Object.prototype.hasOwnProperty.call(cfg.folderColors, oldKey)) {
                    const oldColor = cfg.folderColors[oldKey];
                    if (!cfg.folderColors[newKey] && oldColor !== undefined) {
                        cfg.folderColors[newKey] = oldColor;
                    }
                    delete cfg.folderColors[oldKey];
                    migrated = true;
                }

                if (Object.prototype.hasOwnProperty.call(cfg.folderTextColors, oldKey)) {
                    const oldTextColor = cfg.folderTextColors[oldKey];
                    if (!cfg.folderTextColors[newKey] && oldTextColor !== undefined) {
                        cfg.folderTextColors[newKey] = oldTextColor;
                    }
                    delete cfg.folderTextColors[oldKey];
                    migrated = true;
                }

                if (Object.prototype.hasOwnProperty.call(cfg.folderSeeds, oldKey)) {
                    const oldSeed = cfg.folderSeeds[oldKey];
                    if (!cfg.folderSeeds[newKey] && oldSeed !== undefined) {
                        cfg.folderSeeds[newKey] = oldSeed;
                    }
                    delete cfg.folderSeeds[oldKey];
                    migrated = true;
                }

                if (migrated) {
                    this.scheduleInitSave();
                }
            }

            this.folderColorCache.clear();
            this.textColorCache.clear();
            if (this.plugin.settings.fileTreeColoring.enabled) {
                this.scheduleApply(true);
            }
        }
    }

    private startObserver(): void {
        if (this.destroyed || !this.plugin.settings.fileTreeColoring.enabled) {
            return;
        }

        const containers = document.querySelectorAll<HTMLElement>(FILE_EXPLORER_CONTAINER_SELECTOR);
        if (containers.length === 0) {
            return;
        }

        if (!this.observer) {
            this.observer = new MutationObserver((mutations) => {
                let found = false;
                for (const m of mutations) {
                    if (m.type === "attributes") {
                        if (m.target instanceof HTMLElement) {
                            this.pendingAddedNodes.add(m.target);
                            found = true;
                        }
                        continue;
                    }
                    for (let i = 0; i < m.addedNodes.length; i += 1) {
                        const node = m.addedNodes[i];
                        if (node instanceof HTMLElement) {
                            this.pendingAddedNodes.add(node);
                            found = true;
                        }
                    }
                }
                if (found) {
                    this.scheduleApply(false);
                }
            });
        }

        containers.forEach((container) => {
            if (!this.observedContainers.has(container)) {
                this.observer?.observe(container, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ["data-path"],
                });
                this.observedContainers.add(container);
            }
        });
    }

    private stopObserver(): void {
        this.observer?.disconnect();
        this.observer = null;
        this.observedContainers = new WeakSet<HTMLElement>();
        if (this.applyRafId !== null) {
            window.cancelAnimationFrame(this.applyRafId);
            this.applyRafId = null;
        }
        this.scheduled = false;
        this.needsFullApply = false;
        this.pendingAddedNodes.clear();
    }

    private scheduleApply(fullApply = false): void {
        if (this.destroyed || !this.plugin.settings.fileTreeColoring.enabled) {
            return;
        }
        if (fullApply) {
            this.needsFullApply = true;
        }
        if (this.scheduled) {
            return;
        }
        this.scheduled = true;
        this.applyRafId = window.requestAnimationFrame(() => {
            this.applyRafId = null;
            this.scheduled = false;
            if (this.destroyed || !this.plugin.settings.fileTreeColoring.enabled) {
                return;
            }
            const shouldFullApply = this.needsFullApply;
            this.needsFullApply = false;
            if (shouldFullApply) {
                this.pendingAddedNodes.clear();
                this.applyToVisibleItems();
            } else if (this.pendingAddedNodes.size > 0) {
                const roots = Array.from(this.pendingAddedNodes);
                this.pendingAddedNodes.clear();
                for (const root of roots) {
                    if (root.matches(".nav-file-title, .nav-folder-title")) {
                        this.applyToItem(root);
                    }
                    root.querySelectorAll<HTMLElement>(".nav-file-title, .nav-folder-title").forEach((el) => {
                        this.applyToItem(el);
                    });
                }
            } else {
                this.applyToVisibleItems();
            }
        });
    }

    private applyToVisibleItems(): void {
        const items = document.querySelectorAll<HTMLElement>(FILE_EXPLORER_SELECTOR);
        items.forEach((item) => {
            this.applyToItem(item);
        });
    }

    private clearStyles(): void {
        const items = document.querySelectorAll<HTMLElement>(FILE_EXPLORER_SELECTOR);
        items.forEach((item) => {
            item.classList.remove(
                "wop-filetree-colored",
                "wop-filetree-folder",
                "wop-filetree-folder-root",
                "wop-filetree-folder-child",
                "wop-filetree-note",
            );
            item.style.removeProperty("--wop-filetree-bg");
            item.style.removeProperty("--wop-filetree-accent");
            item.style.removeProperty("--wop-filetree-text");
            delete item.dataset.wopTreeSig;
        });
    }

    private applyToItem(item: HTMLElement): void {
        const path = this.resolveItemPath(item);
        if (!path) {
            return;
        }

        const abstractFile = this.plugin.app.vault.getAbstractFileByPath(path);
        if (!abstractFile) {
            return;
        }

        if (abstractFile instanceof TFolder) {
            if (abstractFile.isRoot()) {
                return;
            }
            this.applyFolderStyle(item, abstractFile.path);
            return;
        }

        if (abstractFile instanceof TFile) {
            this.applyFileStyle(item, abstractFile);
        }
    }

    private applyFolderStyle(item: HTMLElement, folderPath: string): void {
        const depth = folderDepth(folderPath);
        const color = this.getFolderColor(folderPath);
        const baseOpacity = this.plugin.settings.fileTreeColoring.backgroundOpacity;
        // Parent folders get full opacity; child subfolders step down clearly.
        const effectiveOpacity = depth === 0 ? baseOpacity : clamp(baseOpacity * 0.52, 0.14, 0.65);

        this.applyElementStyle(item, {
            background: applyColorOpacity(color, effectiveOpacity),
            accent: applyColorOpacity(color, 0.92),
            text: this.getTextColor(folderPath),
            classes: [
                "wop-filetree-folder",
                depth === 0 ? "wop-filetree-folder-root" : "wop-filetree-folder-child",
            ],
        });
    }

    private applyFileStyle(item: HTMLElement, file: TFile): void {
        const parentPath = normalizePath(file.parent?.path ?? "");
        const color = parentPath ? this.getFolderColor(parentPath) : this.getRootFileColor(file.path);
        const text = parentPath ? this.getTextColor(parentPath) : this.getTextColor(file.path);
        const baseOpacity = this.plugin.settings.fileTreeColoring.backgroundOpacity;
        // Notes use a much lighter tint so files are immediately distinct from folders.
        const noteOpacity = clamp(baseOpacity * 0.22, 0.07, 0.26);

        this.applyElementStyle(item, {
            background: applyColorOpacity(color, noteOpacity),
            accent: applyColorOpacity(color, 0.55),
            text,
            classes: ["wop-filetree-note"],
        });
    }

    private applyElementStyle(
        item: HTMLElement,
        options: {
            background: string;
            accent: string;
            text: string;
            classes: string[];
        },
    ): void {
        const sig = `${options.background}|${options.accent}|${options.text}|${options.classes.join(",")}`;
        if (item.dataset.wopTreeSig === sig) {
            return;
        }
        item.dataset.wopTreeSig = sig;

        item.classList.remove(
            "wop-filetree-folder",
            "wop-filetree-folder-root",
            "wop-filetree-folder-child",
            "wop-filetree-note",
        );
        item.classList.add("wop-filetree-colored", ...options.classes);
        item.style.setProperty("--wop-filetree-bg", options.background);
        item.style.setProperty("--wop-filetree-accent", options.accent);
        item.style.setProperty("--wop-filetree-text", options.text);
    }

    private resolveItemPath(item: HTMLElement): string | null {
        const directPath = item.getAttribute("data-path")?.trim();
        if (directPath) {
            return directPath;
        }

        const ancestorPath = item
            .closest<HTMLElement>("[data-path]")
            ?.getAttribute("data-path")
            ?.trim();

        return ancestorPath ?? null;
    }

    private getFolderColor(folderPath: string): string {
        const normalized = normalizePath(folderPath);
        const cached = this.folderColorCache.get(normalized);
        if (cached) {
            return cached;
        }

        const depth = folderDepth(normalized);
        const rootPath = rootFolderPath(normalized) || "root";
        const colors = this.plugin.settings.fileTreeColoring.folderColors;

        let baseHex = colors[rootPath];
        if (!baseHex) {
            const legacySeed = this.plugin.settings.fileTreeColoring.folderSeeds[rootPath];
            baseHex = legacySeed
                ? safeBackgroundColor(this.createBaseHsl(`${rootPath}:${legacySeed}`))
                : generateRandomFolderColor();
            if (rootPath !== "root") {
                colors[rootPath] = baseHex;
                this.scheduleInitSave();
            }
        }

        let result = baseHex;
        if (depth > 0) {
            const rgb = hexToRgb(baseHex);
            if (rgb) {
                const baseHsl = rgbToHsl(rgb);
                const lightnessStep = Math.min(26, depth * 7);
                const adjustedLightness =
                    baseHsl.lightness > 45
                        ? clamp(baseHsl.lightness - lightnessStep, 20, 82)
                        : clamp(baseHsl.lightness + lightnessStep, 20, 82);
                result = rgbToHex(
                    hslToRgb({
                        hue: baseHsl.hue,
                        saturation: clamp(baseHsl.saturation - depth * 5, 22, 95),
                        lightness: adjustedLightness,
                    }),
                );
            }
        }

        this.folderColorCache.set(normalized, result);
        return result;
    }

    private scheduleInitSave(): void {
        if (this.destroyed || this.pendingInitSave) {
            return;
        }
        this.pendingInitSave = true;
        this.initSaveTimer = window.setTimeout(() => {
            this.initSaveTimer = null;
            this.pendingInitSave = false;
            if (this.destroyed) {
                return;
            }
            void this.plugin.saveSettings();
        }, 400);
    }

    private createBaseHsl(seed: string): HslColor {
        return {
            hue: Math.floor(hashRatio(`${seed}:hue`) * 360),
            saturation:
                SAFE_BG_SATURATION.min +
                hashRatio(`${seed}:sat`) * (SAFE_BG_SATURATION.max - SAFE_BG_SATURATION.min),
            lightness:
                SAFE_BG_LIGHTNESS.min +
                hashRatio(`${seed}:light`) * (SAFE_BG_LIGHTNESS.max - SAFE_BG_LIGHTNESS.min),
        };
    }

    private getRootFileColor(filePath: string): string {
        return safeBackgroundColor(this.createBaseHsl(`root-file:${normalizePath(filePath)}`));
    }

    private getTextColor(path: string): string {
        const normalized = normalizePath(path);
        const cached = this.textColorCache.get(normalized);
        if (cached) {
            return cached;
        }

        const rootPath = rootFolderPath(normalized);
        const perFolder = rootPath
            ? this.plugin.settings.fileTreeColoring.folderTextColors[rootPath]?.trim()
            : "";
        const resolved =
            perFolder || this.plugin.settings.fileTreeColoring.textColor.trim() || "#f8fafc";

        this.textColorCache.set(normalized, resolved);
        return resolved;
    }
}
