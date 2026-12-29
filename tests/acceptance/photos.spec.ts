import { readFile, writeFile } from "node:fs/promises";
import { expect, test, type Page, type Worker as BrowserWorker } from "@playwright/test";
import { COPY } from "../../src/copy";
import { DEFAULT_DECODE_TIMEOUT_MS, MAX_IMAGE_TIMEOUT_MS, STARTUP_TIMEOUT_MS } from "../../src/decoder/workerClient";
import type { DecoderResponse, DecodeImageRequest } from "../../src/decoder/workerProtocol";
import { serveInstallation } from "../browser/serveInstallation";
import { sampleMemory, samplePeriodMs } from "./photoMemory";

declare global {
  interface Window {
    photoFactory: () => Worker;
    photoIdentity: string;
    photoWorker: Worker;
  }
}

interface Clock {
  starts: number[];
  rasters: { ready: number; width: number; height: number }[];
  sent: number;
}

type ObservedScope = typeof globalThis & { photoClock: Clock };

async function preparePage(page: Page) {
  // Reuse the same TrustedScriptURL and named worker options as the real
  // startup check. The browser still loads and validates the release worker.
  await page.addInitScript(() => {
    const Native = window.Worker;
    window.Worker = class extends Native {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        if (args[1]?.type === "module" && String(args[0]).endsWith("/decoder-worker.js")) {
          window.photoIdentity = args[1].name ?? "";
          window.photoFactory = () => new Native(...args);
        }
      }
    };
  });
  const response = await page.goto("/");
  const release = response?.headers()["x-qrwarden-release"];
  expect(release).toMatch(/^v\d+\.\d+\.\d+\+[0-9a-f]{40}$/u);
  if (process.env.QRWARDEN_COMMIT) expect(release?.split("+")[1]).toBe(process.env.QRWARDEN_COMMIT);
  await expect(page.getByText(COPY.readyOfflineHeading, { exact: true })).toBeVisible({ timeout: 95_000 });
  await expect.poll(() => page.workers().length).toBe(0);
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
  return release;
}

async function startDecoder(page: Page) {
  const [worker] = await Promise.all([
    page.waitForEvent("worker", { timeout: STARTUP_TIMEOUT_MS }),
    page.evaluate((timeout) => new Promise<void>((resolve, reject) => {
      const decoder = window.photoFactory();
      window.photoWorker = decoder;
      const timer = setTimeout(() => reject(new Error("Decoder startup timeout")), timeout);
      decoder.onmessage = ({ data }: MessageEvent<DecoderResponse>) => {
        clearTimeout(timer);
        if (data.type === "ready" && data.identity === window.photoIdentity && data.identity) resolve();
        else reject(new Error("Decoder startup mismatch"));
      };
      decoder.onerror = () => reject(new Error("Decoder startup failed"));
    }), STARTUP_TIMEOUT_MS),
  ]);
  return worker;
}

// Install after ready and before the first job. No built files, worker
// replies, files or pixel buffers are modified. Only numeric marks survive.
async function observePasses(worker: BrowserWorker) {
  await worker.evaluate(() => {
    const clock: Clock = { starts: [], rasters: [], sent: 0 };
    (globalThis as ObservedScope).photoClock = clock;
    globalThis.createImageBitmap = new Proxy(globalThis.createImageBitmap, {
      apply(target, receiver, args) {
        clock.starts.push(performance.now());
        return Reflect.apply(target, receiver, args);
      },
    });
    const context = new OffscreenCanvas(1, 1).getContext("2d")!;
    const prototype = Object.getPrototypeOf(context) as typeof context;
    prototype.getImageData = new Proxy(prototype.getImageData, {
      apply(target, receiver, args) {
        const image = Reflect.apply(target, receiver, args) as ImageData;
        clock.rasters.push({ ready: performance.now(), width: image.width, height: image.height });
        return image;
      },
    });
    globalThis.postMessage = new Proxy(globalThis.postMessage, {
      apply(target, receiver, args) {
        clock.sent = performance.now();
        return Reflect.apply(target, receiver, args);
      },
    });
  });
}

interface Reading {
  elapsedMs: number;
  checkingAtMs: number | null;
  deadlineMs: number;
  supported: number;
  tooLarge: number;
  expired: number;
}

