# Multi-Agent Playwright Harness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Drive three real Slate agents (three conductors, three browser pages) programmatically so that concurrent Excalidraw editing over Syn/automerge can be exercised, observed, and regression-tested without a human clicking in three windows.

**Architecture:** One `hc sandbox` invocation creates three conductors joined through a local kitsune2 bootstrap server. One Vite dev server serves the UI; each Playwright page picks its conductor through URL query parameters. A dev-only `window.__slate` hook exposes the store, the active board, the Excalidraw imperative API, and a few Excalidraw/automerge helpers, so scenarios can create elements, mutate them with correct version bumps, read the automerge document, and compare it with the scene. Scenarios use real pointer and keyboard input where the editing path matters (drag, text edit, undo) and the API where volume matters (soak).

**Tech Stack:** `@playwright/test` 1.62 (Chromium, headless), `hc sandbox` 0.7 from `nix develop`, `kitsune2-bootstrap-srv`, Vite 4 dev server, Excalidraw 0.18.1 (`convertToExcalidrawElements`, `newElementWith`, `sceneCoordsToViewportCoords`), `@automerge/automerge` 3 (`save`), `@holochain-syn/store` 0.700.1 (`session.docState`, `session.currentTip`).

**Spec:** No separate spec document. The requirements come from the 2026-09-10 conversation that produced the version-gated sync in `ui/src/elementSync.ts` (see the diagnosis in that file's header comment): the harness must run three agents simultaneously and exercise (1) disjoint edits merging cleanly, (2) simultaneous edits to the same element (text and position), and (3) many edits over a long period, reporting how the system performs.

## Global Constraints

- Excalidraw stays at `0.18.1`; Syn at `@holochain-syn/core ^0.700.1`; `@holochain/client ^0.21.0`.
- `hc` must be 0.7.x (the `~/.cargo/bin/hc` is 0.6.0). Every harness command runs inside `nix develop` in the repo root.
- Chromium needs a unix socket for its process singleton, so Playwright cannot run inside the Claude Code bash sandbox. Run with the sandbox off or from a plain terminal.
- The happ must be built first: `npm run build:happ` (produces `workdir/slate.happ`).
- The `window.__slate` hook is installed only when `import.meta.env.DEV` or `import.meta.env.VITE_E2E === "1"`. It must never be present in the packaged webhapp.
- Fixed ports, all overridable by `E2E_PORT_BASE` (default `45000`): bootstrap `BASE`, status server `BASE+99`, admin ports `BASE+101..103`, app ports `BASE+201..203`, Vite `5599`.
- No git commits with Claude attribution footers (user's global instruction).
- Existing tryorama tests in `tests/` stay untouched; the harness lives in a new `e2e/` workspace.

---

## File Structure

| Path | Responsibility |
|---|---|
| `ui/src/testHook.ts` | Defines `SlateTestHook`, `installTestHook(partial)`. Only file that touches `window.__slate`. |
| `ui/src/App.svelte` (modify) | Read `appPort`/`adminPort` from URL query in non-Weave mode; use `appId` for the auth token. |
| `ui/src/Controller.svelte` (modify) | Install `store` and `synStore` into the hook once created. |
| `ui/src/SlatePane.svelte` (modify) | Install `excalidrawAPI` and `board` into the hook when the pane mounts a board. |
| `e2e/package.json`, `e2e/tsconfig.json`, `e2e/playwright.config.ts` | Workspace, config: two `webServer`s (conductors, Vite), one worker, list reporter. |
| `e2e/lib/ports.ts` | Single source of truth for port numbers. |
| `e2e/lib/start-conductors.mjs` | Starts bootstrap + `hc sandbox generate -n 3`, waits for admin ports, serves `{agents:[{adminPort,appPort}]}` over HTTP, kills the process group on exit. |
| `e2e/lib/agents.ts` | `openAgent`, `createBoard`, `openBoard`, the `agents` Playwright fixture. |
| `e2e/lib/scene.ts` | In-page edit primitives: `addRect`, `updateElement`, `dragElement`, `typeText`, `undo`; readers `docElements`, `sceneElements`, `docBytes`, `tipHash`. |
| `e2e/lib/converge.ts` | `elementFingerprint`, `waitForConvergence`. |
| `e2e/specs/smoke.spec.ts` | Three agents join one board. |
| `e2e/specs/disjoint-edits.spec.ts` | Scenario 1. |
| `e2e/specs/same-element.spec.ts` | Scenario 2 (four cases). |
| `e2e/specs/freehand.spec.ts` | Scenario 2b: pencil strokes; measures automerge growth per point and commit behaviour. |
| `e2e/specs/soak.spec.ts` | Scenario 3 with metrics report under `e2e/__results__/`. |
| `e2e/README.md` | How to run, ports, what each scenario asserts, how to read the soak report. |

---

### Task 1: UI harness affordances (ports from URL, test hook)

**Files:**
- Create: `ui/src/testHook.ts`
- Modify: `ui/src/App.svelte:17-21` and `:55-62`
- Modify: `ui/src/Controller.svelte` (after `new SlateStore(...)`, around line 17-32)
- Modify: `ui/src/SlatePane.svelte` (the `setExcalidrawAPI` function, and the `$: session = activeBoard.session` reactive block)
- Test: `npm run check -w ui` (svelte-check) plus a manual dev-mode check in the browser console.

**Interfaces:**
- Produces on `window.__slate` (type `SlateTestHook`):
  - `store: SlateStore`, `synStore: SynStore`
  - `board?: Board`, `excalidrawAPI?: ExcalidrawImperativeAPI`
  - `boardGrammar`, `hc: { decodeHashFromBase64, encodeHashToBase64 }`
  - `excalidraw: { convertToExcalidrawElements, newElementWith, sceneCoordsToViewportCoords, CaptureUpdateAction }`
  - `docBytes(): number` (automerge `save` byte length of the active session doc)
  - `tipHash(): string | undefined` (base64 of the current Syn commit tip)
- Produces URL contract: `/?adminPort=N&appPort=M` selects the conductor in non-Weave mode.

- [ ] **Step 1: Write the hook module**

```ts
// ui/src/testHook.ts
// Dev/e2e-only surface for the Playwright harness in ../../e2e. Never installed
// in a packaged build (guarded by import.meta.env below).
import * as Automerge from "@automerge/automerge";
import { get } from "svelte/store";
import { decodeHashFromBase64, encodeHashToBase64 } from "@holochain/client";
import {
  convertToExcalidrawElements,
  newElementWith,
  sceneCoordsToViewportCoords,
  CaptureUpdateAction,
} from "@excalidraw/excalidraw";
import type { SynStore } from "@holochain-syn/core";
import type { SlateStore } from "./store";
import { boardGrammar, type Board } from "./board";
import type { ExcalidrawImperativeAPI } from "./excalidrawTypes";

export type SlateTestHook = {
  store?: SlateStore;
  synStore?: SynStore;
  board?: Board;
  excalidrawAPI?: ExcalidrawImperativeAPI;
  boardGrammar: typeof boardGrammar;
  hc: { decodeHashFromBase64: typeof decodeHashFromBase64; encodeHashToBase64: typeof encodeHashToBase64 };
  excalidraw: {
    convertToExcalidrawElements: typeof convertToExcalidrawElements;
    newElementWith: typeof newElementWith;
    sceneCoordsToViewportCoords: typeof sceneCoordsToViewportCoords;
    CaptureUpdateAction: typeof CaptureUpdateAction;
  };
  docBytes: () => number;
  tipHash: () => string | undefined;
};

declare global {
  interface Window { __slate?: SlateTestHook }
}

export const testHookEnabled = (): boolean =>
  !!(import.meta as any).env.DEV || (import.meta as any).env.VITE_E2E === "1";

/** Merge `partial` into window.__slate, creating the base hook on first call. */
export function installTestHook(partial: Partial<SlateTestHook>): void {
  if (!testHookEnabled()) return;
  if (!window.__slate) {
    const base: SlateTestHook = {
      boardGrammar,
      hc: { decodeHashFromBase64, encodeHashToBase64 },
      excalidraw: { convertToExcalidrawElements, newElementWith, sceneCoordsToViewportCoords, CaptureUpdateAction },
      docBytes: () => {
        const session = window.__slate?.board?.session;
        if (!session) return 0;
        return Automerge.save(get(session.docState) as any).byteLength;
      },
      tipHash: () => {
        const session = window.__slate?.board?.session;
        const tip = session ? get(session.currentTip) : undefined;
        return tip ? encodeHashToBase64(tip.entryHash) : undefined;
      },
    };
    window.__slate = base;
  }
  Object.assign(window.__slate, partial);
}
```

- [ ] **Step 2: Make App.svelte take ports from the URL and use the right app id**

Replace lines 17-21 of `ui/src/App.svelte`:

```ts
  const appId = import.meta.env.VITE_APP_ID ? import.meta.env.VITE_APP_ID : 'slate'
  const roleName = 'slate'
  // In non-Weave (standalone / e2e) mode the conductor can be chosen per page
  // with ?adminPort=N&appPort=M so one dev server can serve several agents.
  const urlParams = new URLSearchParams(window.location.search)
  const appPort = urlParams.get('appPort') ?? (import.meta.env.VITE_APP_PORT ? import.meta.env.VITE_APP_PORT : 8888)
  const adminPort = urlParams.get('adminPort') ?? import.meta.env.VITE_ADMIN_PORT
  const url = `ws://localhost:${appPort}`;
```

In the same file, the token request at line 60-62 names the wrong app. Change:

```ts
          tokenResp = await adminWebsocket.issueAppAuthenticationToken({
            installed_app_id: "notebooks",
          });
```
to
```ts
          tokenResp = await adminWebsocket.issueAppAuthenticationToken({
            installed_app_id: appId,
          });
```

- [ ] **Step 3: Install the store into the hook from Controller.svelte**

After the `let store: SlateStore = new SlateStore(...)` statement (around line 17-27) add:

```ts
  import { installTestHook } from './testHook';
  // ...
  installTestHook({ store, synStore })
```

(`synStore` is the variable Controller already passes into `setContext('synStore', ...)` at line 28; use that same variable.)

- [ ] **Step 4: Install the board and Excalidraw API from SlatePane.svelte**

Add the import next to the other imports:

```ts
  import { installTestHook } from "./testHook";
```

Change `setExcalidrawAPI`:

```ts
  const setExcalidrawAPI = (api) => {
    excalidrawAPI = api
    installTestHook({ excalidrawAPI: api, board: activeBoard })
  }
```

And after the line `$: session = activeBoard.session` add:

```ts
  $: installTestHook({ board: activeBoard })
```

- [ ] **Step 5: Type-check**

Run: `cd ui && npx svelte-check --tsconfig ./tsconfig.json 2>&1 | tail -1`
Expected: `svelte-check found 8 errors` (the 8 pre-existing ones; none in `testHook.ts`, `App.svelte`, `Controller.svelte`, `SlatePane.svelte`). If a new error mentions `window.__slate`, the `declare global` block is missing.

- [ ] **Step 6: Manual check in dev mode**

Run: `nix develop -c npm run dev` from the repo root, open the printed UI URL, create a profile and a canvas, then in the browser console:

```js
Object.keys(window.__slate)          // includes store, synStore, board, excalidrawAPI, docBytes, tipHash
window.__slate.docBytes() > 0        // true
```

Then `cd ui && npm run build && grep -c "__slate" dist/assets/*.js` must print `0` for every file (the hook is dead code in production because `import.meta.env.DEV` is false and `VITE_E2E` is unset).

- [ ] **Step 7: Commit**

```bash
git add ui/src/testHook.ts ui/src/App.svelte ui/src/Controller.svelte ui/src/SlatePane.svelte
git commit -m "ui: dev-only test hook and per-page conductor ports for the e2e harness"
```

---

### Task 2: e2e workspace and the three-conductor launcher

**Files:**
- Create: `e2e/package.json`, `e2e/tsconfig.json`, `e2e/playwright.config.ts`, `e2e/lib/ports.ts`, `e2e/lib/start-conductors.mjs`
- Modify: `package.json` (root) `workspaces` and add a `test:e2e` script
- Modify: `.gitignore` (add `/e2e/__results__/`, `/e2e/.sandboxes/`)
- Test: run the launcher by hand and query its status endpoint.

**Interfaces:**
- Produces: HTTP `GET http://127.0.0.1:${STATUS_PORT}/` → `{"agents":[{"adminPort":45101,"appPort":45201},{...},{...}]}` once all three admin ports accept TCP connections.
- Produces: `e2e/lib/ports.ts` exports `PORTS = { base, bootstrap, status, admin: number[], app: number[], ui }`.

- [ ] **Step 1: Workspace files**

`e2e/package.json`:
```json
{
  "name": "e2e",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "playwright test",
    "test:soak": "playwright test specs/soak.spec.ts",
    "conductors": "node lib/start-conductors.mjs"
  },
  "devDependencies": {
    "@playwright/test": "^1.62.1",
    "typescript": "^5.9.3"
  }
}
```

`e2e/tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": false,
    "types": ["node"],
    "skipLibCheck": true
  },
  "include": ["lib/**/*.ts", "specs/**/*.ts", "playwright.config.ts"]
}
```

Root `package.json`: change `"workspaces": ["ui", "tests"]` to `"workspaces": ["ui", "tests", "e2e"]` and add to `scripts`:
```json
    "test:e2e": "npm run build:happ && npm test -w e2e",
```

Append to `.gitignore`:
```
# e2e harness output and conductor sandboxes
/e2e/__results__/
/e2e/.sandboxes/
```

Then from the repo root run (outside the Claude sandbox, it writes the npm cache):
```bash
npm install
npx -w e2e playwright install chromium
```

- [ ] **Step 2: Ports module**

```ts
// e2e/lib/ports.ts
const base = Number(process.env.E2E_PORT_BASE ?? 45000);
export const AGENT_COUNT = 3;
export const PORTS = {
  base,
  bootstrap: base,
  status: base + 99,
  admin: Array.from({ length: AGENT_COUNT }, (_, i) => base + 101 + i),
  app: Array.from({ length: AGENT_COUNT }, (_, i) => base + 201 + i),
  ui: Number(process.env.E2E_UI_PORT ?? 5599),
};
```

- [ ] **Step 3: Launcher**

```js
// e2e/lib/start-conductors.mjs
// Starts a local bootstrap server and three sandboxed conductors running the
// slate happ, then serves their ports over HTTP so Playwright's webServer
// readiness check can wait on it. Kills everything it started on exit.
import { spawn, execSync } from "node:child_process";
import { createServer } from "node:http";
import { connect } from "node:net";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const base = Number(process.env.E2E_PORT_BASE ?? 45000);
const N = 3;
const bootstrapPort = base;
const statusPort = base + 99;
const adminPorts = Array.from({ length: N }, (_, i) => base + 101 + i);
const appPorts = Array.from({ length: N }, (_, i) => base + 201 + i);
const sandboxRoot = resolve(here, "../.sandboxes");
const happ = resolve(repo, "workdir/slate.happ");

const die = (msg) => { console.error(`start-conductors: ${msg}`); process.exit(1); };

const hcVersion = (() => { try { return execSync("hc --version", { encoding: "utf8" }).trim(); } catch { return ""; } })();
if (!/0\.7\./.test(hcVersion)) die(`need hc 0.7.x, got "${hcVersion || "none"}". Run inside \`nix develop\`.`);
if (!existsSync(happ)) die(`${happ} not found. Run \`npm run build:happ\` first.`);

rmSync(sandboxRoot, { recursive: true, force: true });
mkdirSync(sandboxRoot, { recursive: true });

const children = [];
const start = (cmd, args, opts = {}) => {
  const child = spawn(cmd, args, { cwd: repo, stdio: ["pipe", "inherit", "inherit"], detached: true, ...opts });
  children.push(child);
  child.on("exit", (code) => { if (!shuttingDown) { console.error(`start-conductors: ${cmd} exited with ${code}`); shutdown(1); } });
  return child;
};

let shuttingDown = false;
const shutdown = (code = 0) => {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const c of children) { try { process.kill(-c.pid, "SIGTERM"); } catch {} }
  setTimeout(() => process.exit(code), 500);
};
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => shutdown(0));

