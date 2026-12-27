import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const port = process.env.QRWARDEN_ACCEPTANCE_PORT ?? "4174";
if (!/^[1-9]\d{0,4}$/u.test(port) || Number(port) > 65_535) {
  throw new TypeError("QRWARDEN_ACCEPTANCE_PORT must be a valid TCP port");
}
const baseURL = `http://127.0.0.1:${port}`;

// Playwright clears outputDir at startup and reloads this config in the
// worker. Give each invocation its own directory outside the browser suite's
// test-results tree, and carry the same run ID into the worker.
const profile = process.env.QRWARDEN_ACCEPTANCE_SMOKE === "1" ? "smoke" : "full";
if (process.env.TEST_WORKER_INDEX === undefined) {
  const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
  process.env.QRWARDEN_ENDURANCE_RUN_ID = `${stamp}-${process.pid}`;
}
const runId = process.env.QRWARDEN_ENDURANCE_RUN_ID;
if (!runId || !/^[0-9TZ-]+$/u.test(runId)) throw new TypeError("Invalid endurance run ID");

// Opt-in only. The ordinary browser suite also replaces dist, so run it separately.
export default defineConfig({
  testDir: ".",
  testMatch: "endurance.spec.ts",
  outputDir: `../../.cache/qrwarden/endurance-results/${runId}-${profile}`,
  forbidOnly: true,
  workers: 1,
  retries: 0,
  timeout: 40 * 60_000,
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    browserName: "chromium",
    baseURL,
    serviceWorkers: "allow",
    screenshot: "off",
    trace: "off",
    video: "off",
    acceptDownloads: false,
  },
  webServer: {
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    command: "npm run build && npm run serve:dist",
    env: { PORT: port },
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
