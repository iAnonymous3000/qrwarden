import { readFile, writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

import { COPY } from "../../src/copy";
import type { DecoderResponse } from "../../src/decoder/workerProtocol";
import { gotoControlled } from "../browser/support";

const smoke = process.env.QRWARDEN_ACCEPTANCE_SMOKE === "1";
if (!smoke && process.env.QRWARDEN_ACCEPTANCE_SMOKE !== undefined) {
  throw new TypeError("Set QRWARDEN_ACCEPTANCE_SMOKE=1 for a diagnostic or omit it for the full run");
}
const durationMs = smoke ? 10_000 : 20 * 60_000;
const imageCount = smoke ? 4 : 100;
const samplePeriodMs = smoke ? 5_000 : 60_000;
const maxGapMs = 10_000;
const profile = smoke ? "short diagnostic" : "20-minute synthetic camera and 100 image scans";

interface Counters {
  generatedFrames: number;
  startedTracks: number;
  stoppedTracks: number;
  cameraMisses: number;
  cameraDetections: number;
  firstMissMs: number;
  lastMissMs: number;
  maxGapMs: number;
  imageResults: number;
  failures: number;
}

declare global {
  interface Window {
    readonly qrwardenEndurance: Counters;
  }
}

async function installCamera(page: Page, marker: Buffer): Promise<void> {
  await page.addInitScript((png) => {
    const counters: Counters = {
      generatedFrames: 0, startedTracks: 0, stoppedTracks: 0,
      cameraMisses: 0, cameraDetections: 0, firstMissMs: 0, lastMissMs: 0, maxGapMs: 0,
      imageResults: 0, failures: 0,
    };
    Object.defineProperty(window, "qrwardenEndurance", { value: counters });
    // Count replies from the actual decoder. Do not retain messages, input
    // bytes, decoded values, frame pixels or references to finished workers.
    window.Worker = class extends Worker {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        this.addEventListener("message", ({ data }: MessageEvent<DecoderResponse>) => {
          if (data.type === "fatal" || data.type === "failure") counters.failures++;
          if (data.type !== "result") return;
          if (counters.startedTracks > counters.stoppedTracks && data.outcome.kind === "no-result") {
            const now = performance.now();
            if (counters.cameraMisses++ === 0) counters.firstMissMs = now;
            else counters.maxGapMs = Math.max(counters.maxGapMs, now - counters.lastMissMs);
            counters.lastMissMs = now;
          } else if (data.outcome.kind === "detections") {
            if (counters.startedTracks > counters.stoppedTracks) counters.cameraDetections++;
            else counters.imageResults++;
          } else {
            counters.failures++;
          }
        });
      }
    };

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        enumerateDevices: async () => [],
        getUserMedia: async () => {
          const canvas = document.createElement("canvas");
          canvas.width = 960;
          canvas.height = 720;
          const context = canvas.getContext("2d", { alpha: false })!;
          const stream = canvas.captureStream(12);
          const track = stream.getVideoTracks()[0]!;
          counters.startedTracks++;
          let showingCode = false;
          window.addEventListener("show-test-code", async () => {
            const bitmap = await createImageBitmap(new Blob([Uint8Array.from(png)], { type: "image/png" }));
            context.fillStyle = "white";
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(bitmap, (canvas.width - bitmap.width) / 2, (canvas.height - bitmap.height) / 2);
            bitmap.close();
            showingCode = true;
          }, { once: true });
          const timer = window.setInterval(() => {
            if (track.readyState === "ended") {
              window.clearInterval(timer);
              canvas.width = canvas.height = 0;
              counters.stoppedTracks++;
              return;
            }
            const frame = counters.generatedFrames++;
            // Motion and contrast exercise capture and decoding without
            // producing a scannable symbol before the observation period ends.
            if (!showingCode) {
              context.fillStyle = "#dedede";
              context.fillRect(0, 0, canvas.width, canvas.height);
              context.fillStyle = "#333";
              context.fillRect(430 + Math.sin(frame / 20) * 350, 90, 100, 540);
            }
            context.fillStyle = frame % 2 ? "#fff" : "#eee";
            context.fillRect(0, 0, 8, 8);
          }, 83);
          return stream;
        },
      },
    });
  }, [...marker]);
}

async function checkReportAndDismiss(page: Page, blocked: boolean): Promise<void> {
  const origin = blocked ? "https://books.example.org" : "https://fictional-team.pages.dev";
  await expect(page.locator("#result-title")).toBeFocused({ timeout: 15_000 });
  await expect(page.locator(".site-name")).toHaveText(new URL(origin).hostname);
  await expect(page.locator(".destination-origin")).toHaveText(origin);
  await expect(page.getByRole("button", { name: COPY.openLink, exact: true })).toHaveCount(0);
  if (blocked) {
    await expect(page.getByText(COPY.userInfoBody)).toBeVisible();
    await expect(page.getByRole("button", { name: COPY.continueToLink })).toHaveCount(0);
  } else {
    await expect(page.locator("#result-title")).toHaveText(COPY.noReviewHeading);
    await expect(page.getByRole("button", { name: COPY.continueToLink })).toBeEnabled();
  }
  await page.getByRole("button", { name: COPY.scanAnother }).press("Enter");
  await expect(page.getByRole("heading", { name: COPY.primaryMessage })).toBeFocused();
  await expect(page.locator("input[type=file]")).toHaveValue("");
  await expect(page.locator(".view-result, .view-selection, main video, dialog[open]")).toHaveCount(0);
  await expect.poll(() => page.workers().length, { intervals: [25, 100, 250] }).toBe(0);
}