start("kitsune2-bootstrap-srv", ["--listen", `127.0.0.1:${bootstrapPort}`]);

const hc = start("hc", [
  "sandbox", "--piped", `-f=${adminPorts.join(",")}`,
  "generate", happ,
  "-n", String(N),
  "--root", sandboxRoot,
  `-d=${Array.from({ length: N }, (_, i) => `agent-${i}`).join(",")}`,
  `--run=${appPorts.join(",")}`,
  "-a", "slate",
  "network", "-b", `http://127.0.0.1:${bootstrapPort}`, "quic", `http://127.0.0.1:${bootstrapPort}/relay`,
], { env: { ...process.env, RUST_LOG: process.env.RUST_LOG ?? "warn" } });
hc.stdin.write("pass\n");
hc.stdin.end();

const portOpen = (port) => new Promise((res) => {
  const s = connect({ port, host: "127.0.0.1" });
  s.once("connect", () => { s.destroy(); res(true); });
  s.once("error", () => res(false));
});
const waitFor = async (port, label, timeoutMs = 120_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await portOpen(port)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  die(`${label} on port ${port} did not come up within ${timeoutMs}ms`);
};

for (let i = 0; i < N; i++) { await waitFor(adminPorts[i], `admin ${i}`); await waitFor(appPorts[i], `app ${i}`); }

