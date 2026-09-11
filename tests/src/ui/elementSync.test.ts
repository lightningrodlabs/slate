import { describe, it, expect } from "vitest";
import * as Automerge from "@automerge/automerge";
import {
  incomingWins,
  elementsNewerThanDoc,
  mergeElementsIntoDoc,
  docElementsForScene,
  sceneNeedsUpdate,
} from "../../../ui/src/elementSync";

const el = (id: string, version: number, versionNonce = 1, extra: Record<string, unknown> = {}) =>
  ({ id, version, versionNonce, type: "rectangle", x: 0, y: 0, isDeleted: false, ...extra }) as any;

describe("incomingWins (Excalidraw's reconciliation rule)", () => {
  it("newer version wins", () => {
    expect(incomingWins(el("a", 2), el("a", 1))).toBe(true);
    expect(incomingWins(el("a", 1), el("a", 2))).toBe(false);
  });
  it("same version: lower nonce wins, equal nonce is not newer", () => {
    expect(incomingWins(el("a", 2, 5), el("a", 2, 9))).toBe(true);
    expect(incomingWins(el("a", 2, 9), el("a", 2, 5))).toBe(false);
    expect(incomingWins(el("a", 2, 5), el("a", 2, 5))).toBe(false);
  });
});

describe("elementsNewerThanDoc", () => {
  it("returns only elements the doc lacks or that beat the doc's copy", () => {
    const doc = [el("a", 3), el("b", 1), el("c", 2, 5)];
    const local = [el("a", 2), el("b", 2), el("c", 2, 3), el("d", 1)];
    expect(elementsNewerThanDoc(local, doc).map(e => e.id)).toEqual(["b", "c", "d"]);
  });
  it("is empty when the scene echoes the doc", () => {
    const doc = [el("a", 3, 7)];
    expect(elementsNewerThanDoc([el("a", 3, 7)], doc)).toEqual([]);
  });
});

describe("mergeElementsIntoDoc on plain arrays", () => {
  it("adds unknown elements and strips undefined values deeply", () => {
    const doc: any[] = [];
    mergeElementsIntoDoc(doc, [el("a", 1, 1, { customData: undefined, roundness: { type: 3, value: undefined } })]);
    expect(doc).toHaveLength(1);
    expect("customData" in doc[0]).toBe(false);
    expect("value" in doc[0].roundness).toBe(false);
  });
  it("updates only when incoming is newer, and only the changed properties", () => {
    const doc = [el("a", 2, 5, { x: 10, strokeColor: "#000" })];
    const stored = doc[0];
    const res = mergeElementsIntoDoc(doc, [el("a", 3, 1, { x: 20, strokeColor: "#000" })]);
    expect(res).toEqual({ added: 0, updated: 1, skipped: 0 });
    expect(doc[0]).toBe(stored); // mutated in place, not replaced
    expect(doc[0].x).toBe(20);
    expect(doc[0].version).toBe(3);
  });
  it("skips stale elements so a lagging peer cannot revert newer work", () => {
    const doc = [el("a", 5, 1, { x: 99 })];
    const res = mergeElementsIntoDoc(doc, [el("a", 4, 1, { x: 1 })]);
    expect(res.skipped).toBe(1);
    expect(doc[0].x).toBe(99);
  });
  it("removes properties the newer element no longer carries", () => {
    const doc = [el("a", 1, 1, { link: "http://x" })];
    mergeElementsIntoDoc(doc, [el("a", 2, 1)]);
    expect("link" in doc[0]).toBe(false);
  });
  it("propagates undo: an undone element carries a higher version and is applied", () => {
    const doc = [el("a", 2, 1, { isDeleted: true })];
    mergeElementsIntoDoc(doc, [el("a", 3, 1, { isDeleted: false })]);
    expect(doc[0].isDeleted).toBe(false);
  });
});

describe("mergeElementsIntoDoc inside automerge", () => {
  const base = () => Automerge.from({ excalidrawElements: [el("a", 1, 1, { x: 0, strokeColor: "#000", points: [[0, 0], [1, 1]] })] });

  it("works on automerge list proxies", () => {
    let doc = base();
    doc = Automerge.change(doc, d => {
      mergeElementsIntoDoc(d.excalidrawElements as any, [el("a", 2, 1, { x: 5, strokeColor: "#000", points: [[0, 0], [2, 2]] }), el("b", 1)]);
    });
    const js = Automerge.toJS(doc) as any;
    expect(js.excalidrawElements).toHaveLength(2);
    expect(js.excalidrawElements[0].x).toBe(5);
    expect(js.excalidrawElements[0].points).toEqual([[0, 0], [2, 2]]);
  });

  it("merges concurrent edits to different properties of the same element", () => {
    const d0 = base();
    const a = Automerge.change(Automerge.clone(d0), d => {
      mergeElementsIntoDoc(d.excalidrawElements as any, [el("a", 2, 100, { x: 50, strokeColor: "#000", points: [[0, 0], [1, 1]] })]);
    });
    const b = Automerge.change(Automerge.clone(d0), d => {
      mergeElementsIntoDoc(d.excalidrawElements as any, [el("a", 2, 200, { x: 0, strokeColor: "red", points: [[0, 0], [1, 1]] })]);
    });
    const merged = Automerge.toJS(Automerge.merge(a, b)) as any;
    const e = merged.excalidrawElements[0];
    expect(e.x).toBe(50);
    expect(e.strokeColor).toBe("red");
    expect(e.version).toBe(2);
    expect([100, 200]).toContain(e.versionNonce);
  });

  it("does not produce a change when the scene merely echoes the doc", () => {
    const d0 = base();
    const d1 = Automerge.change(d0, d => {
      const echo = (Automerge.toJS(d0) as any).excalidrawElements;
      mergeElementsIntoDoc(d.excalidrawElements as any, echo);
    });
    expect(Automerge.getChanges(d0, d1)).toHaveLength(0);
  });
});

describe("docElementsForScene", () => {
  it("returns deep copies: Excalidraw mutates scene elements in place and must not touch the doc", () => {
    const source = el("a", 1, 1, { x: 0, points: [[0, 0], [1, 1]] });
    const docState = { excalidrawElements: [source] };
    const [copy] = docElementsForScene(docState as any);
    expect(copy).toEqual(source);
    expect(copy).not.toBe(source);
    copy.x = 99;
    copy.version = 7;
    (copy.points as number[][])[0][0] = 42;
    (copy.points as number[][]).push([2, 2]);
    expect(source.x).toBe(0);
    expect(source.version).toBe(1);
    expect(source.points).toEqual([[0, 0], [1, 1]]);
  });
  it("is empty when the document has no elements yet", () => {
    expect(docElementsForScene(undefined)).toEqual([]);
    expect(docElementsForScene({} as any)).toEqual([]);
  });
});

describe("sceneNeedsUpdate", () => {
  it("is false when the reconciled list matches the scene", () => {
    const local = [el("a", 1, 1, { x: 5 }), el("b", 2, 3)];
    const reconciled = [el("a", 1, 1, { x: 5 }), el("b", 2, 3)];
    expect(sceneNeedsUpdate(local, reconciled)).toBe(false);
    // and the common case, where reconcile hands back the very same local objects
    expect(sceneNeedsUpdate(local, local)).toBe(false);
  });
  it("is true when content differs at equal version and nonce (the post-merge tie)", () => {
    expect(sceneNeedsUpdate([el("a", 4, 9, { x: 0 })], [el("a", 4, 9, { x: 250 })])).toBe(true);
  });
  it("is true when the order of ids differs", () => {
    expect(sceneNeedsUpdate([el("a", 1, 1), el("b", 1, 1)], [el("b", 1, 1), el("a", 1, 1)])).toBe(true);
  });
  it("is true when the lengths differ", () => {
    expect(sceneNeedsUpdate([el("a", 1, 1)], [])).toBe(true);
    expect(sceneNeedsUpdate([], [el("a", 1, 1)])).toBe(true);
  });
  it("is true when a version bump arrives", () => {
    expect(sceneNeedsUpdate([el("a", 1, 1)], [el("a", 2, 1)])).toBe(true);
  });
});

describe("freehand strokes: growing point arrays", () => {
  const stroke = (n: number) => Array.from({ length: n }, (_, i) => [i, i * 2]);

  it("appends only the new points when the stored array is a prefix of the incoming one", () => {
    let doc = Automerge.from({ excalidrawElements: [el("pen", 1, 1, { type: "freedraw", points: stroke(3) })] });
    const before = doc;
    doc = Automerge.change(doc, d => {
      mergeElementsIntoDoc(d.excalidrawElements as any, [el("pen", 2, 1, { type: "freedraw", points: stroke(300) })]);
    });
    const js = Automerge.toJS(doc) as any;
    expect(js.excalidrawElements[0].points).toEqual(stroke(300));
    // A wholesale replacement would delete 3 and insert 300 list entries plus 600
    // coordinate values; an append inserts only the 297 new pairs.
    const change = Automerge.decodeChange(Automerge.getLastLocalChange(doc)!);
    expect(change.ops.length).toBeLessThan(297 * 3 + 20);
    expect(change.ops.length).toBeGreaterThan(297);
    // and a second, equally long stroke segment costs the same again, not O(total)
    const doc2 = Automerge.change(doc, d => {
      mergeElementsIntoDoc(d.excalidrawElements as any, [el("pen", 3, 1, { type: "freedraw", points: stroke(600) })]);
    });
    const change2 = Automerge.decodeChange(Automerge.getLastLocalChange(doc2)!);
    expect(change2.ops.length).toBeLessThan(300 * 3 + 20);
  });

  it("still replaces the array when the incoming one is not an extension", () => {
    const doc = [el("pen", 1, 1, { points: [[0, 0], [5, 5]] })];
    mergeElementsIntoDoc(doc, [el("pen", 2, 1, { points: [[0, 0], [9, 9], [10, 10]] })]);
    expect(doc[0].points).toEqual([[0, 0], [9, 9], [10, 10]]);
  });
});