async function readPhoto(page: Page, encoded: string): Promise<Reading> {
  return page.evaluate(({ encoded, initial, maximum }) => {
    const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    const file = new File([bytes], "sample.jpg", { type: "image/jpeg" });
    const decoder = window.photoWorker;
    const job = { type: "decode-image", jobId: 1, epoch: 1, file } satisfies DecodeImageRequest;
    return new Promise<Reading>((resolve) => {
      const start = performance.now();
      let checkingAtMs: number | null = null;
      let deadlineMs = initial;
      const expire = () => {
        decoder.terminate();
        resolve({
          elapsedMs: performance.now() - start, checkingAtMs, deadlineMs,
          supported: 0, tooLarge: 0, expired: 1,
        });
      };
      let timer = setTimeout(expire, deadlineMs);
      decoder.onmessage = ({ data }: MessageEvent<DecoderResponse>) => {
        const elapsedMs = performance.now() - start;
        clearTimeout(timer);
        if (elapsedMs >= deadlineMs) return expire();
        if (data.type === "checking-image" && checkingAtMs === null &&
            data.jobId === job.jobId && data.epoch === job.epoch) {
          checkingAtMs = elapsedMs;
          deadlineMs = Math.min(maximum, elapsedMs + initial);
          timer = setTimeout(expire, Math.ceil(deadlineMs - elapsedMs));
          return;
        }
        let supported = -1;
        let tooLarge = 0;
        let expired = 0;
        if ((data.type === "result" || data.type === "failure") &&
            data.jobId === job.jobId && data.epoch === job.epoch) {
          if (data.type === "failure") {
            tooLarge = Number(data.code === "image-too-large");
            expired = Number(data.code === "took-too-long");
            if (tooLarge) supported = 0;
          } else if (data.outcome.kind === "detections" || data.outcome.kind === "selection") {
            const found = data.outcome.detections;
            if (found.every((item) => item.kind === "supported" && item.decoding.kind === "text")) {
              supported = found.length;
            }
          }
        }
        resolve({ elapsedMs, checkingAtMs, deadlineMs, supported, tooLarge, expired });
      };
      decoder.postMessage(job);
    });
  }, { encoded, initial: DEFAULT_DECODE_TIMEOUT_MS, maximum: MAX_IMAGE_TIMEOUT_MS });
}

async function measure(page: Page, pid: number, name: string) {
  const encoded = await readFile(new URL("../corpus/" + name + ".jpg", import.meta.url), "base64");
  const worker = await startDecoder(page);
  try {
    await observePasses(worker);
    const { result, rss } = await sampleMemory(pid, () => readPhoto(page, encoded));
    const clock = result.expired ? null : await worker.evaluate(() => (globalThis as ObservedScope).photoClock);
    const passes = clock?.rasters.map((raster, i) => {
      const start = clock.starts[i]!;
      const end = clock.starts[i + 1] ?? clock.sent;
      return {
        width: raster.width, height: raster.height,
        rasterMs: raster.ready - start, remainderMs: end - raster.ready, totalMs: end - start,
      };
    }) ?? [];
    return { ...result, started: clock?.starts.length ?? 0, passes, rss };
  } finally {
    await page.evaluate(() => window.photoWorker.terminate());
  }
}

test("measures two full JPEG passes and recovery after pixel rejection", async ({
  playwright, browserName, baseURL,
}, info) => {
  expect(DEFAULT_DECODE_TIMEOUT_MS).toBe(5_000);
  expect(MAX_IMAGE_TIMEOUT_MS).toBe(8_000);
  if (!baseURL || new URL(baseURL).hostname !== "127.0.0.1") throw new Error("Expected local test server");
  const engine = playwright[browserName];
  const server = await engine.launchServer({ headless: true, host: "127.0.0.1" });
  const site = await serveInstallation(baseURL);
  try {
    const browser = await engine.connect(server.wsEndpoint());
    const context = await browser.newContext({ baseURL: site.origin, acceptDownloads: false });
    let external = 0;
    await context.route((url) => /^https?:$/u.test(url.protocol) && url.origin !== site.origin, (route) => {
      external++;
      return route.abort();
    });
    const page = await context.newPage();
    const release = await preparePage(page);
    await site.stop();
    const samples = [];
    for (const [name, megapixels, expected, sizes] of [
      ["phone-12mp-rotated", 12, 2, [[1536, 2048], [3024, 4032]]],
      ["phone-24mp-over", 24, 0, []],
      ["phone-16mp-upright", 16, 1, [[2048, 1536], [4096, 3072]]],
    ] as const) {
      const sample = await measure(page, server.process().pid!, name);
      samples.push({ megapixels, ...sample });
      await writeFile(info.outputPath("measurements.json"), JSON.stringify({
        release, browserName, version: browser.version(), samplePeriodMs,
        initialDeadlineMs: DEFAULT_DECODE_TIMEOUT_MS, maximumDeadlineMs: MAX_IMAGE_TIMEOUT_MS, external, samples,
      }, null, 2));
      expect.soft(sample.expired).toBe(0);
      // Keep the existing desktop baseline even when verification has more time.
      expect.soft(sample.elapsedMs).toBeLessThan(DEFAULT_DECODE_TIMEOUT_MS);
      expect.soft(sample.supported).toBe(expected);
      expect.soft(sample.tooLarge).toBe(Number(expected === 0));
      if (expected === 0) {
        expect.soft(sample.checkingAtMs).toBeNull();
        expect.soft(sample.deadlineMs).toBe(DEFAULT_DECODE_TIMEOUT_MS);
      } else {
        expect.soft(sample.checkingAtMs).not.toBeNull();
        expect.soft(sample.deadlineMs).toBe(Math.min(
          MAX_IMAGE_TIMEOUT_MS, (sample.checkingAtMs ?? 0) + DEFAULT_DECODE_TIMEOUT_MS,
        ));
      }
      expect.soft(sample.started).toBe(sizes.length);
      expect.soft(sample.passes.map(({ width, height }) => [width, height])).toEqual(sizes);
      expect.soft(sample.passes.every((pass) => pass.rasterMs >= 0 && pass.remainderMs >= 0)).toBe(true);
    }
    expect(external).toBe(0);
    await context.close();
    await browser.close();
  } finally {
    await site.stop();
    await server.close();
  }
});
