import { expect, test, type Page } from "@playwright/test";
import { startPairStream, supplyFrames } from "./cameraPreview";
import { gotoControlled, installCanvasStream, watchSelectionTransfers } from "./support";

const pair = new URL("../corpus/multi-selection.png", import.meta.url);
const unsupportedPair = new URL("./fixtures/unsupported-pair.png", import.meta.url);

for (const [file, expected] of [
  ["steep-angle.png", "https://meter-23.example.org/p/2"],
  ["perspective.png", "https://lot-3.example.org/X"],
  ["angled-photo.jpg", "https://zone-74.example.org/aisle/6A?demo=005"],
  ["faint.png", "https://lot-3.example.org/X"],
] as const) {
  test(`a difficult image (${file}) preserves the site and exact address offline`, async ({ page, context }) => {
    await page.addInitScript(() => {
      window.open = () => { document.body.dataset.opened = "yes"; return null; };
      HTMLAnchorElement.prototype.click = () => { document.body.dataset.opened = "yes"; };
      Object.defineProperty(navigator, "clipboard", { value: {
        writeText: async (value: string) => { document.body.dataset.copied = value; },
      } });
    });
    await gotoControlled(page);
    await context.setOffline(true);
    await page.locator('input[type=file]').setInputFiles(
      new URL(`./fixtures/${file}`, import.meta.url).pathname,
    );
    await expect(page.locator(".view-result, .view-error")).toBeVisible();
    await expect(page.locator(".site-name")).toHaveText(new URL(expected).hostname);
    await expect(page.locator(".site-facts")).toContainText("example.org");
    const body = page.locator("body");
    expect(await body.getAttribute("data-copied")).toBeNull();
    const original = page.getByText("Show original address", { exact: true });
    if (await original.isVisible()) await original.click();
    await expect(page.locator("#field-value-original")).toHaveText(expected);
    await page.getByRole("button", { name: /^Copy original/ }).first().click();
    await expect(body).toHaveAttribute("data-copied", expected);
    await expect(body).not.toHaveAttribute("data-opened", "yes");
    await page.getByRole("button", { name: "Scan again" }).click();
    await expect(page.locator(".view-home")).toBeVisible();
  });
}

// Simulate the device only. Video capture, two-frame matching, the reader,
// analysis, bitmap transfer and UI run through the production implementation.
test("the same pair in a file and a resampled camera stream has the same choices", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await watchSelectionTransfers(page);
  await supplyFrames(page, pair);
  await gotoControlled(page);
  const choices = page.locator("button.selection-option");
  const left = page.getByRole("button", { name: /code 1.*web link.*left.*example\.com/i });
  const right = page.getByRole("button", { name: /code 2.*wi-fi.*right/i });
  await page.locator('input[type="file"]').setInputFiles(pair.pathname);
  await expect(left).toBeVisible();
  await expect(right).toBeVisible();
  const names = await choices.allTextContents();
  await left.click();
  await expect(page.locator(".site-name")).toHaveText("example.com");
  await page.getByRole("button", { name: "Scan again" }).click();

  await startPairStream(page);
  await expect(choices).toHaveCount(2, { timeout: 20_000 });
  await expect(page.locator("body")).toHaveAttribute("data-camera", "stopped");
  expect(await choices.allTextContents()).toEqual(names);
  // One file transfer and at least two camera frames for the matcher.
  const body = page.locator("body");
  expect(Number(await body.getAttribute("data-selections"))).toBeGreaterThanOrEqual(3);
  await expect(body).not.toHaveAttribute("data-unexpected-transfer", "yes");
  await expect(page.locator("main canvas, main img, main image, main video")).toHaveCount(0);
  await expect(page.locator(".selection-diagram polygon")).toHaveCount(2);
  await expect(right).toBeInViewport({ ratio: 1 });
  await right.click();
  await expect(page.locator("#result-title")).toHaveText("Wi-Fi details");
  await expect(page.locator("#result-title")).toHaveAccessibleDescription(/code 2.*right.*other codes can be missed/iu);
  await expect(page.locator("#field-value-password")).toContainText("••");
  await expect(page.locator(".result-actions button")).toHaveCount(1);
});