const agents = adminPorts.map((adminPort, i) => ({ adminPort, appPort: appPorts[i] }));
createServer((_req, res) => {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ agents }));
}).listen(statusPort, "127.0.0.1", () => {
  console.log(`start-conductors: ready ${JSON.stringify(agents)} (status on http://127.0.0.1:${statusPort}/)`);
});
```

- [ ] **Step 4: Playwright config**

```ts
// e2e/playwright.config.ts
import { defineConfig, devices } from "@playwright/test";
import { PORTS } from "./lib/ports";

export default defineConfig({
  testDir: "./specs",
  outputDir: "./__results__/playwright",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  timeout: 180_000,
  expect: { timeout: 30_000 },
  use: {
    baseURL: `http://localhost:${PORTS.ui}`,
    viewport: { width: 1400, height: 900 },
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "node lib/start-conductors.mjs",
      url: `http://127.0.0.1:${PORTS.status}/`,
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      command: `npx -w ui vite --port ${PORTS.ui} --strictPort --clearScreen false`,
      cwd: "..",
      url: `http://localhost:${PORTS.ui}/`,
      reuseExistingServer: true,
      timeout: 120_000,
      env: { VITE_E2E: "1" },
    },
  ],
});
```

- [ ] **Step 5: Run the launcher by hand**

From the repo root, in a terminal with the Claude sandbox off:
```bash
nix develop -c node e2e/lib/start-conductors.mjs
```
Expected within about a minute: `start-conductors: ready [{"adminPort":45101,"appPort":45201},...]`.
In a second terminal: `curl -s http://127.0.0.1:45099/` prints the same JSON. Ctrl-C the launcher; `pgrep holochain` must print nothing (the process group was killed).

- [ ] **Step 6: Commit**

```bash
git add e2e/package.json e2e/tsconfig.json e2e/playwright.config.ts e2e/lib/ports.ts e2e/lib/start-conductors.mjs package.json package-lock.json .gitignore
git commit -m "e2e: playwright workspace and three-conductor launcher"
```

---

