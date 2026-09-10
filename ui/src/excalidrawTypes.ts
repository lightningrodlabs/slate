// Single place that knows where @excalidraw/excalidraw 0.18 keeps its type
// declarations. The package only exposes them through its `exports` map, which
// needs TypeScript's "bundler" module resolution; svelte-check 2.x bundles
// TypeScript 4.9, which predates that, so we reach into dist/types directly.
export type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/dist/types/excalidraw/types";
export type {
  ExcalidrawElement,
  OrderedExcalidrawElement,
} from "@excalidraw/excalidraw/dist/types/excalidraw/element/types";
export type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/dist/types/excalidraw/data/reconcile";