test("a single camera match next to a damaged code keeps its location through confirmation", async ({ page }) => {
  await supplyFrames(page, new URL("./fixtures/damaged-neighbor.png", import.meta.url));
  await gotoControlled(page);
  await startPairStream(page);
  await expect(page.locator("#result-title")).toHaveAccessibleDescription(
    /camera view · left.*other codes can be missed/iu, { timeout: 20_000 },
  );
  await expect(page.locator("#scan-result-note")).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute("data-camera", "stopped");
  await expect(page.locator("main canvas, main img, main image, main video")).toHaveCount(0);
  await page.getByRole("button", { name: "Review link…" }).click();
  await expect(page.getByRole("dialog")).toContainText("Camera view · left");
});

async function startWithHeldPresentation(page: Page): Promise<void> {
  await watchSelectionTransfers(page);
  await supplyFrames(page, pair);
  await page.addInitScript(() => {
    // Keep the real stream and reader. Hold only the presentation counter
    // until the test releases it or the scanner reports a stalled camera.
    let first = 0;
    let repeats = 0;
    const heldCount = (count: number): number => {
      // Let the blank preview advance. Freeze the count last delivered
      // to the scanner only after its first actual multi-code read.
      if (!first || !document.body.dataset.selections) first = count;
      if (count > first && ++repeats >= 4) document.body.dataset.repeated = "yes";
      return document.body.dataset.releaseFrame === "yes" ? count : first;
    };
    const video = HTMLVideoElement.prototype;
    const request = video.requestVideoFrameCallback;
    if (typeof request === "function" && typeof video.cancelVideoFrameCallback === "function") {
      video.requestVideoFrameCallback = function (callback) {
        return request.call(this, (time, metadata) => callback(time, {
          ...metadata, presentedFrames: heldCount(metadata.presentedFrames),
        }));
      };
    } else {
      const quality = video.getVideoPlaybackQuality;
      video.getVideoPlaybackQuality = function () {
        const original = quality.call(this);
        return {
          creationTime: original.creationTime,
          corruptedVideoFrames: original.corruptedVideoFrames,
          totalVideoFrames: heldCount(original.totalVideoFrames - original.droppedVideoFrames),
          droppedVideoFrames: 0,
        };
      };
    }
  });
  await gotoControlled(page);
  await startPairStream(page);
  const body = page.locator("body");
  await expect(body).toHaveAttribute("data-repeated", "yes", { timeout: 20_000 });
  await expect(body).toHaveAttribute("data-selections", "1");
  await expect(page.locator(".view-camera video")).toBeVisible();
}

test("repeated presentation counts cannot confirm a camera result", async ({ page }) => {
  await startWithHeldPresentation(page);
  const body = page.locator("body");
  await body.evaluate((element) => { element.dataset.releaseFrame = "yes"; });
  await expect(page.locator("button.selection-option")).toHaveCount(2, { timeout: 20_000 });
  await expect(body).toHaveAttribute("data-camera", "stopped");
});

test("a stalled presentation discards the first read and resumes on a fresh stream", async ({ page }) => {
  await startWithHeldPresentation(page);
  const body = page.locator("body");
  // Repeated layout notifications must neither confirm this frozen frame
  // nor extend the original five-second wait for a new presentation.
  const resize = await page.evaluate(() => window.setInterval(() => {
    window.dispatchEvent(new Event("resize"));
  }, 300));
  try {
    await expect(page.getByRole("heading", { name: "Camera stopped." })).toBeFocused({ timeout: 10_000 });
  } finally {
    await page.evaluate((timer) => window.clearInterval(timer), resize);
  }
  await expect(body).toHaveAttribute("data-camera", "stopped");
  await expect(body).toHaveAttribute("data-selections", "1");
  await expect(page.locator(".view-selection, .view-result, main video")).toHaveCount(0);
  await body.evaluate((element) => { element.dataset.releaseFrame = "yes"; });
  await startPairStream(page, true);
  await expect(page.locator("button.selection-option")).toHaveCount(2, { timeout: 20_000 });
  await expect(body).toHaveAttribute("data-camera", "stopped");
  expect(Number(await body.getAttribute("data-selections"))).toBeGreaterThanOrEqual(3);
});

