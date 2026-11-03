const ABORT_PREFIX = "Aborted(";

/** True only for a libdave (emscripten) abort: a wasm RuntimeError whose message starts with `Aborted(`. */
export function isLibdaveAbort(err: unknown): boolean {
    if (typeof err !== "object" || err === null) return false;
    const e = err as { name?: unknown; message?: unknown };
    const isRuntimeError = err instanceof WebAssembly.RuntimeError || e.name === "RuntimeError";
    return isRuntimeError && typeof e.message === "string" && e.message.startsWith(ABORT_PREFIX);
}

/** For window error events: the error object qualifies, or the message text names the abort. */
export function isLibdaveAbortEvent(message: string | undefined, error: unknown): boolean {
    return isLibdaveAbort(error) || (typeof message === "string" && message.includes("RuntimeError: " + ABORT_PREFIX));
}
