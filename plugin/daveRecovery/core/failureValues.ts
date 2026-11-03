import type { Site } from "./types.ts";

export function failureValueFor(site: Site): unknown {
    return site === "commit" ? { failed: true, ignored: false, rosterUpdate: null } : null;
}

export function isSuccessResult(site: Site, result: unknown): boolean {
    switch (site) {
        case "commit": return (result as { rosterUpdate?: unknown } | null | undefined)?.rosterUpdate != null;
        case "welcome": return result != null;
        case "proposals": return false;
    }
}
