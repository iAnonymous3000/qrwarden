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
