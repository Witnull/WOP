import { Platform } from "obsidian";

/**
 * Lazily loads a Node.js built-in module on Obsidian Desktop without emitting
 * a top-level `require(...)` that would crash Obsidian Mobile on plugin load.
 */
export function requireNodeModule<T>(moduleId: string): T {
    if (!Platform.isDesktopApp) {
        throw new Error(`Node module "${moduleId}" is only available on Obsidian desktop.`);
    }
    const nodeRequire = (globalThis as unknown as { require?: (id: string) => unknown }).require;
    if (typeof nodeRequire !== "function") {
        throw new Error(`Node require() is unavailable for "${moduleId}".`);
    }
    return nodeRequire(moduleId) as T;
}

/**
 * Returns a lazy Proxy over a Node built-in module so existing `fs.*` / `path.*`
 * call sites remain unchanged while emitting zero top-level `require()` calls.
 */
export function lazyNodeModule<T extends object>(moduleId: string): T {
    let cached: T | null = null;
    return new Proxy({} as T, {
        get(_target, prop) {
            if (!cached) {
                cached = requireNodeModule<T>(moduleId);
            }
            const value = (cached as Record<PropertyKey, unknown>)[prop];
            return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(cached) : value;
        },
    });
}
