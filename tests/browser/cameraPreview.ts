import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { previewAnnotation, type PreviewArm, type PreviewMetric } from "./cameraPreviewReporter";
import { installCanvasStream } from "./support";

export function notePreview(arm: PreviewArm, metric: PreviewMetric): void {
  test.info().annotations.push(previewAnnotation(arm, metric));
}

// In Linux WebKit even a plain <video> sometimes stalls after the first
// canvas presentation. Keep the code out of the scene until the native
// player has shown motion. Other engines exercise immediate acquisition.
function needsPreview(page: Page): boolean {
  return process.platform === "linux" && page.context().browser()?.browserType().name() === "webkit";
}

export async function supplyFrames(page: Page, file: URL, preview = needsPreview(page)): Promise<void> {
  await installCanvasStream(page);
  await page.addInitScript(({ png, preview }) => {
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
          const showCodes = () => {
            context.imageSmoothingEnabled = false;
            context.drawImage(bitmap, Math.floor((960 - width) / 2), Math.floor((720 - height) / 2), width, height);
            bitmap.close();
          };
          if (!preview) {
            const stream = window.qrwardenTestStream(canvas, 12);
            showCodes();
            return stream;
          }

          const video = document.querySelector("video")!;
          const log = document.body.dataset;
          return new Promise<MediaStream>((resolve) => {
            let stalled = false;
            let shown = false;
            const onStall = () => { stalled = true; };
            video.addEventListener("stalled", onStall, { once: true });
            const stream = window.qrwardenTestStream(canvas, 12, {
              draw(draws) {
                // Hand over a running camera after ~0.8 seconds of motion.
                // Only native player observations can authorize the image.
                if (draws === 10) resolve(stream);
                if (shown || video.srcObject !== stream || video.paused) return;
                const { totalVideoFrames: total, droppedVideoFrames: dropped } = video.getVideoPlaybackQuality();
                if (total - dropped >= 3) {
                  showCodes();
                  shown = true;
                  log.preview = "ready";
                } else if (stalled && video.currentTime >= 3 && total > 0 &&
                    dropped === 0 && !stream.getVideoTracks()[0]!.muted) {
                  log.preview = "stalled";
                }
              },
              stop() {
                video.removeEventListener("stalled", onStall);
                if (!shown) bitmap.close();
              },
            });
          });
        },
      },
    });
  }, { png: [...await readFile(file)], preview });
}

export async function startPairStream(
  page: Page,
  resume = false,
  arm: "browser" | "scanner" = "browser",
): Promise<void> {
  const body = page.locator("body");
  const checkPreview = arm === "scanner" || needsPreview(page);
  if (checkPreview) notePreview(arm, "starts");
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await body.evaluate(({ dataset }) => {
      delete dataset.preview;
      return { misses: Number(dataset.misses ?? 0), selections: dataset.selections };
    });
    if (resume || attempt) await page.getByRole("button", { name: "Resume scanning" }).press("Enter");
    else await page.locator(".source-camera").click();
    if (!checkPreview) return;
    if (attempt > 0) notePreview(arm, "recoveryResumes");
    else if (resume) notePreview(arm, "intentionalResumes");

    await expect(body).toHaveAttribute("data-preview", /^(ready|stalled)$/u, { timeout: 15_000 });
    if (await body.getAttribute("data-preview") === "ready") {
      notePreview(arm, attempt === 0 ? "firstReady" : "recovered");
      return;
    }

    // Only the independently witnessed blank-preview stall is recoverable.
    // Never retry a code read, reader failure, or missing presentation check.
    await expect(page.getByRole("heading", { name: "Camera stopped." })).toBeFocused({ timeout: 8_000 });
    await expect(body).toHaveAttribute("data-camera", "stopped");
    await expect(body).toHaveAttribute("data-preview", "stalled");
    await expect(body).toHaveAttribute("data-misses", String(before.misses + 1));
    expect(await body.getAttribute("data-selections")).toBe(before.selections ?? null);
    expect(Number(await body.getAttribute("data-camera-draws"))).toBeGreaterThan(30);
    await expect(page.locator(".view-selection, .view-result, main video")).toHaveCount(0);
    notePreview(arm, attempt === 0 ? "firstStalls" : "repeatStalls");
    if (attempt === 2) break;
    process.stdout.write("WebKit stalled before the code appeared. Using Resume scanning.\n");
  }
  notePreview(arm, "exhausted");
  throw new Error("WebKit could not present the moving blank preview");
}
