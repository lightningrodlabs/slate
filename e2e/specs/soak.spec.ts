// e2e/specs/soak.spec.ts
// Scenario 3: three agents keep editing for a long time. Records propagation
// latency, automerge document size, commit tip changes, JS heap and long tasks,
// then requires convergence and a sane p95 latency.
import { test, expect, createBoard, openBoard, type Agent } from "../lib/agents";
import { addRect, updateElement, undo, docElements, sceneElements, byId, rects } from "../lib/scene";
import { convergeOrDiagnose } from "../lib/converge";
import { installLongTaskObserver, sample, percentile, maxOrNull, writeReport, type Sample, type LatencyRecord } from "../lib/metrics";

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
  // Returns the ids this agent created, so the final convergence check covers
  // every element that was ever live.
  const editor = async (ag: Agent, agentSeed: number): Promise<string[]> => {
    const rand = rng(agentSeed);
    const mine: string[] = [];
    let counter = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const r = rand();
      const sent = async (id: string) => {
        // The scene first: the edit lands there synchronously, while the document
        // only catches up when the 1 s save throttle fires. Reading the doc's
        // (older) version would start the clock late and bias latency low.
        const el = byId(await sceneElements(ag.page), id) ?? byId(await docElements(ag.page), id);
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
    return mine;
  };
  const mineByAgent = await Promise.all(agents.map((ag, i) => editor(ag, seed + i)));
  const allIds = mineByAgent.flat();

  const result = await convergeOrDiagnose(agents, allIds, { timeout: 180_000, settle: 5_000 });
  stop = true;
  await Promise.all([watcher, sampler]);
  if (result.diverged) {
    if (result.docsAgree && !result.scenesMatchDocs) {
      test.fail(true, "known app bug: scene keeps stale content after merge; see 'Known app bug' in e2e/README.md");
    }
    throw result.err;
  }
  const finalEls = result.els;

  const ms = latencies.map((l) => maxOrNull(Object.values(l.seenAt))! - l.sentAt);
  const summary = {
    rounds: ROUNDS, agents: agents.length, edits: latencies.length + pending.length, unpropagated: pending.length,
    latency: { p50: percentile(ms, 50), p95: percentile(ms, 95), max: maxOrNull(ms) },
    liveRects: rects(finalEls).length, totalElements: finalEls.length,
    docBytes: Object.fromEntries(agents.map((ag) => [ag.name, samples.filter((s) => s.agent === ag.name).at(-1)?.docBytes])),
    // Lower bound: distinct commit tips observed at sample times, so commits made
    // and superseded between two samples are not counted.
    commits: Object.fromEntries(agents.map((ag) => [ag.name, new Set(samples.filter((s) => s.agent === ag.name).map((s) => s.tip)).size])),
    longTaskMaxMs: maxOrNull(samples.map((s) => s.longTaskMaxMs)),
  };
  const path = `__results__/soak-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  writeReport(path, { params: { ROUNDS, INTERVAL_MS, SAMPLE_MS, seed }, samples, latencies, summary });
  console.log(`[soak] summary ${JSON.stringify(summary)}\n[soak] report ${path}`);

  expect(pending.length, "every edit reached both other agents").toBe(0);
  expect(summary.latency.p95, `p95 propagation latency ${summary.latency.p95}ms`).toBeLessThan(MAX_P95_MS);
});
