// e2e/specs/smoke.spec.ts
import { expect } from "@playwright/test";
import { test, createBoard, openBoard } from "../lib/agents";

test("three agents join the same canvas", async ({ agents }) => {
  const [a, b, c] = agents;
  const hash = await createBoard(a, `smoke-${Date.now()}`);
  await Promise.all([openBoard(b, hash), openBoard(c, hash)]);
  for (const agent of agents) {
    await expect
      .poll(() => agent.page.evaluate(() => (window as any).__slate.participantCount()),
        { timeout: 90_000, message: `${agent.name} sees 3 session participants` })
      .toBe(3);
  }
});