### Task 3: Agent fixture, board helpers, smoke scenario

**Files:**
- Create: `e2e/lib/agents.ts`, `e2e/specs/smoke.spec.ts`
- Test: `e2e/specs/smoke.spec.ts`

**Interfaces:**
- Produces:
  - `type Agent = { name: string; index: number; page: Page; context: BrowserContext; adminPort: number; appPort: number }`
  - `openAgent(browser: Browser, index: number): Promise<Agent>`
  - `createBoard(agent: Agent, name: string): Promise<string>` returns the board hash (base64)
  - `openBoard(agent: Agent, hashB64: string): Promise<void>` waits until that board is active and the Excalidraw API is installed
  - `test` (extended Playwright test) with fixture `agents: [Agent, Agent, Agent]`
- Consumes: `window.__slate` from Task 1, status JSON from Task 2.

- [ ] **Step 1: Write the smoke spec first**

```ts
// e2e/specs/smoke.spec.ts
import { expect } from "@playwright/test";
import { test, createBoard, openBoard } from "../lib/agents";

test("three agents join the same canvas", async ({ agents }) => {
  const [a, b, c] = agents;
  const hash = await createBoard(a, `smoke-${Date.now()}`);
  await Promise.all([openBoard(b, hash), openBoard(c, hash)]);
  for (const agent of agents) {
    await expect
      .poll(() => agent.page.evaluate(() => {
        const s = (window as any).__slate.board.session;
        return s ? Object.keys((s as any)._participants ? {} : {}).length : -1;
      }), { timeout: 5_000 })
      .toBeGreaterThanOrEqual(0); // placeholder assertion replaced below
  }
});
```

Replace the loop body with the real participant check (the `sessionParticipants` store on the workspace is a `Readable<AgentPubKey[]>`):

```ts
  for (const agent of agents) {
    await expect
      .poll(
        () => agent.page.evaluate(async () => {
          const h = (window as any).__slate;
          const { get } = await import("svelte/store");
          return get(h.board.workspace.sessionParticipants).length;
        }),
        { timeout: 90_000, message: `${agent.name} sees 3 session participants` },
      )
      .toBe(3);
  }
```

- [ ] **Step 2: Run it to see it fail**

Run: `cd e2e && nix develop -c npx playwright test specs/smoke.spec.ts`
Expected: fails to compile with `Cannot find module '../lib/agents'`.

- [ ] **Step 3: Write agents.ts**

```ts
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
      await page.getByRole("button", { name: "Save Profile" }).click();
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
```

- [ ] **Step 4: Run the smoke spec until it passes**

Run: `cd e2e && nix develop -c npx playwright test specs/smoke.spec.ts`
Expected: `1 passed`. Typical failure modes and the fix for each:
- Stuck at the profile prompt: the `sl-input` inner `input` selector did not match. Open `npx playwright test --headed` and inspect; adjust the locator in `openAgent`.
- `openBoard` times out: DHT gossip has not delivered the document. Confirm the three conductors share the bootstrap (launcher stdout shows one `kitsune2-bootstrap-srv`), then raise the poll window.
- Participants stay at 1 or 2: Syn discovers peers on `newPeersDiscoveryInterval` (30 s in `board.ts`). The 90 s poll covers it.

- [ ] **Step 5: Commit**

```bash
git add e2e/lib/agents.ts e2e/specs/smoke.spec.ts
git commit -m "e2e: agent fixture, board helpers, smoke scenario"
```

---

### Task 4: Scene primitives, convergence oracle, Scenario 1 (disjoint edits)

**Files:**
- Create: `e2e/lib/scene.ts`, `e2e/lib/converge.ts`, `e2e/specs/disjoint-edits.spec.ts`
- Test: `e2e/specs/disjoint-edits.spec.ts`

**Interfaces:**
- Produces in `scene.ts`:
  - `type El = { id: string; type: string; version: number; versionNonce: number; isDeleted: boolean; x: number; y: number; width: number; height: number; strokeColor: string; text?: string; index?: string | null; boundElements?: { id: string; type: string }[] | null }`
  - `addRect(page, { id, x, y, width, height, label? }): Promise<void>`
  - `updateElement(page, id, updates: Partial<El>): Promise<void>` (API path, bumps version via `newElementWith`)
  - `dragElement(page, id, dx, dy): Promise<void>` (real pointer)
  - `typeText(page, id, text): Promise<void>` (real double-click and keyboard)
  - `undo(page): Promise<void>` (Ctrl+Z)
  - `docElements(page): Promise<El[]>`, `sceneElements(page): Promise<El[]>`, `docBytes(page): Promise<number>`, `tipHash(page): Promise<string | undefined>`
  - `rects(els: El[]): El[]` live rectangles, `byId(els, id): El | undefined`
- Produces in `converge.ts`:
  - `elementFingerprint(els: El[]): string`
  - `waitForConvergence(agents: Agent[], opts?: { timeout?: number; settle?: number }): Promise<El[]>` resolves with the converged doc elements once all three docs are identical, every scene matches its doc, and that has held for `settle` ms (default 3000).

- [ ] **Step 1: Write the Scenario 1 spec**

```ts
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
```

- [ ] **Step 2: Run it to see it fail**

Run: `cd e2e && nix develop -c npx playwright test specs/disjoint-edits.spec.ts`
Expected: compile failure, `Cannot find module '../lib/scene'`.

- [ ] **Step 3: Write scene.ts**

