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
      command: `npx -w ui vite --port ${PORTS.ui} --strictPort --clearScreen false`,
      cwd: "..",
      url: `http://localhost:${PORTS.ui}/`,
      reuseExistingServer: true,
      timeout: 120_000,
      env: { VITE_E2E: "1" },
    },
  ],
});
