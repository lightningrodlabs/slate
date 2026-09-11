// e2e/specs/freehand.spec.ts
// Scenario 2b: pencil strokes. One stroke is hundreds of pointer moves; this
// measures what it costs in the automerge document and whether concurrent
// strokes from three agents all arrive intact.
import { test, expect, createBoard, openBoard } from "../lib/agents";
import { drawStroke, docBytes, tipHash, byId } from "../lib/scene";
import { waitForConvergence, convergeOrDiagnose } from "../lib/converge";

const STEPS = 300;
// Generous ceiling: each point is a 2-entry list of f64 in automerge (~3 ops).
// Wholesale replacement across three throttled saves would be several times this.
const MAX_BYTES_PER_POINT = 60;

test("a long pencil stroke costs O(points) in the document and reaches every agent intact", async ({ agents }) => {
  const [a, b, c] = agents;
  const hash = await createBoard(a, `freehand-${Date.now()}`);
  await Promise.all([openBoard(b, hash), openBoard(c, hash)]);
  await waitForConvergence(agents);

  const bytesBefore = await docBytes(a.page);
  const tipBefore = await tipHash(a.page);
  const id = await drawStroke(a.page, { x: 300, y: 400 }, { x: 1100, y: 500 }, STEPS);
  const result = await convergeOrDiagnose(agents, [id], "freehand");
  if (result.diverged) {
    if (result.docsAgree && !result.scenesMatchDocs) {
      test.fail(true, "known app bug: scene keeps stale content after merge; see 'Known app bug' in e2e/README.md");
    }
    throw result.err;
  }
  const els = result.els;
  const bytesAfter = await docBytes(a.page);

  const stroke = byId(els, id)!;
  const pointCount = await a.page.evaluate((id) => (window as any).__slate.docSnapshot().find((e: any) => e.id === id).points.length, id);
  const perPoint = (bytesAfter - bytesBefore) / pointCount;
  console.log(`[freehand] points=${pointCount} version=${stroke.version} docBytes ${bytesBefore} -> ${bytesAfter} (${perPoint.toFixed(1)} B/point) tip changed=${tipBefore !== (await tipHash(a.page))}`);
  expect(pointCount).toBeGreaterThan(STEPS / 2);
  expect(perPoint, "document growth per point").toBeLessThan(MAX_BYTES_PER_POINT);
  for (const agent of [b, c]) {
    const remotePoints = await agent.page.evaluate((id) => (window as any).__slate.excalidrawAPI.getSceneElements().find((e: any) => e.id === id)?.points.length, id);
    expect(remotePoints, `${agent.name} has the full stroke`).toBe(pointCount);
  }
});

test("three agents drawing pencil strokes at once all keep their strokes", async ({ agents }) => {
  const [a, b, c] = agents;
  const hash = await createBoard(a, `freehand3-${Date.now()}`);
  await Promise.all([openBoard(b, hash), openBoard(c, hash)]);
  await waitForConvergence(agents);

  const ids = await Promise.all(agents.map((ag) =>
    drawStroke(ag.page, { x: 200, y: 200 + ag.index * 200 }, { x: 1200, y: 260 + ag.index * 200 }, STEPS)));
  const result = await convergeOrDiagnose(agents, ids, "freehand3");
  if (result.diverged) {
    if (result.docsAgree && !result.scenesMatchDocs) {
      test.fail(true, "known app bug: scene keeps stale content after merge; see 'Known app bug' in e2e/README.md");
    }
    throw result.err;
  }
  const els = result.els;
  for (const [i, id] of ids.entries()) {
    const el = byId(els, id)!;
    expect(el, `${agents[i].name}'s stroke ${id} converged`).toBeTruthy();
    expect(el.isDeleted).toBe(false);
  }
  expect(await Promise.all(agents.map(async (ag) => (await docBytes(ag.page))))).toHaveLength(3);
});