```ts
// e2e/lib/scene.ts
// Edit primitives and readers that run inside the page through window.__slate.
// API-driven edits go through newElementWith / convertToExcalidrawElements so
// they carry the same version bumps a user edit would; pointer-driven ones use
// the real mouse and keyboard.
import type { Page } from "@playwright/test";

export type El = {
  id: string; type: string; version: number; versionNonce: number; isDeleted: boolean;
  x: number; y: number; width: number; height: number; strokeColor: string;
  text?: string; index?: string | null; boundElements?: { id: string; type: string }[] | null;
};

export const rects = (els: El[]) => els.filter((e) => e.type === "rectangle" && !e.isDeleted);
export const byId = (els: El[], id: string) => els.find((e) => e.id === id);

export async function addRect(page: Page, opts: { id: string; x: number; y: number; width: number; height: number; label?: string }) {
  await page.evaluate((o) => {
    const h = (window as any).__slate;
    const skeleton: any = { type: "rectangle", id: o.id, x: o.x, y: o.y, width: o.width, height: o.height };
    if (o.label) skeleton.label = { text: o.label };
    const created = h.excalidraw.convertToExcalidrawElements([skeleton]);
    h.excalidrawAPI.updateScene({
      elements: [...h.excalidrawAPI.getSceneElementsIncludingDeleted(), ...created],
      captureUpdate: h.excalidraw.CaptureUpdateAction.IMMEDIATELY,
    });
  }, opts);
}

export async function updateElement(page: Page, id: string, updates: Partial<El>) {
  await page.evaluate(({ id, updates }) => {
    const h = (window as any).__slate;
    const els = h.excalidrawAPI.getSceneElementsIncludingDeleted();
    if (!els.some((e: any) => e.id === id)) throw new Error(`updateElement: no element ${id} in scene`);
    const next = els.map((e: any) => (e.id === id ? h.excalidraw.newElementWith(e, updates) : e));
    h.excalidrawAPI.updateScene({ elements: next, captureUpdate: h.excalidraw.CaptureUpdateAction.IMMEDIATELY });
  }, { id, updates });
}

async function viewportCenter(page: Page, id: string): Promise<{ x: number; y: number }> {
  return page.evaluate((id) => {
    const h = (window as any).__slate;
    const el = h.excalidrawAPI.getSceneElements().find((e: any) => e.id === id);
    if (!el) throw new Error(`no live element ${id}`);
    const st = h.excalidrawAPI.getAppState();
    return h.excalidraw.sceneCoordsToViewportCoords({ sceneX: el.x + el.width / 2, sceneY: el.y + el.height / 2 }, st);
  }, id);
}

/** Drag an element with the real mouse (selection tool, 8 intermediate moves). */
export async function dragElement(page: Page, id: string, dx: number, dy: number) {
  await page.keyboard.press("Escape");
  await page.keyboard.press("1"); // selection tool
  const { x, y } = await viewportCenter(page, id);
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(x + (dx * i) / 8, y + (dy * i) / 8);
    await page.waitForTimeout(30);
  }
  await page.mouse.up();
}

/** Replace the text bound to a container (or of a text element) by double-clicking and typing. */
export async function typeText(page: Page, id: string, text: string) {
  await page.keyboard.press("Escape");
  await page.keyboard.press("1");
  const { x, y } = await viewportCenter(page, id);
  await page.mouse.dblclick(x, y);
  await page.locator(".excalidraw-textEditorContainer textarea").waitFor({ timeout: 5_000 });
  await page.keyboard.press("Control+a");
  await page.keyboard.type(text, { delay: 40 });
  await page.keyboard.press("Escape");
}

export async function undo(page: Page) {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+z");
}

const pick = (e: any): El => ({
  id: e.id, type: e.type, version: e.version, versionNonce: e.versionNonce, isDeleted: !!e.isDeleted,
  x: e.x, y: e.y, width: e.width, height: e.height, strokeColor: e.strokeColor,
  text: e.text, index: e.index ?? null, boundElements: e.boundElements ?? null,
});

export const docElements = (page: Page): Promise<El[]> =>
  page.evaluate(() => (window as any).__slate.board.state().excalidrawElements).then((els: any[]) => els.map(pick));

export const sceneElements = (page: Page): Promise<El[]> =>
  page.evaluate(() => (window as any).__slate.excalidrawAPI.getSceneElementsIncludingDeleted()).then((els: any[]) => els.map(pick));

export const docBytes = (page: Page): Promise<number> => page.evaluate(() => (window as any).__slate.docBytes());
export const tipHash = (page: Page): Promise<string | undefined> => page.evaluate(() => (window as any).__slate.tipHash());
```

Note on `pick`: it runs in Node on the serialized result, so `text` for a bound label lives on the separate text element, not on the rectangle. Tests that check label text look up the text element through `boundElements`.

- [ ] **Step 4: Write converge.ts**

```ts
// e2e/lib/converge.ts
import type { Agent } from "./agents";
import { docElements, sceneElements, type El } from "./scene";

/** Order-independent identity of a list of elements, including the merged content we care about. */
export function elementFingerprint(els: El[]): string {
  return JSON.stringify(
    [...els]
      .sort((p, q) => p.id.localeCompare(q.id))
      .map((e) => [e.id, e.version, e.versionNonce, e.isDeleted, e.x, e.y, e.width, e.height, e.strokeColor, e.text ?? null, e.index ?? null]),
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
```

- [ ] **Step 5: Run Scenario 1 until it passes**

Run: `cd e2e && nix develop -c npx playwright test specs/disjoint-edits.spec.ts`
Expected: `1 passed`. If phase 1 converges but a rectangle is missing, print each agent's `docElements` in the failure (add `console.log(JSON.stringify(await docElements(a.page)))` temporarily) and check whether the missing id ever reached that agent's doc; a missing id points at the Syn signal path, a present id with a stale version points at `elementSync.ts`.

- [ ] **Step 6: Commit**

```bash
git add e2e/lib/scene.ts e2e/lib/converge.ts e2e/specs/disjoint-edits.spec.ts
git commit -m "e2e: scene primitives, convergence oracle, disjoint-edits scenario"
```

---

### Task 5: Scenario 2 (simultaneous edits to the same element)

**Files:**
- Create: `e2e/specs/same-element.spec.ts`
- Test: itself

**Interfaces:**
- Consumes: everything from Tasks 3 and 4.

Four cases. Each asserts convergence first (the invariant that must always hold), then asserts the shape of the outcome. Outcomes for true conflicts are allowed to be either side's edit, or, for edits to different properties, a merge of both; the test records which happened in its output so the behavior is visible in the report.

- [ ] **Step 1: Write the spec**

```ts
// e2e/specs/same-element.spec.ts
// Scenario 2: two agents edit the same element at the same time while a third
// only watches. Convergence is mandatory; which edit wins is reported.
import { test, expect, createBoard, openBoard } from "../lib/agents";
import { addRect, updateElement, dragElement, typeText, undo, byId, docElements } from "../lib/scene";
import { waitForConvergence } from "../lib/converge";

async function setup(agents, name: string) {
  const [a, b, c] = agents;
  const hash = await createBoard(a, `${name}-${Date.now()}`);
  await Promise.all([openBoard(b, hash), openBoard(c, hash)]);
  await addRect(a.page, { id: "shared", x: 400, y: 300, width: 200, height: 120, label: "shared" });
  await waitForConvergence(agents);
}

test("concurrent reposition of the same element converges to one whole move or a merge", async ({ agents }) => {
  const [a, b] = agents;
  await setup(agents, "move");
  const before = byId(await docElements(a.page), "shared")!;

  await Promise.all([dragElement(a.page, "shared", 250, 0), dragElement(b.page, "shared", 0, 250)]);
  const els = await waitForConvergence(agents);
  const after = byId(els, "shared")!;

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
  await Promise.all([typeText(a.page, "shared", "alpha"), typeText(b.page, "shared", "beta")]);
  const els = await waitForConvergence(agents);
  const rect = byId(els, "shared")!;
  const textId = rect.boundElements?.find((be) => be.type === "text")?.id;
  expect(textId, "rect has a bound text element").toBeTruthy();
  const text = byId(els, textId!)!;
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
  const els = await waitForConvergence(agents);
  const after = byId(els, "shared")!;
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
```

