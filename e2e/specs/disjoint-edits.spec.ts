// e2e/specs/disjoint-edits.spec.ts
// Scenario 1: three agents draw and then move elements in their own regions of
// the canvas at the same time. Nothing should be lost, and all three should end
// with the same elements in the same order.
import { test, expect, createBoard, openBoard } from "../lib/agents";
import { addRect, updateElement, rects, byId } from "../lib/scene";
import { waitForConvergence } from "../lib/converge";

const PER_AGENT = 5;

test("disjoint edits from three agents merge without loss", async ({ agents }) => {
  const [a, b, c] = agents;
  const hash = await createBoard(a, `disjoint-${Date.now()}`);
  await Promise.all([openBoard(b, hash), openBoard(c, hash)]);

  // Phase 1: everyone draws in their own column, concurrently.
  await Promise.all(agents.map(async (agent) => {
    for (let k = 0; k < PER_AGENT; k++) {
      await addRect(agent.page, {
        id: `${agent.name}-${k}`,
        x: 100 + agent.index * 500, y: 100 + k * 90, width: 120, height: 60,
        label: `${agent.name}${k}`,
      });
      await agent.page.waitForTimeout(150);
    }
  }));
  let els = await waitForConvergence(agents);
  expect(rects(els)).toHaveLength(PER_AGENT * agents.length);
  for (const agent of agents) for (let k = 0; k < PER_AGENT; k++) {
    expect(byId(els, `${agent.name}-${k}`), `${agent.name}-${k} present`).toBeTruthy();
  }

  // Phase 2: everyone moves and recolors only their own elements, concurrently.
  const colors = ["#e03131", "#2f9e44", "#1971c2"];
  await Promise.all(agents.map(async (agent) => {
    for (let k = 0; k < PER_AGENT; k++) {
      await updateElement(agent.page, `${agent.name}-${k}`, { y: 600 + k * 40, strokeColor: colors[agent.index] });
      await agent.page.waitForTimeout(100);
    }
  }));
  els = await waitForConvergence(agents);
  for (const agent of agents) for (let k = 0; k < PER_AGENT; k++) {
    const el = byId(els, `${agent.name}-${k}`)!;
    expect(el.y, `${el.id}.y`).toBe(600 + k * 40);
    expect(el.strokeColor, `${el.id}.strokeColor`).toBe(colors[agent.index]);
    expect(el.isDeleted).toBe(false);
  }
});
