import { defineConfig, devices } from "@playwright/test";

const mobileOnly = /(?:mobile|touch)\.spec\.ts/u;
const mobileTests = [mobileOnly, /stream\.spec\.ts/u, /first-control\.spec\.ts/u];
const configuredBrowserPort = process.env.QRWARDEN_TEST_PORT ?? "4173";
if (!/^\d+$/u.test(configuredBrowserPort)) {
  throw new TypeError("QRWARDEN_TEST_PORT must contain only decimal digits");
}
const browserPort = Number(configuredBrowserPort);
if (!Number.isInteger(browserPort) || browserPort < 1 || browserPort > 65_535) {
  throw new RangeError("QRWARDEN_TEST_PORT must be between 1 and 65535");
}
const browserBaseURL = `http://127.0.0.1:${browserPort}`;

export default defineConfig({
  testDir: "tests/browser",
  outputDir: "test-results",
  fullyParallel: false,
  forbidOnly: true,
  // Every test starts from a fresh context and performs a real service-worker
  // first install before its flow can begin. Keep the outer test budget above
  // the helper's bounded controller checks so those checks can fail with their
  // own retained trace and diagnostic state instead of being killed first.
  //
  // This does not classify a long install as healthy: the helper's deadline is
  // still a failure, and CI uploads the failed first attempt even if retrying
  // with a fresh browser process recovers.
  timeout: 120_000,
  // A single clean-browser retry preserves the original failed attempt as
  // evidence while distinguishing a transient process/context/service-worker
  // state from a persistent regression.
  retries: process.env.CI ? 1 : 0,
  // Independent loopback servers isolate redeployment swaps. Keep each
  // spec serial and leave headroom for the time-limited Pages build.
  workers: process.env.CI ? 2 : 1,
  reporter: [["line"], ["./tests/browser/cameraPreviewReporter.ts"]],
  use: {
    baseURL: browserBaseURL,
    serviceWorkers: "allow",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure"
  },
  projects: [
    {
      name: "chromium",
      testIgnore: mobileOnly,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "firefox",
      testIgnore: mobileOnly,
      use: { ...devices["Desktop Firefox"] },
    },
    {
      name: "webkit",
      testIgnore: mobileOnly,
      use: { ...devices["Desktop Safari"] },
    },
    {
      name: "android",
      testMatch: mobileTests,
      use: { ...devices["Pixel 5"] },
    },
    {
      name: "android-narrow",
      testMatch: mobileTests,
      use: {
        ...devices["Pixel 5"],
        viewport: { width: 320, height: 568 },
      },
    },
    {
      name: "android-280-reflow",
      testMatch: mobileTests,
      use: {
        ...devices["Pixel 5"],
        viewport: { width: 280, height: 653 },
      },
    },
    {
      name: "ios",
      testMatch: mobileTests,
      use: { ...devices["iPhone 14"] },
    },
  ],
  webServer: {
    command: "npm run build && npm run serve:dist",
    env: { PORT: String(browserPort) },
    url: browserBaseURL,
    reuseExistingServer: false,
    timeout: 120_000
  }
});