- [ ] **Step 2: Run it**

Run: `cd e2e && nix develop -c npx playwright test specs/same-element.spec.ts`
Expected: all four pass, with one `[same-element] ... outcome:` line each in the output. Expected trouble spots:
- `typeText` cannot find the textarea: the double-click landed outside the rectangle because the viewport was scrolled. `viewportCenter` uses the live `appState`, so check that `sceneCoordsToViewportCoords` is exported under that name in `node_modules/@excalidraw/excalidraw/dist/types/excalidraw/index.d.ts`, and that the test hook (Task 1) re-exports it.
- The different-property test fails with the *scene* of one agent disagreeing with its doc while docs agree: that is a real reconcile edge in `SlatePane.svelte` (local copy kept by nonce while the doc merged both properties). Record it as a finding rather than loosening the assertion; the fix belongs in `elementSync.ts` and gets its own unit test there.
- The undo test reverts `shared` too: Excalidraw 0.18 delta history should not do that; if it does, check that `applyDocToScene` passes `CaptureUpdateAction.NEVER`.

- [ ] **Step 3: Commit**

```bash
git add e2e/specs/same-element.spec.ts
git commit -m "e2e: same-element scenario (move, text, properties, undo)"
```

---

### Task 5b: Scenario 2b (freehand pencil strokes)

**Files:**
- Create: `e2e/specs/freehand.spec.ts`
- Modify: `e2e/lib/scene.ts` (add `drawStroke`)
- Test: itself

**Why:** A pencil stroke produces one Excalidraw mutation per pointer move, so a single stroke bumps the element's version hundreds of times and grows its `points` array by hundreds of entries. Before 2026-09-10 the grammar replaced the whole element on every save, which multiplied the automerge ops by the number of saves during the stroke. `mergeElementsIntoDoc` now appends only new points when the stored array is a prefix of the incoming one (unit-tested in `tests/src/ui/elementSync.test.ts`, "freehand strokes"). This scenario checks the end-to-end cost with real pointer input and real Syn commits.

**Interfaces:**
- Produces `drawStroke(page, from: {x,y}, to: {x,y}, steps: number, pauseMs?: number): Promise<string>` returning the id of the freedraw element created (the new element is `getSceneElements().at(-1)` after the stroke). Uses the pencil tool (`p` key), moves the mouse `steps` times between the two page points with `pauseMs` between moves (default 8 ms, so a 300-step stroke lasts about 2.5 s and spans three throttled saves).
- Consumes `docBytes`, `tipHash`, `waitForConvergence`.

- [ ] **Step 1: Add `drawStroke` to `e2e/lib/scene.ts`**

```ts
/** Draw one freehand stroke with the real mouse; returns the new element's id. */
export async function drawStroke(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, steps: number, pauseMs = 8): Promise<string> {
  await page.keyboard.press("Escape");
  await page.keyboard.press("p"); // freedraw tool
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    // a gentle sine wobble so consecutive points are never identical
    const t = i / steps;
    await page.mouse.move(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t + Math.sin(t * 12) * 15);
    if (pauseMs) await page.waitForTimeout(pauseMs);
  }
  await page.mouse.up();
  await page.keyboard.press("Escape");
  return page.evaluate(() => {
    const els = (window as any).__slate.excalidrawAPI.getSceneElements();
    const last = els[els.length - 1];
    if (!last || last.type !== "freedraw") throw new Error(`drawStroke: last element is ${last?.type}`);
    return last.id as string;
  });
}
```

- [ ] **Step 2: Write the spec**

```ts
// e2e/specs/freehand.spec.ts
// Scenario 2b: pencil strokes. One stroke is hundreds of pointer moves; this
// measures what it costs in the automerge document and whether concurrent
// strokes from three agents all arrive intact.
import { test, expect, createBoard, openBoard } from "../lib/agents";
import { drawStroke, docBytes, tipHash, byId } from "../lib/scene";
import { waitForConvergence } from "../lib/converge";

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
  const els = await waitForConvergence(agents);
  const bytesAfter = await docBytes(a.page);

  const stroke = byId(els, id)!;
  const pointCount = await a.page.evaluate((id) => (window as any).__slate.board.state().excalidrawElements.find((e: any) => e.id === id).points.length, id);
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
  const els = await waitForConvergence(agents);
  for (const [i, id] of ids.entries()) {
    const el = byId(els, id)!;
    expect(el, `${agents[i].name}'s stroke ${id} converged`).toBeTruthy();
    expect(el.isDeleted).toBe(false);
  }
  expect(await Promise.all(agents.map(async (ag) => (await docBytes(ag.page))))).toHaveLength(3);
});
```

- [ ] **Step 3: Run it**

Run: `cd e2e && nix develop -c npx playwright test specs/freehand.spec.ts`
Expected: both pass; the `[freehand]` line reports bytes per point. Record that number in the README's scenario list after the first run. If `perPoint` is far above the ceiling, check that saves during the stroke hit the append path: temporarily log `result` from `mergeElementsIntoDoc` and confirm each save reports `updated: 1` with the point count growing rather than a whole-list rewrite. If `pointCount` is much lower than `STEPS`, Excalidraw is coalescing moves because `pauseMs` is too small for the page's frame rate; raise it to 16.

- [ ] **Step 4: Commit**

```bash
git add e2e/lib/scene.ts e2e/specs/freehand.spec.ts
git commit -m "e2e: freehand stroke scenario measuring document growth per point"
```

---

### Task 6: Scenario 3 (soak) with metrics report, and the README

**Files:**
- Create: `e2e/specs/soak.spec.ts`, `e2e/lib/metrics.ts`, `e2e/README.md`
- Test: `e2e/specs/soak.spec.ts` at a short setting, then one long run.

**Interfaces:**
- Produces `metrics.ts`:
  - `type Sample = { t: number; agent: string; docBytes: number; heapBytes: number | null; sceneCount: number; tip: string | undefined; longTasks: number; longTaskMaxMs: number }`
  - `installLongTaskObserver(page): Promise<void>`, `sample(agent): Promise<Sample>`
  - `type LatencyRecord = { id: string; version: number; from: string; sentAt: number; seenAt: Record<string, number> }`
  - `writeReport(path, report)` where `report = { params, samples: Sample[], latencies: LatencyRecord[], summary }`
- Parameters via env: `SOAK_ROUNDS` (default 60), `SOAK_INTERVAL_MS` (default 1000), `SOAK_SAMPLE_MS` (default 15000), `SOAK_MAX_P95_LATENCY_MS` (default 15000).

- [ ] **Step 1: Write metrics.ts**

```ts
// e2e/lib/metrics.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Agent } from "./agents";
import { docBytes, tipHash } from "./scene";

