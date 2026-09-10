import './app.css';
// Excalidraw 0.18 no longer injects its stylesheet; it must be imported explicitly.
import '@excalidraw/excalidraw/index.css';
import App from './App.svelte';
// import { setBasePath } from '@shoelace-style/shoelace/dist/utilities/base-path.js';
// setBasePath('/@shoelace-style/shoelace/dist');

// Excalidraw 0.18 loads its fonts at runtime from this base (falling back to a
// public CDN when unset). The fonts are copied into public/excalidraw-assets by
// scripts/copy-excalidraw-assets.mjs (npm prestart/prebuild) so the webhapp works
// offline inside Moss.
(window as any).EXCALIDRAW_ASSET_PATH = new URL('excalidraw-assets/', document.baseURI).href;

const app = new App({
  target: document.body,
});

export default app;
