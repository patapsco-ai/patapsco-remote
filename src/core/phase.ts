/**
 * Connectable-phase predicate, shared by the resolver (gating a connect) and
 * the tree (gating the inline Connect buttons). Pure — no host deps.
 *
 * The platform reports a live/connectable resource under several words
 * depending on kind/runtime: dev pods/workspaces surface `Ready`/`deployed`,
 * cluster child pods `Running`, etc. Normalize them all here so a single
 * vocabulary shift on the server doesn't silently break connect or the UI.
 */
const CONNECTABLE_PHASES = new Set(['running', 'ready', 'active', 'deployed']);

export function isConnectablePhase(phase: string): boolean {
  return CONNECTABLE_PHASES.has(phase.toLowerCase());
}