export type Sample = {
  t: number; agent: string; docBytes: number; heapBytes: number | null;
  sceneCount: number; tip: string | undefined; longTasks: number; longTaskMaxMs: number;
};
export type LatencyRecord = { id: string; version: number; from: string; sentAt: number; seenAt: Record<string, number> };

export async function installLongTaskObserver(agent: Agent) {
  await agent.page.evaluate(() => {
    const w = window as any;
    w.__longTasks = { count: 0, maxMs: 0 };
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) { w.__longTasks.count++; w.__longTasks.maxMs = Math.max(w.__longTasks.maxMs, e.duration); }
    }).observe({ entryTypes: ["longtask"] });
  });
}

export async function sample(agent: Agent): Promise<Sample> {
  const inPage = await agent.page.evaluate(() => {
    const w = window as any;
    return {
      heapBytes: (performance as any).memory?.usedJSHeapSize ?? null,
      sceneCount: w.__slate.excalidrawAPI.getSceneElementsIncludingDeleted().length,
      longTasks: w.__longTasks?.count ?? 0,
      longTaskMaxMs: w.__longTasks?.maxMs ?? 0,
    };
  });
  return { t: Date.now(), agent: agent.name, docBytes: await docBytes(agent.page), tip: await tipHash(agent.page), ...inPage };
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return NaN;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

export function writeReport(path: string, report: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(report, null, 2));
}
```

- [ ] **Step 2: Write the soak spec**

```ts
// e2e/specs/soak.spec.ts
// Scenario 3: three agents keep editing for a long time. Records propagation
// latency, automerge document size, commit tip changes, JS heap and long tasks,
// then requires convergence and a sane p95 latency.
import { test, expect, createBoard, openBoard, type Agent } from "../lib/agents";
import { addRect, updateElement, undo, docElements, byId, rects } from "../lib/scene";
import { waitForConvergence } from "../lib/converge";
import { installLongTaskObserver, sample, percentile, writeReport, type Sample, type LatencyRecord } from "../lib/metrics";

const ROUNDS = Number(process.env.SOAK_ROUNDS ?? 60);
const INTERVAL_MS = Number(process.env.SOAK_INTERVAL_MS ?? 1000);
const SAMPLE_MS = Number(process.env.SOAK_SAMPLE_MS ?? 15000);
const MAX_P95_MS = Number(process.env.SOAK_MAX_P95_LATENCY_MS ?? 15000);

test.setTimeout(ROUNDS * INTERVAL_MS * 2 + 10 * 60_000);

// Deterministic per-run RNG so a failing run can be replayed with SOAK_SEED.
function rng(seed: number) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

