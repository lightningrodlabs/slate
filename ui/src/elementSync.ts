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

/**
 * The document's elements, deep-copied, ready to hand to Excalidraw's reconciler.
 *
 * Whatever objects go into `reconcileElements` come back out of it, and
 * `updateScene` stores them as the live scene without copying. Excalidraw then
 * mutates live elements in place (`mutateElement` on every drag, resize and text
 * edit), so handing it the document's own objects would silently mutate the
 * snapshot the next save compares against: the scene would always look identical
 * to the doc and no local edit would ever be sent. Cloning at this boundary keeps
 * the two graphs separate.
 */
export function docElementsForScene<T extends SyncableElement>(
  docState: { excalidrawElements?: readonly T[] } | null | undefined,
): T[] {
  const elements = docState?.excalidrawElements;
  if (!elements) return [];
  return elements.map(e => cloneDeep(e) as T);
}

/**
 * Does the reconciled list differ from what the scene currently holds?
 *
 * Identity (id/version/nonce) is not enough: after automerge merges two edits made
 * at the same version, a peer can hold an element with the document's exact version
 * and versionNonce but stale content, and skipping `updateScene` would leave that
 * peer's canvas permanently behind its own document. So compare content too —
 * but only where reconcile actually chose the remote copy. Where it kept the local
 * element it returns that very object, and an identity check is both correct and
 * free.
 */
export function sceneNeedsUpdate(
  local: readonly SyncableElement[],
  reconciled: readonly SyncableElement[],
): boolean {
  if (local.length !== reconciled.length) return true;
  for (let i = 0; i < local.length; i++) {
    const l = local[i];
    const r = reconciled[i];
    if (l.id !== r.id) return true;
    if (l === r) continue; // reconcile kept the local copy
    if (!isEqual(toPlainElement(l), toPlainElement(r))) return true;
  }
  return false;
}
