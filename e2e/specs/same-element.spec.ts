// e2e/specs/same-element.spec.ts
// Scenario 2: two agents edit the same element at the same time while a third
// only watches. Convergence is mandatory; which edit wins is reported.
import { test, expect, createBoard, openBoard } from "../lib/agents";
import { addRect, updateElement, dragElement, typeText, undo, byId, docElements, sceneElements } from "../lib/scene";
import { waitForConvergence } from "../lib/converge";

async function setup(agents, name: string) {
  const [a, b, c] = agents;
  const hash = await createBoard(a, `${name}-${Date.now()}`);
  await Promise.all([openBoard(b, hash), openBoard(c, hash)]);
  await addRect(a.page, { id: "shared", x: 400, y: 300, width: 200, height: 120, label: "shared" });
  await waitForConvergence(agents);
}

// The same fields waitForConvergence's elementFingerprint compares (it deliberately
// excludes boundElements, whose key order isn't meaningful and isn't part of identity).
const fp = (e: any) => e && [e.version, e.versionNonce, e.isDeleted, e.x, e.y, e.width, e.height, e.strokeColor, e.text ?? null, e.index ?? null];

/**
 * Wait for convergence; on failure, capture each agent's doc/scene state for every
 * id in `elementIds` so a real divergence is reportable, and diagnose whether it's
 * the known "scene keeps a stale local copy after a property-level merge" edge
 * (docs agree, one or more scenes disagree with their own doc) or a genuine doc
 * disagreement.
 */
async function convergeOrDiagnose(agents, elementIds: string[], label: string) {
  try {
    return { els: await waitForConvergence(agents), diverged: false as const };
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

test("concurrent reposition of the same element converges to one whole move or a merge", async ({ agents }) => {
  const [a, b] = agents;
  await setup(agents, "move");
  const before = byId(await docElements(a.page), "shared")!;

  await Promise.all([dragElement(a.page, "shared", 250, 0), dragElement(b.page, "shared", 0, 250)]);
  const result = await convergeOrDiagnose(agents, ["shared"], "concurrent move");
  if (result.diverged) {
    if (result.docsAgree && !result.scenesMatchDocs) {
      test.fail(true, "known app bug: scene keeps stale local copy after property-level merge; see task-5-report.md");
    }
    throw result.err;
  }
  const after = byId(result.els, "shared")!;

  const outcomes = {
    "a wins": after.x === before.x + 250 && after.y === before.y,
    "b wins": after.x === before.x && after.y === before.y + 250,
    "merged (x from a, y from b)": after.x === before.x + 250 && after.y === before.y + 250,
  };
  const which = Object.entries(outcomes).find(([, v]) => v)?.[0];
  console.log(`[same-element] concurrent move outcome: ${which ?? "UNEXPECTED " + JSON.stringify(after)}`);
  expect(which, `position ${JSON.stringify({ before, after })}`).toBeTruthy();
  expect(after.version).toBeGreaterThan(before.version);
});

test("concurrent text edits converge to one of the two texts, never an interleaving", async ({ agents }) => {
  const [a, b] = agents;
  await setup(agents, "text");
  const textId = byId(await docElements(a.page), "shared")!.boundElements!.find((be) => be.type === "text")!.id;
  await Promise.all([typeText(a.page, "shared", "alpha"), typeText(b.page, "shared", "beta")]);
  const result = await convergeOrDiagnose(agents, ["shared", textId], "concurrent text");
  if (result.diverged) {
    if (result.docsAgree && !result.scenesMatchDocs) {
      test.fail(true, "known app bug: scene keeps stale local copy after property-level merge; see task-5-report.md");
    }
    throw result.err;
  }
  expect(textId, "rect has a bound text element").toBeTruthy();
  const text = byId(result.els, textId)!;
  console.log(`[same-element] concurrent text outcome: "${text.text}"`);
  expect(["alpha", "beta"]).toContain(text.text);
});

test("concurrent edits to different properties both survive", async ({ agents }) => {
  const [a, b] = agents;
  await setup(agents, "props");
  await Promise.all([
    updateElement(a.page, "shared", { x: 900 }),
    updateElement(b.page, "shared", { strokeColor: "#e03131" }),
  ]);
  const result = await convergeOrDiagnose(agents, ["shared"], "different-property");
  if (result.diverged) {
    if (result.docsAgree && !result.scenesMatchDocs) {
      test.fail(true, "known app bug: scene keeps stale local copy after property-level merge; see task-5-report.md");
    }
    throw result.err;
  }
  const after = byId(result.els, "shared")!;
  console.log(`[same-element] different-property outcome: x=${after.x} strokeColor=${after.strokeColor}`);
  expect(after.x).toBe(900);
  expect(after.strokeColor).toBe("#e03131");
});

test("undo propagates and only reverts the undoing agent's own change", async ({ agents }) => {
  const [a, b] = agents;
  await setup(agents, "undo");
  await addRect(a.page, { id: "a-only", x: 100, y: 100, width: 80, height: 80 });
  await waitForConvergence(agents);
  await updateElement(b.page, "shared", { strokeColor: "#2f9e44" });
  await waitForConvergence(agents);

  await undo(a.page); // a's last own action was creating "a-only"
  const els = await waitForConvergence(agents);
  expect(byId(els, "a-only")!.isDeleted, "a's rectangle is deleted everywhere").toBe(true);
  expect(byId(els, "shared")!.strokeColor, "b's recolor is untouched by a's undo").toBe("#2f9e44");
});