test("three agents editing continuously stay converged and responsive", async ({ agents }) => {
  const [a, b, c] = agents;
  const hash = await createBoard(a, `soak-${Date.now()}`);
  await Promise.all([openBoard(b, hash), openBoard(c, hash)]);
  await Promise.all(agents.map(installLongTaskObserver));

  const seed = Number(process.env.SOAK_SEED ?? Date.now() % 100000);
  console.log(`[soak] rounds=${ROUNDS} interval=${INTERVAL_MS}ms seed=${seed}`);
  const samples: Sample[] = [];
  const latencies: LatencyRecord[] = [];
  const pending: LatencyRecord[] = [];
  let stop = false;

  // Watcher: every 500 ms look for pending (id, version) pairs on the other agents' docs.
  const watcher = (async () => {
    while (!stop) {
      const docs = await Promise.all(agents.map((ag) => docElements(ag.page)));
      const now = Date.now();
      for (const rec of pending) {
        agents.forEach((ag, i) => {
          if (ag.name === rec.from || rec.seenAt[ag.name]) return;
          const el = byId(docs[i], rec.id);
          if (el && el.version >= rec.version) rec.seenAt[ag.name] = now;
        });
      }
      for (let i = pending.length - 1; i >= 0; i--) {
        if (Object.keys(pending[i].seenAt).length === agents.length - 1) { latencies.push(pending[i]); pending.splice(i, 1); }
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  })();

  // Sampler: periodic metrics per agent.
  const sampler = (async () => {
    while (!stop) {
      for (const ag of agents) samples.push(await sample(ag));
      const last = samples.slice(-agents.length);
      console.log(`[soak] ${last.map((s) => `${s.agent}: doc=${(s.docBytes / 1024).toFixed(0)}KB scene=${s.sceneCount} heap=${s.heapBytes ? (s.heapBytes / 1e6).toFixed(0) + "MB" : "?"} longTasks=${s.longTasks}/${s.longTaskMaxMs.toFixed(0)}ms`).join(" | ")}`);
      await new Promise((r) => setTimeout(r, SAMPLE_MS));
    }
  })();

  // Editors: each agent runs ROUNDS weighted random operations on its own elements.
  const editor = async (ag: Agent, agentSeed: number) => {
    const rand = rng(agentSeed);
    const mine: string[] = [];
    let counter = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const r = rand();
      const sent = async (id: string) => {
        const el = byId(await docElements(ag.page), id) ?? byId(await (await import("../lib/scene")).sceneElements(ag.page), id);
        if (el) pending.push({ id, version: el.version, from: ag.name, sentAt: Date.now(), seenAt: {} });
      };
      if (r < 0.3 || mine.length === 0) {
        const id = `${ag.name}-${counter++}`;
        await addRect(ag.page, { id, x: 100 + ag.index * 500 + rand() * 300, y: 100 + rand() * 600, width: 60 + rand() * 80, height: 40 + rand() * 60, label: id });
        mine.push(id);
        await sent(id);
      } else if (r < 0.7) {
        const id = mine[Math.floor(rand() * mine.length)];
        await updateElement(ag.page, id, { x: 100 + ag.index * 500 + rand() * 300, y: 100 + rand() * 600 });
        await sent(id);
      } else if (r < 0.85) {
        const id = mine[Math.floor(rand() * mine.length)];
        await updateElement(ag.page, id, { strokeColor: ["#e03131", "#2f9e44", "#1971c2", "#f08c00"][Math.floor(rand() * 4)] });
        await sent(id);
      } else if (r < 0.95) {
        const id = mine[Math.floor(rand() * mine.length)];
        await updateElement(ag.page, id, { isDeleted: true });
        await sent(id);
      } else {
        await undo(ag.page);
      }
      await ag.page.waitForTimeout(INTERVAL_MS * (0.5 + rand()));
    }
  };
  await Promise.all(agents.map((ag, i) => editor(ag, seed + i)));

  const finalEls = await waitForConvergence(agents, { timeout: 180_000, settle: 5_000 });
  stop = true;
  await Promise.all([watcher, sampler]);

  const ms = latencies.map((l) => Math.max(...Object.values(l.seenAt)) - l.sentAt);
  const summary = {
    rounds: ROUNDS, agents: agents.length, edits: latencies.length + pending.length, unpropagated: pending.length,
    latency: { p50: percentile(ms, 50), p95: percentile(ms, 95), max: Math.max(...ms) },
    liveRects: rects(finalEls).length, totalElements: finalEls.length,
    docBytes: Object.fromEntries(agents.map((ag) => [ag.name, samples.filter((s) => s.agent === ag.name).at(-1)?.docBytes])),
    commits: Object.fromEntries(agents.map((ag) => [ag.name, new Set(samples.filter((s) => s.agent === ag.name).map((s) => s.tip)).size])),
    longTaskMaxMs: Math.max(...samples.map((s) => s.longTaskMaxMs)),
  };
  const path = `__results__/soak-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeReport(path, { params: { ROUNDS, INTERVAL_MS, SAMPLE_MS, seed }, samples, latencies, summary });
  console.log(`[soak] summary ${JSON.stringify(summary)}\n[soak] report ${path}`);

  expect(pending.length, "every edit reached both other agents").toBe(0);
  expect(summary.latency.p95, `p95 propagation latency ${summary.latency.p95}ms`).toBeLessThan(MAX_P95_MS);
});
```

- [ ] **Step 3: Short run**

Run: `cd e2e && SOAK_ROUNDS=10 SOAK_INTERVAL_MS=500 nix develop -c npx playwright test specs/soak.spec.ts`
Expected: passes in about two minutes, prints a `[soak] summary` line, and a JSON file appears under `e2e/__results__/`.

- [ ] **Step 4: Long run**

Run: `cd e2e && SOAK_ROUNDS=300 nix develop -c npx playwright test specs/soak.spec.ts`
Expected: about six minutes of editing. Read the summary: the interesting numbers are `docBytes` growth per edit (bytes at end divided by `edits`), `commits` (Syn commits every 20 deltas, so roughly `edits / 20`), and `longTaskMaxMs`. These are recorded, not asserted, in this first version; pick thresholds after a few runs.

- [ ] **Step 5: README**

```markdown
# Slate multi-agent harness

Three conductors, three headless Chromium pages, one Vite server. Exercises
concurrent Excalidraw editing over Syn.

## Run

    npm run build:happ                      # once, or after zome changes
    cd e2e
    nix develop -c npx playwright test      # all scenarios
    nix develop -c npx playwright test specs/same-element.spec.ts
    SOAK_ROUNDS=300 nix develop -c npx playwright test specs/soak.spec.ts

Not runnable inside the Claude Code bash sandbox (Chromium needs a unix socket).
Ports default to 45000+ (`E2E_PORT_BASE`), Vite on 5599 (`E2E_UI_PORT`).
`--headed` shows the three windows; `--trace on` records everything.

## Scenarios

- `smoke`: three agents join one canvas.
- `disjoint-edits`: each agent draws and moves its own elements at the same
  time. Asserts nothing is lost and all three docs and scenes are identical.
- `same-element`: two agents edit one element at once (drag, text, different
  properties, undo). Convergence is asserted; which edit won is printed as
  `[same-element] ... outcome:`.
- `freehand`: real pencil strokes of 300 pointer moves, alone and from all
  three agents at once. Prints `[freehand] ... B/point`, the automerge growth
  per stroke point, and asserts it stays under 60.
- `soak`: continuous random editing. Writes `__results__/soak-<time>.json`
  with per-edit propagation latency, automerge doc size, commit tips, heap and
  long tasks per agent. Env: `SOAK_ROUNDS`, `SOAK_INTERVAL_MS`,
  `SOAK_SAMPLE_MS`, `SOAK_MAX_P95_LATENCY_MS`, `SOAK_SEED`.

## How it works

`ui/src/testHook.ts` installs `window.__slate` in dev / `VITE_E2E=1` builds.
`lib/scene.ts` edits through Excalidraw's own `newElementWith` and
`convertToExcalidrawElements` so versions bump like real edits, or through the
real mouse and keyboard. `lib/converge.ts` treats "converged" as: all docs
identical, every scene equal to its own doc, stable for 3 s.
```

- [ ] **Step 6: Commit**

```bash
git add e2e/specs/soak.spec.ts e2e/lib/metrics.ts e2e/README.md
git commit -m "e2e: soak scenario with metrics report, harness README"
```

---

## Self-Review

**Spec coverage.** Scenario 1 → Task 4. Scenario 2 (text and reposition, plus the different-property and undo cases that the sync rewrite specifically promised) → Task 5. Scenario 3 with performance data → Task 6. "Programmatically, three agents simultaneously" → Tasks 2 and 3.

**Placeholder scan.** The smoke spec in Task 3 Step 1 contains a throwaway assertion that is immediately replaced in the same step; it is there so the file exists before `agents.ts`. Everything else is concrete.

**Type consistency.** `Agent` fields (`name`, `index`, `page`, `context`, `adminPort`, `appPort`) are used identically in Tasks 3 to 6. `El` fields used in `converge.ts` and the specs (`id`, `version`, `versionNonce`, `isDeleted`, `x`, `y`, `strokeColor`, `text`, `index`, `boundElements`) are all produced by `pick` in `scene.ts`. `docBytes` and `tipHash` exist both on the hook (Task 1) and as page wrappers (Task 4) with the same names.

**Known risks the executor should expect.**
- `hc sandbox generate` argument order: the existing `start:happ` script puts `-f` before `generate` and `network` last; the launcher mirrors that. If `-d` or `--root` is rejected, drop them (sandbox dirs then land in the system temp dir).
- Shoelace inputs inside the profile prompt: Playwright pierces open shadow roots, so `sl-input[name="nickname"] input` should match; verify with `--headed` on the first run.
- Text editing in Excalidraw 0.18 uses a `textarea` inside `.excalidraw-textEditorContainer`; if the class changed, inspect the DOM once and fix the selector in `typeText`.
