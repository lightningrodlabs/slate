// e2e/lib/converge.ts
import type { Agent } from "./agents";
import { byId, docElements, sceneElements, type El } from "./scene";

/** The fields that make up an element's identity for convergence purposes (deliberately
 *  excludes boundElements, whose key order differs harmlessly between the doc and live
 *  scene representations and isn't part of what "converged" means). */
export const fingerprintFields = (e: El) =>
  [e.id, e.version, e.versionNonce, e.isDeleted, e.x, e.y, e.width, e.height, e.strokeColor, e.text ?? null, e.index ?? null];

/** Order-independent identity of a list of elements, including the merged content we care about. */
export function elementFingerprint(els: El[]): string {
  return JSON.stringify(
    [...els]
      .sort((p, q) => p.id.localeCompare(q.id))
      .map(fingerprintFields),
  );
}

function diffSummary(label: string, fps: string[]): string {
  return fps.map((f, i) => `${label}[${i}] ${f.length} chars, ${JSON.parse(f).length} elements`).join("\n");
}

/**
 * Resolve when every agent's document is identical, every agent's scene equals
 * its own document, and that has been true for `settle` ms.
 */
export async function waitForConvergence(agents: Agent[], opts: { timeout?: number; settle?: number } = {}): Promise<El[]> {
  const timeout = opts.timeout ?? 90_000;
  const settle = opts.settle ?? 3_000;
  const t0 = Date.now();
  let stableSince: number | undefined;
  let stableFp: string | undefined;
  let lastDocFps: string[] = [];
  let lastSceneFps: string[] = [];
  while (Date.now() - t0 < timeout) {
    const docs = await Promise.all(agents.map((a) => docElements(a.page)));
    const scenes = await Promise.all(agents.map((a) => sceneElements(a.page)));
    lastDocFps = docs.map(elementFingerprint);
    lastSceneFps = scenes.map(elementFingerprint);
    const docsAgree = lastDocFps.every((f) => f === lastDocFps[0]);
    const scenesMatchDocs = lastSceneFps.every((f, i) => f === lastDocFps[i]);
    if (docsAgree && scenesMatchDocs) {
      if (stableFp === lastDocFps[0]) {
        if (Date.now() - (stableSince as number) >= settle) return docs[0];
      } else {
        stableFp = lastDocFps[0];
        stableSince = Date.now();
      }
    } else {
      stableFp = undefined;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no convergence within ${timeout}ms\n${diffSummary("doc", lastDocFps)}\n${diffSummary("scene", lastSceneFps)}`);
}

// Reuse waitForConvergence's own notion of "agree" so the diagnostic can never drift
// from the oracle and mislabel a divergence.
const fp = (e: El | undefined) => e && fingerprintFields(e);

/**
 * Wait for convergence; on failure, capture each agent's doc/scene state for every
 * id in `elementIds` so a real divergence is reportable, and diagnose whether it's
 * the known "scene keeps a stale local copy after a property-level merge" edge
 * (docs agree, one or more scenes disagree with their own doc) or a genuine doc
 * disagreement.
 */
export async function convergeOrDiagnose(
  agents: Agent[],
  elementIds: string[],
  labelOrOpts: string | { label?: string; timeout?: number; settle?: number },
) {
  const opts = typeof labelOrOpts === "string" ? { label: labelOrOpts } : labelOrOpts;
  const label = opts.label ?? "convergence";
  try {
    return { els: await waitForConvergence(agents, opts), diverged: false as const };
  } catch (err) {
    const states = await Promise.all(agents.map(async (ag) => {
      const docs = await docElements(ag.page);
      const scenes = await sceneElements(ag.page);
      return {
        agent: ag.name,
        elements: Object.fromEntries(elementIds.map((id) => [id, { doc: byId(docs, id), scene: byId(scenes, id) }])),
      };
    }));
    console.log(`[same-element] ${label} divergence:\n${JSON.stringify(states, null, 2)}`);
    const docsAgree = elementIds.every((id) =>
      states.every((s) => JSON.stringify(fp(s.elements[id].doc)) === JSON.stringify(fp(states[0].elements[id].doc))));
    const scenesMatchDocs = elementIds.every((id) =>
      states.every((s) => JSON.stringify(fp(s.elements[id].scene)) === JSON.stringify(fp(s.elements[id].doc))));
    return { diverged: true as const, docsAgree, scenesMatchDocs, states, err };
  }
}