async function deliverImage(page: Page, bytes: Buffer): Promise<void> {
  // Playwright 1.66.1's setInputFiles can keep a handle to every detached
  // picker until page close, biasing the DOM and heap samples. Deliver the
  // same FileList and events without passing any DOM handle to the driver.
  await page.evaluate((png) => {
    const input = document.querySelector<HTMLInputElement>("input[type=file]");
    if (!input || input.disabled) throw new Error("Image picker is unavailable");
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(png)], "sample.png", { type: "image/png" }));
    input.files = transfer.files;
    input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, [...bytes]);
}

test(profile, async ({ page, context, browser, baseURL }, testInfo) => {
  const marker = await readFile(new URL("../corpus/tenant.png", import.meta.url));
  const blocked = await readFile(new URL("../corpus/before-at.png", import.meta.url));
  let errors = 0;
  let nonlocalRequests = 0;
  let workersStarted = 0;
  let workersClosed = 0;
  page.on("pageerror", () => { errors++; });
  await context.route((url) => /^https?:$/u.test(url.protocol) && url.origin !== baseURL, (route) => {
    nonlocalRequests++;
    return route.abort();
  });
  await installCamera(page, marker);
  await gotoControlled(page);
  const served = await page.request.get("/");
  expect(served.status()).toBe(200);
  const release = served.headers()["x-qrwarden-release"];
  expect(release).toMatch(/^v\d+\.\d+\.\d+\+[0-9a-f]{40}$/u);
  if (process.env.QRWARDEN_COMMIT) expect(release?.split("+")[1]).toBe(process.env.QRWARDEN_COMMIT);
  await served.dispose();
  await expect(page.getByText(COPY.readyOfflineHeading, { exact: true })).toBeVisible({ timeout: 20_000 });
  await context.setOffline(true);
  await expect.poll(() => page.workers().length).toBe(0);
  page.on("worker", (worker) => {
    workersStarted++;
    worker.on("close", () => { workersClosed++; });
  });

  const cdp = await context.newCDPSession(page);
  const samples: object[] = [];
  const counters = () => page.evaluate(() => window.qrwardenEndurance);
  const record = async (phase: string, collectGarbage = false): Promise<Counters> => {
    // Only collect at idle, never during a sustained workload.
    if (collectGarbage) await cdp.send("HeapProfiler.collectGarbage");
    const state = await counters();
    const heap = await cdp.send("Runtime.getHeapUsage");
    const dom = await cdp.send("Memory.getDOMCounters");
    samples.push({
      phase, collectGarbage, ...state, workersStarted, workersClosed, errors, nonlocalRequests,
      pageJsHeapUsedBytes: heap.usedSize,
      pageBackingStorageBytes: heap.backingStorageSize,
      documents: dom.documents, nodes: dom.nodes, listeners: dom.jsEventListeners,
    });
    // Periodic numeric snapshots survive an interrupted run. Chromium's page
    // heap is only one component of memory use and can fluctuate with GC.
    await writeFile(testInfo.outputPath("measurements.json"), JSON.stringify({
      profile, release, chromium: browser.version(), durationMs, imageCount,
      scope: "Local synthetic stream and bundled fixtures. Page metrics exclude OS pressure and physical-device testing.",
      samples,
    }, null, 2));
    expect(errors + nonlocalRequests + state.failures).toBe(0);
    return state;
  };
  await record("baseline");
  await page.getByRole("button", { name: COPY.sourceCameraTitle }).press("Enter");
  await expect.poll(async () => (await counters()).cameraMisses, { timeout: 20_000 }).toBeGreaterThan(0);
  let previous = await record("camera-started");
  // Measure from the first real worker reply to the last. Sleeping through
  // a frozen preview, suspended tab or idle worker must never satisfy this.
  for (let target = samplePeriodMs; target <= durationMs; target += samplePeriodMs) {
    const checkpoint = await page.waitForFunction(({ target, maxGapMs }) => {
      const s = window.qrwardenEndurance;
      return s.lastMissMs - s.firstMissMs >= target || s.failures > 0 || s.stoppedTracks > 0 ||
        performance.now() - s.lastMissMs > maxGapMs;
    }, { target, maxGapMs }, { polling: 500, timeout: samplePeriodMs + 20_000 });
    await checkpoint.dispose();
    const state = await record("camera-running");
    expect(state.lastMissMs - state.firstMissMs).toBeGreaterThanOrEqual(target);
    expect(state.maxGapMs).toBeLessThanOrEqual(maxGapMs);
    expect(state.generatedFrames).toBeGreaterThan(previous.generatedFrames);
    expect(state.cameraMisses).toBeGreaterThan(previous.cameraMisses);
    expect(state.cameraDetections + state.stoppedTracks).toBe(0);
    expect(state.startedTracks).toBe(1);
    expect(page.workers()).toHaveLength(1);
    await expect(page.locator(".view-camera video")).toBeVisible();
    previous = state;
  }
  await page.evaluate(() => window.dispatchEvent(new Event("show-test-code")));
  await checkReportAndDismiss(page, false);
  await expect.poll(async () => (await counters()).stoppedTracks).toBe(1);
  const camera = await record("camera-stopped", true);
  expect(camera.cameraDetections).toBeGreaterThanOrEqual(2);

  for (let index = 1; index <= imageCount; index++) {
    // Alternate actionable and blocked reports so a stale result cannot pass.
    const isBlocked = index % 2 === 1;
    await deliverImage(page, isBlocked ? blocked : marker);
    await checkReportAndDismiss(page, isBlocked);
    if (index % 10 === 0 || index === imageCount) {
      const state = await record("images");
      expect(state.imageResults).toBe(index);
      expect(state.generatedFrames).toBe(camera.generatedFrames);
    }
  }
  expect(workersStarted).toBeGreaterThanOrEqual(imageCount + 1);
  expect(workersClosed).toBe(workersStarted);
  await record("finished", true);
  await cdp.detach();
});
