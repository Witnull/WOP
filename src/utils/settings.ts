/** Deep-clone unknown JSON-like values without sharing references. */
function cloneUnknown(value: unknown): unknown {
    if (value === null || value === undefined) {
        return value;
    }
    if (typeof value === "number") {
        return Number.isFinite(value) ? value : null;
    }
    if (Array.isArray(value)) {
        return value.map((item) => cloneUnknown(item));
    }
    if (typeof value === "object") {
        return Object.fromEntries(
            Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, cloneUnknown(item)]),
        );
    }
    return value;
}

/** Fill partial settings without sharing defaults or accepting values of the wrong type. */
export function mergeSettings<T>(defaults: T, value: unknown): T {
    if (Array.isArray(defaults)) {
        const source: unknown[] = Array.isArray(value) ? value : defaults;
        if (defaults.length === 0) {
            return source.map((item) => cloneUnknown(item)) as T;
        }
        const sample: unknown = defaults[0];
        if (sample === null) {
            return source.map((item) => mergeSettings(sample, item)) as T;
        }
        if (Array.isArray(sample)) {
            return source
                .filter((item) => Array.isArray(item))
                .map((item) => mergeSettings(sample, item)) as T;
        }
        if (typeof sample === "object") {
            return source
                .filter((item) => item !== null && typeof item === "object" && !Array.isArray(item))
                .map((item) => mergeSettings(sample, item)) as T;
        }
        const expectedType = typeof sample;
        return source.filter(
            (item) => typeof item === expectedType && (expectedType !== "number" || Number.isFinite(item as number)),
        ) as T;
    }
    if (defaults !== null && typeof defaults === "object") {
        const source = value !== null && typeof value === "object" && !Array.isArray(value)
            ? (value as Record<string, unknown>)
            : {};
        const entries = Object.entries(defaults);
        if (entries.length === 0) {
            return Object.fromEntries(
                Object.entries(source).map(([key, item]) => [key, cloneUnknown(item)]),
            ) as T;
        }
        return Object.fromEntries(
            entries.map(([key, fallback]) => [key, mergeSettings(fallback, source[key])]),
        ) as T;
    }
    if (defaults === null) {
        if (value === null || value === undefined) {
            return null as T;
        }
        if (typeof value === "number") {
            return (Number.isFinite(value) ? value : null) as T;
        }
        if (typeof value === "string" || typeof value === "boolean") {
            return value as T;
        }
        if (typeof value === "object") {
            return cloneUnknown(value) as T;
        }
        return null as T;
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
