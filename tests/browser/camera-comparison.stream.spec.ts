// Opt in with QRWARDEN_CAMERA_COMPARISON=1 or 2 and the same --workers
// value. Select this file with --project=webkit --project=ios --repeat-each=100 --retries=0.
// Each slot gets a fresh context. Rotate the first arm across repetitions.
import { expect, test, type Browser, type Page } from "@playwright/test";
import type { DecoderRequest, DecoderResponse } from "../../src/decoder/workerProtocol";
import { notePreview, startPairStream, supplyFrames } from "./cameraPreview";
import { comparisonArms as arms, comparisonWorkers } from "./cameraPreviewReporter";
import { gotoControlled, watchSelectionTransfers } from "./support";

const fixture = new URL("./fixtures/unsupported-pair.png", import.meta.url);

// Use the built reader's actual name. The temporary page closes before any
// trial and its service worker never controls a plain player.
async function observeWorkerName(browser: Browser, baseURL: string | undefined): Promise<string> {
  if (!baseURL) throw new Error("Camera comparison needs the local test server");
  const page = await browser.newPage({ baseURL });
  try {
    await page.addInitScript(() => {
      window.Worker = class extends Worker {
        constructor(...args: ConstructorParameters<typeof Worker>) {
          super(...args);
          if (args[1]?.name) document.body.dataset.reader = args[1].name;
        }
      };
    });
    await gotoControlled(page);
    await expect(page.locator(".offline-ready")).toBeVisible({ timeout: 20_000 });
    const name = await page.locator("body").getAttribute("data-reader");
    if (!name) throw new Error("Missing production decoder identity");
    return name;
  } finally {
    await page.close();
  }
}

async function runPlayer(page: Page, workerName: string | null): Promise<void> {
  const arm = workerName ? "worker" : "plain";
  const path = "/camera-comparison.html";
  await page.route(path, (route) => route.fulfill({
    contentType: "text/html",
    body: '<!doctype html><meta name="viewport" content="width=device-width"><video autoplay muted playsinline style="max-width:100%;max-height:70vh"></video>',
  }), { times: 1 });
  await page.goto(path);
  notePreview(arm, "starts");
  const result = await page.evaluate(async (name) => {
    if (navigator.serviceWorker.controller) throw new Error("Control has a service worker");
    const video = document.querySelector("video")!;
    const worker = name ? new Worker("/decoder-worker.js", { type: "module", name }) : null;
    const receive = () => new Promise<DecoderResponse>((resolve, reject) => {
      if (!worker) throw new Error("No decoder");
      worker.onmessage = ({ data }: MessageEvent<DecoderResponse>) => resolve(data);
      worker.onerror = () => reject(new Error("Control worker failed"));
    });
    const ready = worker && receive();
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    let frames = 0;
    let decoded = 0;
    try {
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play();
      if (ready) {
        const response = await ready;
        if (response.type !== "ready" || response.identity !== name) throw new Error("Control decoder unavailable");
      }
      // Match the scanner's maximum sample rate and single-flight rule.
      // The loaded player decodes unrelated blank pixels. No QRWarden
      // application code reads from, draws or controls either video.
      const blank = document.createElement("canvas");
      blank.width = 960;
      blank.height = 720;
      const context = blank.getContext("2d", { alpha: false })!;
      context.fillStyle = "white";
      context.fillRect(0, 0, blank.width, blank.height);
      do {
        const start = performance.now();
        const presented = await new Promise<boolean>((resolve) => {
          const id = video.requestVideoFrameCallback(() => {
            window.clearTimeout(timeout);
            resolve(true);
          });
          const timeout = window.setTimeout(() => {
            video.cancelVideoFrameCallback(id);
            resolve(false);
          }, 5_000);
        });
        if (!presented) break;
        frames++;
        if (worker) {
          const bitmap = await createImageBitmap(blank);
          const reply = receive();
          worker.postMessage({ type: "decode-camera", jobId: frames, epoch: 1, bitmap } satisfies DecoderRequest, [bitmap]);
          const response = await reply;
          if (response.type !== "result" || response.jobId !== frames || response.outcome.kind !== "no-result") {
            throw new Error("Blank frame did not produce a decoder miss");
          }
          decoded++;
        }
        await new Promise<void>((resolve) => window.setTimeout(resolve, 1000 / 6 - (performance.now() - start)));
      } while (!document.body.dataset.preview);
      return { preview: document.body.dataset.preview, frames, decoded };
    } finally {
      worker?.terminate();
      for (const track of stream.getTracks()) track.stop();
      video.pause();
      video.srcObject = null;
    }
  }, workerName);
  const body = page.locator("body");
  await expect(body).toHaveAttribute("data-camera", "stopped");
  expect(result.frames).toBeGreaterThan(0);
  expect(result.decoded).toBe(workerName ? result.frames : 0);
  if (result.preview === "stalled") {
    expect(result.frames).toBe(1);
    expect(Number(await body.getAttribute("data-camera-draws"))).toBeGreaterThan(30);
    notePreview(arm, "firstStalls");
  } else {
    expect(result.preview).toBe("ready");
    notePreview(arm, "firstReady");
  }
}

const workers = comparisonWorkers();
if (workers) {
  test.describe.configure({ retries: 0 });
  let name: string;
  test.beforeAll(async ({ browser, browserName, baseURL }, info) => {
    expect(browserName).toBe("webkit");
    expect(info.config.workers).toBe(workers);
    // The reporter checks each actual repeat index and retry. A worker's
    // project config can still contain the defaults despite CLI overrides.
    name = await observeWorkerName(browser, baseURL);
  });

  for (const slot of arms.keys()) {
    test(`matched camera preview, slot ${slot + 1}`, async ({ page }, info) => {
      const arm = arms[(slot + info.repeatEachIndex) % arms.length]!;
      await supplyFrames(page, fixture, true);
      if (arm !== "scanner") return runPlayer(page, arm === "worker" ? name : null);
      await watchSelectionTransfers(page);
      await gotoControlled(page);
      await startPairStream(page, false, arm);
      await expect(page.locator("body")).toHaveAttribute("data-camera", "stopped", { timeout: 20_000 });
      await expect(page.getByRole("heading", { name: "No supported code found." })).toBeFocused();
      expect(Number(await page.locator("body").getAttribute("data-selections"))).toBeGreaterThanOrEqual(2);
    });
  }
}