test("unreadable pairs go to recovery and mixed picks preserve the second number", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await watchSelectionTransfers(page);
  await gotoControlled(page);
  const input = page.locator('input[type="file"]');
  await input.setInputFiles(unsupportedPair.pathname);
  await expect(page.getByRole("heading", { name: "No supported code found." })).toBeFocused();
  await expect(page.locator("body")).toHaveAttribute("data-selections", "1");
  await expect(page.locator("body")).not.toHaveAttribute("data-unexpected-transfer", "yes");
  await expect(page.locator(".view-selection")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Choose an image" })).toBeVisible();

  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await input.setInputFiles(new URL("./fixtures/partial-pair.png", import.meta.url).pathname);
  await expect(page.locator("#selection-title")).toBeFocused();
  await expect(page.locator("#selection-help")).toHaveText("Some codes can’t be read. Choose code 2. No links will open.");
  await expect(page.locator(".marker-target")).toHaveCount(1);
  await expect(page.locator("body")).toHaveAttribute("data-selections", "2");
  await expect(page.locator("body")).not.toHaveAttribute("data-unexpected-transfer", "yes");
  await page.locator("polygon.unavailable").click({ position: { x: 5, y: 6 } });
  await expect(page.locator("#selection-title")).toBeVisible();
  const disabled = page.locator(".selection-list [aria-disabled=true]");
  await expect(disabled).toContainText(/Code 1.*Can’t read this format.*left/i);
  const badge = (await disabled.locator(".number-badge").boundingBox())!;
  expect(badge.x + badge.width).toBeLessThan((await disabled.locator(".kind-chip").boundingBox())!.x);
  await expect(page.locator(".selection-list button")).toHaveCount(1);
  await expect(page.locator("body")).not.toContainText("DEMO23");
  await page.getByRole("button", { name: /Code 2 .*garage\.example\.org/i }).press("Enter");
  await expect(page.locator("#result-kind")).toContainText("Code 2 of 2");
  await expect(page.locator(".site-name")).toHaveText("garage.example.org");
  await expect(page.getByRole("button", { name: "Review link…" })).toBeVisible();
});

test("a camera frame with no supported choices releases the camera and offers a retry", async ({ page }) => {
  await watchSelectionTransfers(page);
  await supplyFrames(page, unsupportedPair);
  await gotoControlled(page);
  await startPairStream(page);
  await expect(page.locator("body")).toHaveAttribute("data-camera", "stopped", { timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "No supported code found." })).toBeFocused();
  expect(Number(await page.locator("body").getAttribute("data-selections"))).toBeGreaterThanOrEqual(2);
  await page.getByRole("button", { name: "Try another code" }).click();
  await expect(page.locator(".source-camera")).toBeEnabled();
});

