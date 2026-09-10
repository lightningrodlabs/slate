// e2e/lib/agents.ts
import { test as base, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { PORTS } from "./ports";

export type Agent = {
  name: string;
  index: number;
  page: Page;
  context: BrowserContext;
  adminPort: number;
  appPort: number;
};

const NAMES = ["a", "b", "c"];

async function conductorPorts(): Promise<{ adminPort: number; appPort: number }[]> {
  const res = await fetch(`http://127.0.0.1:${PORTS.status}/`);
  return (await res.json()).agents;
}

/** Open a page for conductor `index`, creating the profile if it's a fresh conductor. */
export async function openAgent(browser: Browser, index: number): Promise<Agent> {
  const ports = (await conductorPorts())[index];
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.error(`[agent ${NAMES[index]}] pageerror: ${e.message}`));
  await page.goto(`/?adminPort=${ports.adminPort}&appPort=${ports.appPort}`);

  // Either the profile prompt shows (first run on this conductor) or the app
  // comes straight up (profile already exists from an earlier test).
  const nickname = page.locator('sl-input[name="nickname"] input');
  const t0 = Date.now();
  while (Date.now() - t0 < 90_000) {
    if (await page.evaluate(() => !!(window as any).__slate?.store)) break;
    if (await nickname.isVisible().catch(() => false)) {
      await nickname.fill(`agent-${NAMES[index]}`);
      await page.getByRole("button", { name: "Create Profile" }).click();
    }
    await page.waitForTimeout(500);
  }
  await expect
    .poll(() => page.evaluate(() => !!(window as any).__slate?.store), { timeout: 30_000 })
    .toBe(true);
  return { name: NAMES[index], index, page, context, ...ports };
}

/** Create a canvas on this agent and make it active. Returns the board hash (base64). */
export async function createBoard(agent: Agent, name: string): Promise<string> {
  const hash = await agent.page.evaluate(async (name) => {
    const h = (window as any).__slate;
    const board = await h.store.boardList.makeBoard(h.boardGrammar.initialState({ name }));
    await h.store.setActiveBoard(board.hash);
    return board.hashB64 as string;
  }, name);
  await waitForBoardActive(agent, hash);
  return hash;
}

/** Open a canvas created elsewhere; polls because the document has to gossip in first. */
export async function openBoard(agent: Agent, hashB64: string): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < 120_000) {
    const ok = await agent.page.evaluate(async (hashB64) => {
      const h = (window as any).__slate;
      try {
        await h.store.setActiveBoard(h.hc.decodeHashFromBase64(hashB64));
        return h.board?.hashB64 === hashB64;
      } catch (e) {
        return false;
      }
    }, hashB64);
    if (ok) break;
    await agent.page.waitForTimeout(2_000);
  }
  await waitForBoardActive(agent, hashB64);
}

async function waitForBoardActive(agent: Agent, hashB64: string) {
  await expect
    .poll(
      () => agent.page.evaluate((hashB64) => {
        const h = (window as any).__slate;
        return h.board?.hashB64 === hashB64 && !!h.excalidrawAPI && !!h.board.session;
      }, hashB64),
      { timeout: 60_000, message: `${agent.name} has board ${hashB64} active with Excalidraw mounted` },
    )
    .toBe(true);
}

export const test = base.extend<{ agents: [Agent, Agent, Agent] }>({
  agents: async ({ browser }, use) => {
    const agents = (await Promise.all([0, 1, 2].map((i) => openAgent(browser, i)))) as [Agent, Agent, Agent];
    await use(agents);
    await Promise.all(agents.map((a) => a.context.close()));
  },
});

export { expect };
