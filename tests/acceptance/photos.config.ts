import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const port = process.env.QRWARDEN_ACCEPTANCE_PORT ?? "4174";
if (!/^[1-9]\d{0,4}$/u.test(port) || Number(port) > 65_535) {
  throw new TypeError("QRWARDEN_ACCEPTANCE_PORT must be a valid TCP port");
}
const baseURL = `http://127.0.0.1:${port}`;
if (process.env.TEST_WORKER_INDEX === undefined) {
  const stamp = new Date().toISOString().replace(/[:.]/gu, "-");
  process.env.QRWARDEN_PHOTO_RUN_ID = `${stamp}-${process.pid}`;
}
const runId = process.env.QRWARDEN_PHOTO_RUN_ID;
if (!runId || !/^[0-9TZ-]+$/u.test(runId)) throw new TypeError("Invalid photo run ID");

// Deliberately measure the selected production build without replacing it.
export default defineConfig({
  testDir: ".",
  testMatch: "photos.spec.ts",
  outputDir: `../../.cache/qrwarden/photo-results/${runId}`,
  forbidOnly: true,
  workers: 1,
  retries: 0,
  timeout: 5 * 60_000,
  reporter: "list",
  use: { baseURL, screenshot: "off", trace: "off", video: "off" },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "firefox", use: { browserName: "firefox" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
  webServer: {
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    command: "npm run serve:dist",
    env: { PORT: port },
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
