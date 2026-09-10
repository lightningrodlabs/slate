// Copies Excalidraw's runtime font assets into public/ so the webhapp can load
// them offline (window.EXCALIDRAW_ASSET_PATH is set in src/main.ts). Runs on
// npm prestart / prebuild.
import { cpSync, mkdirSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
// The package `exports` map hides package.json, so resolve the prod entry instead.
const src = resolve(dirname(require.resolve("@excalidraw/excalidraw")), "fonts");
const dest = resolve(here, "../public/excalidraw-assets/fonts");

if (!existsSync(src)) {
  console.error(`copy-excalidraw-assets: fonts not found at ${src}`);
  process.exit(1);
}
mkdirSync(dirname(dest), { recursive: true });
cpSync(src, dest, { recursive: true });
console.log(`copy-excalidraw-assets: copied fonts to ${dest}`);
