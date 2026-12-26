import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { gotoControlled } from "./support";

const pair = new URL("../corpus/multi-selection.png", import.meta.url);

// Simulate the device only. Video capture, two-frame matching, the reader,
// analysis, bitmap transfer and UI run through the production implementation.
test("the same pair in a file and a resampled camera stream has the same choices", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript((png: number[]) => {
    // A denied optional haptic must never strand an accepted frame.
    Object.defineProperty(navigator, "vibrate", {
      value: () => { throw new DOMException("Blocked", "NotAllowedError"); },
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        enumerateDevices: async () => [],
        getUserMedia: async () => {
          const canvas = document.createElement("canvas");
          canvas.width = 960;
          canvas.height = 720;
          const context = canvas.getContext("2d", { alpha: false })!;
          const bitmap = await createImageBitmap(new Blob([new Uint8Array(png)], { type: "image/png" }));
          const scale = Math.min(780 / bitmap.width, 560 / bitmap.height, 2);
          const width = Math.round(bitmap.width * scale);
          const height = Math.round(bitmap.height * scale);
          context.fillStyle = "white";
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.imageSmoothingEnabled = false;
          context.drawImage(bitmap, Math.floor((960 - width) / 2), Math.floor((720 - height) / 2), width, height);
          bitmap.close();
          const stream = canvas.captureStream(12);
          const track = stream.getVideoTracks()[0]!;
          let frames = 0;
          const timer = window.setInterval(() => {
            if (track.readyState === "ended") {
              clearInterval(timer);
              document.body.dataset.camera = "stopped";
              return;
            }
            context.fillStyle = frames++ % 2 ? "#fff" : "#fffffe";
            context.fillRect(0, 0, 1, 1);
          }, 83);
          return stream;
        },
      },
    });
  }, [...await readFile(pair)]);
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

  await page.locator(".source-camera").click();
  await expect(choices).toHaveCount(2, { timeout: 20_000 });
  await expect(page.locator("body")).toHaveAttribute("data-camera", "stopped");
  expect(await choices.allTextContents()).toEqual(names);
  await expect(right).toBeInViewport({ ratio: 1 });
  await right.click();
  await expect(page.locator("#result-title")).toHaveText("Wi-Fi details");
  await expect(page.locator("#field-value-password")).toContainText("••");
  await expect(page.locator(".result-actions button")).toHaveCount(1);
});

test("guides sit on the live picture and optional camera controls stay usable", async ({ page }) => {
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
          const context = canvas.getContext("2d", { alpha: false })!;
          const stream = canvas.captureStream(10);
          const track = stream.getVideoTracks()[0]!;
          if (calls > 1) {
            let torch = false;
            let skip = true;
            Object.defineProperties(track, {
              getSettings: { value: () => ({ deviceId: "0", zoom: 1, torch }) },
              getCapabilities: { value: () => ({ torch: true, zoom: { min: 1, max: 3 } }) },
              applyConstraints: { value: async () => {
                if (!skip) torch = !torch;
                skip = false;
              } },
            });
          }
          const timer = window.setInterval(() => {
            if (track.readyState === "ended") return clearInterval(timer);
            context.fillStyle = context.fillStyle === "#ffffff" ? "#fffffe" : "#ffffff";
            context.fillRect(0, 0, 1, 1);
          }, 100);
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
    }
    await cancel.click();
  }
});
