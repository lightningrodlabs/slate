// Element-level synchronisation between the Excalidraw scene and the Syn/automerge
// document.
//
// Excalidraw stamps every element with a monotonically increasing `version` and a
// random `versionNonce`, and its own collaboration code resolves conflicts with a
// single rule: the copy with the higher version wins; on a tie the lower nonce wins.
// We apply exactly that rule at both boundaries so that
//   * a stale scene (one that missed remote updates while the user was editing)
//     can never write older copies back over newer work, and
//   * an undo, which Excalidraw expresses as a new, higher version, propagates like
//     any other edit.
//
// `mergeElementsIntoDoc` is written to run inside `Automerge.change`, mutating
// individual properties of the stored element rather than replacing the whole
// object, so concurrent edits to different properties of one element by different
// peers both survive an automerge merge. It also works on plain arrays.

import { cloneDeep, isEqual } from "lodash";

export type SyncableElement = {
  id: string;
  version: number;
  versionNonce: number;
  [key: string]: unknown;
};

/** Excalidraw's reconciliation rule: does `incoming` supersede `stored`? */
export function incomingWins(incoming: SyncableElement, stored: SyncableElement): boolean {
  if (incoming.version !== stored.version) return incoming.version > stored.version;
  return incoming.versionNonce < stored.versionNonce;
}

/**
 * Deep-copy an element into plain JSON. Drops `undefined` values at every depth
 * (automerge rejects them; Excalidraw leaves e.g. `customData` undefined).
 */
export function toPlainElement<T extends SyncableElement>(el: T): T {
  return JSON.parse(JSON.stringify(el));
}

/** Scene elements the doc does not have, or that beat the doc's copy. */
export function elementsNewerThanDoc<T extends SyncableElement>(
  local: readonly T[],
  doc: readonly SyncableElement[],
): T[] {
  const stored = new Map(doc.map(e => [e.id, e]));
  return local.filter(e => {
    const s = stored.get(e.id);
    return !s || incomingWins(e, s);
  });
}

/** True when `next` is an array that starts with every entry of the array `prev` and is longer. */
export function isArrayExtension(prev: unknown, next: unknown): boolean {
  if (!Array.isArray(prev) || !Array.isArray(next)) return false;
  if (prev.length === 0 || next.length <= prev.length) return false;
  for (let i = 0; i < prev.length; i++) {
    if (!isEqual(prev[i], next[i])) return false;
  }
  return true;
}

export type MergeResult = { added: number; updated: number; skipped: number };

/**
 * Merge `incoming` into `docElements` in place. Safe on an automerge list proxy
 * inside a change callback, and on a plain array.
 */
export function mergeElementsIntoDoc(
  docElements: SyncableElement[],
  incoming: readonly SyncableElement[],
): MergeResult {
  const result: MergeResult = { added: 0, updated: 0, skipped: 0 };
  for (const raw of incoming) {
    const el = toPlainElement(raw);
    const idx = docElements.findIndex(e => e.id === el.id);
    if (idx === -1) {
      docElements.push(el);
      result.added++;
      continue;
    }
    const stored = docElements[idx];
    if (!incomingWins(el, stored)) {
      result.skipped++;
      continue;
    }
    // Compare against a plain snapshot: the stored element may be an automerge proxy.
    const storedPlain = toPlainElement(stored);
    for (const key of Object.keys(el)) {
      const prev = storedPlain[key];
      const next = el[key];
      if (isEqual(prev, next)) continue;
      if (isArrayExtension(prev, next)) {
        // Freehand strokes grow `points` by hundreds of entries per stroke. Appending
        // only the tail keeps the automerge change proportional to the new points
        // instead of rewriting the whole list on every throttled save.
        (stored[key] as unknown[]).push(...cloneDeep((next as unknown[]).slice((prev as unknown[]).length)));
      } else {
        stored[key] = cloneDeep(next);
      }
    }
    for (const key of Object.keys(storedPlain)) {
      if (!(key in el)) delete stored[key];
    }
    result.updated++;
  }
  return result;
}

/** Cheap identity check between two element lists: same ids, versions and nonces in order. */
export function sameElements(a: readonly SyncableElement[], b: readonly SyncableElement[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].version !== b[i].version || a[i].versionNonce !== b[i].versionNonce) {
      return false;
    }
  }
  return true;
}
