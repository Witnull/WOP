/** Fill partial settings without sharing defaults or accepting values of the wrong type. */
export function mergeSettings<T>(defaults: T, value: unknown): T {
    if (Array.isArray(defaults)) {
        const source: unknown[] = Array.isArray(value) ? value : defaults;
        return source.filter((item) => item !== null && typeof item === "object")
            .map((item) => mergeSettings(defaults[0], item)) as T;
    }
    if (defaults !== null && typeof defaults === "object") {
        const source = value !== null && typeof value === "object" && !Array.isArray(value)
            ? value as Record<string, unknown> : {};
        return Object.fromEntries(Object.entries(defaults).map(([key, fallback]) =>
            [key, mergeSettings(fallback, source[key])])) as T;
    }
    if (defaults === null) {
        return (typeof value === "number" && Number.isFinite(value) ? value : null) as T;
    }
    if (typeof value !== typeof defaults || (typeof value === "number" && !Number.isFinite(value))) {
        return defaults;
    }
    return value as T;
}

export function uniqueIds(values: string[], prefix: string): string[] {
    const used = new Set<string>();
    return values.map((value, index) => {
        const base = value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "")
            || `${prefix}-${index + 1}`;
        let id = base;
        let suffix = 2;
        while (used.has(id)) id = `${base}-${suffix++}`;
        used.add(id);
        return id;
    });
}
