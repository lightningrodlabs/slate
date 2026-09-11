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

/** `Math.max` of a possibly empty list: `Math.max(...[])` is -Infinity, which would
 *  be reported as a real measurement. */
export function maxOrNull(values: number[]): number | null {
  return values.length === 0 ? null : Math.max(...values);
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
