import type { Path, Site } from "./types.ts";

/** One byte cannot parse as any MLS message, so libdave throws (a real abort in this build). */
export const FAULT_INPUT: Uint8Array = new Uint8Array([0xff]);

export class FaultInjector {
    private armed: { site: Site; path: Path; at: number } | null = null;
    private readonly now: () => number;
    private readonly ttlMs: number;

    constructor(now: () => number, ttlMs = 600000) {
        this.now = now;
        this.ttlMs = ttlMs;
    }

    arm(site: Site, opts?: { path?: Path }): void {
        this.armed = { site, path: opts?.path ?? "in-place", at: this.now() };
    }

    take(site: Site): { site: Site; path: Path } | null {
        const a = this.armed;
        if (a === null) return null;
        if (this.now() - a.at > this.ttlMs) {
            this.armed = null;
            return null;
        }
        if (a.site !== site) return null;
        this.armed = null;
        return { site: a.site, path: a.path };
    }
}
