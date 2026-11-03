import type { EscalationReason, Site } from "./types.ts";

export interface ReloadRecord {
    v: 1;
    site: Site | "global";
    transitionId: number | null;
    reason: EscalationReason;
    voiceChannelId: string | null;
    startedAt: number;
}

const SITES: readonly string[] = ["commit", "welcome", "proposals", "global"];
const REASONS: readonly string[] = ["global", "limit", "forced", "timeout"];

export function encodeReloadRecord(r: ReloadRecord): string {
    return JSON.stringify(r);
}

export function decodeReloadRecord(raw: string | null, now: number, maxAgeMs = 120000): ReloadRecord | null {
    if (raw === null) return null;
    let o: unknown;
    try {
        o = JSON.parse(raw);
    } catch {
        return null;
    }
    if (typeof o !== "object" || o === null || Array.isArray(o)) return null;
    const r = o as Record<string, unknown>;
    if (r.v !== 1) return null;
    if (typeof r.site !== "string" || !SITES.includes(r.site)) return null;
    if (r.transitionId !== null && typeof r.transitionId !== "number") return null;
    if (typeof r.reason !== "string" || !REASONS.includes(r.reason)) return null;
    if (r.voiceChannelId !== null && typeof r.voiceChannelId !== "string") return null;
    if (typeof r.startedAt !== "number" || !Number.isFinite(r.startedAt)) return null;
    const age = now - r.startedAt;
    if (age < 0 || age > maxAgeMs) return null;
    return {
        v: 1,
        site: r.site as ReloadRecord["site"],
        transitionId: r.transitionId as number | null,
        reason: r.reason as EscalationReason,
        voiceChannelId: r.voiceChannelId as string | null,
        startedAt: r.startedAt,
    };
}

export function canAutoReload(lastReloadAt: number | null, now: number, cooldownMs = 600000): boolean {
    return lastReloadAt === null || now - lastReloadAt >= cooldownMs;
}

export function shouldRejoin(record: ReloadRecord, currentVoiceChannelId: string | null): boolean {
    return record.voiceChannelId !== null && currentVoiceChannelId === null;
}