test("guides sit on the live picture and optional camera controls stay usable", async ({ page }) => {
  await installCanvasStream(page);
  await page.addInitScript(() => {
    let calls = 0;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        enumerateDevices: async () => calls === 1 ? [] : ["Back camera", "Front camera"]
          .map((label, index) => ({ label, deviceId: String(index), kind: "videoinput" })),
        getUserMedia: async () => {
          const canvas = document.createElement("canvas");
          const portrait = ++calls < 3;
          canvas.width = portrait ? 540 : 960;
          canvas.height = portrait ? 960 : 540;
          const stream = window.qrwardenTestStream(canvas, 10);
          const track = stream.getVideoTracks()[0]!;
          if (calls > 1) {
            let torch = false;
            let skip = true;
            let zoom = 1;
            const requested: number[] = [];
            Object.defineProperties(track, {
              getSettings: { value: () => ({ deviceId: "0", zoom, torch }) },
              getCapabilities: { value: () => ({ torch: true, zoom: { min: 1, max: 3, step: 0.5 } }) },
              applyConstraints: { value: async (constraints: MediaTrackConstraints) => {
                const next = (constraints.advanced?.[0] as { zoom?: number } | undefined)?.zoom;
                if (next !== undefined) {
                  requested.push(next);
                  document.body.dataset.zooms = requested.join(",");
                  if (requested.length === 1) {
                    await new Promise<void>((resolve) => {
                      window.addEventListener("apply-zoom", () => resolve(), { once: true });
                    });
                  }
                  zoom = next;
                  return;
                }
                if (!skip) torch = !torch;
                skip = false;
              } },
            });
          }
          return stream;
        },
      },
    });
  });
  await gotoControlled(page);
  const cancel = page.getByRole("button", { name: "Cancel" });
  for (const [width, height, controls] of [[320, 568, false], [320, 568, true], [740, 360, true]] as const) {
    await page.setViewportSize({ width, height });
    await page.locator(".source-camera").click();
    await page.waitForFunction(() => {
      const video = document.querySelector("video");
      return video && video.currentTime > 0.1 && !document.querySelector(".camera-prompt");
    });

    // Exclude letterboxing. A guide can be inside <video> but outside its picture.
    const geometry = await page.locator("video").evaluate((video: HTMLVideoElement) => {
      const box = video.getBoundingClientRect();
      const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight);
      const w = scale * video.videoWidth;
      const h = scale * video.videoHeight;
      const left = box.x + (box.width - w) / 2;
      const top = box.y + (box.height - h) / 2;
      const inside = [...document.querySelectorAll(".corner")].filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.left >= left && rect.right <= left + w &&
          rect.top >= top && rect.bottom <= top + h;
      });
      return { width: w, visibleCorners: inside.length, overflow: document.documentElement.scrollWidth - innerWidth };
    });
    expect(geometry.visibleCorners).toBe(4);
    expect(geometry.overflow).toBe(0);
    if (!controls) expect(geometry.width).toBeGreaterThan(200);
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await expect(page.locator(".camera-search-status")).toBeInViewport({ ratio: 1 });
    if (controls) {
      const flashlight = page.getByRole("button", { name: "Flashlight" });
      for (const target of [page.getByRole("combobox"), page.getByRole("slider"), flashlight]) {
        await expect(target).toBeInViewport({ ratio: 1 });
        expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await flashlight.click();
      await expect(page.getByRole("status").filter({ hasText: "Flashlight unavailable" })).toBeVisible();
      await expect(flashlight).toHaveAttribute("aria-pressed", "false");
      await flashlight.click();
      await expect(flashlight).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator(".camera-notice")).toHaveCount(0);
      if (width === 320) {
        const slider = page.getByRole("slider", { name: "Zoom" });
        await slider.focus();
        for (let i = 0; i < 3; i++) await slider.press("ArrowRight");
        await expect(slider).toHaveValue("2.5");
        await expect(slider).toBeFocused();
        await expect(page.locator(".camera-controls")).toHaveAttribute("aria-busy", "true");
        await expect(page.locator("body")).toHaveAttribute("data-zooms", "1.5");
        await page.evaluate(() => window.dispatchEvent(new Event("apply-zoom")));
        await expect(page.locator("body")).toHaveAttribute("data-zooms", "1.5,2.5");
        await expect(page.locator(".camera-controls")).toHaveAttribute("aria-busy", "false");
        await expect(slider).toBeFocused();
        await expect(slider).toHaveValue("2.5");
        await expect(page.locator(".camera-control-label output")).toHaveText("2.5×");
      }
    }
    await cancel.click();
  }
});
