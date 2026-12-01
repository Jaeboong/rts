// Phase 68-C: shared type for ApplyResult so helper modules
// (command-applier-rally.ts, etc.) can return the same shape command-applier
// hands back without circular imports through command-applier itself.

/**
 * Result of applying a single AICommand. `ok:true` means the command had at
 * least one effective per-target application (e.g. a `move` with one valid
 * unit out of three is still ok). `ok:false` carries a short human-readable
 * reason — the LLM-facing prompt re-shows these so the model can self-correct.
 */
export type ApplyResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };
