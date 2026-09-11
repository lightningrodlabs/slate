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
import type { ExcalidrawElement, ExcalidrawImperativeAPI } from "./excalidrawTypes";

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
  docSnapshot: () => ExcalidrawElement[];
  tipHash: () => string | undefined;
  participantCount: () => number;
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
      // A freshly materialised copy of the document's elements. `board.state()` is a
      // `get()` of a derived store, so successive reads inside one document version
      // hand back the same object graph the live scene may be holding; an oracle
      // built on that cannot tell the scene and the doc apart.
      docSnapshot: () => {
        const session = window.__slate?.board?.session;
        if (!session) return [];
        const doc = Automerge.toJS(get(session.docState) as any) as any;
        return (doc?.excalidrawElements ?? []) as ExcalidrawElement[];
      },
      tipHash: () => {
        const session = window.__slate?.board?.session;
        const tip = session ? get(session.currentTip) : undefined;
        return tip ? encodeHashToBase64(tip.entryHash) : undefined;
      },
      participantCount: () => {
        const board = window.__slate?.board;
        if (!board) return 0;
        // sessionParticipants is an AsyncReadable (Readable<AsyncStatus<AgentPubKey[]>>),
        // not a plain Readable<AgentPubKey[]>, so unwrap the "complete" status before
        // reading .length.
        const status = get(board.workspace.sessionParticipants);
        return "value" in status ? status.value.length : 0;
      },
    };
    window.__slate = base;
  }
  Object.assign(window.__slate, partial);
}
