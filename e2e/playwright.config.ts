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
      gracefulShutdown: { signal: "SIGTERM", timeout: 15_000 },
    },
    {
      // `npm run start -w ui`, not `vite` directly: the workspace's `prestart` runs
      // `copy-assets`, which puts Excalidraw's fonts under ui/public. Without it the
      // font requests 404 and text elements render with fallback metrics.
      command: "npm run start -w ui",
      cwd: "..",
      url: `http://localhost:${PORTS.ui}/`,
      reuseExistingServer: true,
      timeout: 120_000,
      env: { VITE_E2E: "1", UI_PORT: String(PORTS.ui) },
    },
  ],
});
