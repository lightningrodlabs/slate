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

/** Give Excalidraw keyboard focus: click the canvas centre, then Escape to drop any selection. */
export async function focusCanvas(page: Page) {
  const box = await page.locator(".excalidraw__canvas.interactive").first().boundingBox();
  if (!box) throw new Error("focusCanvas: interactive canvas not found");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.press("Escape");
}

export async function addRect(page: Page, opts: { id: string; x: number; y: number; width: number; height: number; label?: string }) {
  await page.evaluate((o) => {
    const h = (window as any).__slate;
    const skeleton: any = { type: "rectangle", id: o.id, x: o.x, y: o.y, width: o.width, height: o.height };
    if (o.label) skeleton.label = { text: o.label };
    const created = h.excalidraw.convertToExcalidrawElements([skeleton], { regenerateIds: false });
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
  await focusCanvas(page);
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
  await focusCanvas(page);
  await page.keyboard.press("Escape");
  await page.keyboard.press("1");
  const { x, y } = await viewportCenter(page, id);
  await page.mouse.dblclick(x, y);
  await page.locator(".excalidraw-textEditorContainer textarea").waitFor({ timeout: 5_000 });
  await page.keyboard.press("Control+a");
  await page.keyboard.type(text, { delay: 40 });
  await page.keyboard.press("Escape");
}

/** Draw one freehand stroke with the real mouse; returns the new element's id.
 *  Remote updates are reconciled by fractional index, not append order, so under
 *  concurrent drawing the scene's last element can be another agent's stroke that
 *  arrived mid-gesture. Instead, snapshot the ids present before drawing and pick
 *  the new freedraw element that wasn't there before: if several are new (a remote
 *  stroke also landed during ours), the local stroke is the one whose last mutation
 *  (the pointer-up) is most recent. */
export async function drawStroke(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, steps: number, pauseMs = 8): Promise<string> {
  await focusCanvas(page);
  const before: string[] = await page.evaluate(() =>
    (window as any).__slate.excalidrawAPI.getSceneElementsIncludingDeleted().map((e: any) => e.id));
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
  return page.evaluate((beforeIds: string[]) => {
    const beforeSet = new Set(beforeIds);
    const els = (window as any).__slate.excalidrawAPI.getSceneElements();
    const candidates = els.filter((e: any) => e.type === "freedraw" && !beforeSet.has(e.id));
    if (candidates.length === 0) throw new Error("drawStroke: no new freedraw element found after stroke");
    if (candidates.length === 1) return candidates[0].id as string;
    candidates.sort((a: any, b: any) => (b.updated ?? 0) - (a.updated ?? 0));
    return candidates[0].id as string;
  }, before);
}

export async function undo(page: Page) {
  await focusCanvas(page);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+z");
}

const pick = (e: any): El => ({
  id: e.id, type: e.type, version: e.version, versionNonce: e.versionNonce, isDeleted: !!e.isDeleted,
  x: e.x, y: e.y, width: e.width, height: e.height, strokeColor: e.strokeColor,
  text: e.text, index: e.index ?? null, boundElements: e.boundElements ?? null,
});

/** The document's elements, freshly materialised in the page (see testHook.docSnapshot):
 *  `board.state()` would hand back the same object graph the live scene holds, so an
 *  oracle built on it could not tell a stale scene from its document. */
export const docElements = (page: Page): Promise<El[]> =>
  page.evaluate(() => (window as any).__slate.docSnapshot()).then((els: any[]) => els.map(pick));

export const sceneElements = (page: Page): Promise<El[]> =>
  page.evaluate(() => (window as any).__slate.excalidrawAPI.getSceneElementsIncludingDeleted()).then((els: any[]) => els.map(pick));

export const docBytes = (page: Page): Promise<number> => page.evaluate(() => (window as any).__slate.docBytes());
export const tipHash = (page: Page): Promise<string | undefined> => page.evaluate(() => (window as any).__slate.tipHash());
