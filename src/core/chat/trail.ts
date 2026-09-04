export type { TrailEntry } from './types.js';
import type { TrailEntry } from './types.js';

export function mergeTrailEntry(prev: TrailEntry, next: TrailEntry): TrailEntry {
  const keep = (a: string | undefined, b: string | undefined): string | undefined =>
    b === undefined || b === '' ? a : b;
  return {
    id: next.id || prev.id,
    name: keep(prev.name, next.name),
    args: keep(prev.args, next.args),
    status: keep(prev.status, next.status),
    ok: next.ok ?? prev.ok,
    summary: keep(prev.summary, next.summary),
    result: keep(prev.result, next.result),
    at: prev.at ?? next.at,
    round: prev.round ?? next.round,
  };
}
