import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

import { COPY } from "../../src/copy";
import { MAX_IMAGE_TIMEOUT_MS } from "../../src/decoder/limits";
import type { DecoderResponse } from "../../src/decoder/workerProtocol";
import { gotoControlled } from "./support";

function fixture(name: string): string {
  return fileURLToPath(new URL("../corpus/" + name, import.meta.url));
}

// The asymmetric JPEG contains no EXIF. Add just one IFD0 Orientation SHORT
// to the same compressed pixels for each browser comparison.
async function orientedJpeg(orientation: number): Promise<Buffer> {
  const jpeg = await readFile(new URL("./fixtures/angled-photo.jpg", import.meta.url));
  const exif = Buffer.from(
    "ffe1002245786966000049492a0008000000010012010300010000000000000000000000",
    "hex",
  );
  exif.writeUInt16LE(orientation, 28);
  return Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
}

test("the browser rasterizes JPEG orientation zero identically to upright", async ({ page }) => {
  const samples = await Promise.all([0, 1, 6].map(async (tag) =>
    (await orientedJpeg(tag)).toString("base64"),
  ));
  const result = await page.evaluate(async (inputs) => {
    const [zero, upright, rotated] = await Promise.all(inputs.map(async (sample) => {
      const bytes = Uint8Array.from(atob(sample), (ch) => ch.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }), {
        imageOrientation: "from-image",
      });
      try {
        const { width, height } = bitmap;
        const canvas = new OffscreenCanvas(width, height);
        const context = canvas.getContext("2d", { alpha: false })!;
        context.drawImage(bitmap, 0, 0);
        const pixels = context.getImageData(0, 0, width, height).data;
        return { size: [width, height], pixels };
      } finally {
        bitmap.close();
      }
    }));
    return {
      sizes: [zero!.size, upright!.size, rotated!.size],
      samePixels: zero!.pixels.every((value, index) => value === upright!.pixels[index]),
    };
  }, samples);
  expect(result).toEqual({
    sizes: [[540, 424], [540, 424], [424, 540]],
    samePixels: true,
  });
});

test("reads the same WebP code with every reserved VP8X bit set", async ({ page }) => {
  const bytes = await readFile(new URL("./fixtures/parking.webp", import.meta.url));
  expect(bytes.toString("ascii", 12, 16)).toBe("VP8X");
  expect(bytes.readUInt32LE(20)).toBe(0);
  bytes.writeUInt32LE(0xffffffc1, 20);
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles({
    name: "parking.webp", mimeType: "image/webp", buffer: bytes,
  });
  await expect(page.locator(".site-name")).toHaveText("pay.north-lot.pages.dev");
  await page.getByRole("button", { name: COPY.continueToLink }).click();
  await expect(page.getByRole("dialog").getByRole("region", { name: COPY.confirmFullUrlLabel }))
    .toHaveText("https://pay.north-lot.pages.dev/LOT-17?ticket=CANARY-17#receipt");
});

test("a supported extension cannot override the actual photo format", async ({ page }) => {
  await gotoControlled(page);
  for (const [source, name, mimeType, site] of [
    ["parking.png", "renamed.jpg", "image/jpeg", "pay.north-lot.pages.dev"],
    ["angled-photo.jpg", "renamed.webp", "image/webp", "zone-74.example.org"],
    ["parking.webp", "renamed.png", "image/png", "pay.north-lot.pages.dev"],
  ] as const) {
    const buffer = await readFile(new URL("./fixtures/" + source, import.meta.url));
    await page.locator('input[type="file"]').setInputFiles({ name, mimeType, buffer });
    await expect(page.locator(".site-name")).toHaveText(site);
    await page.getByRole("button", { name: COPY.scanAnother }).click();
  }
});

test("refuses ambiguous files and still reads the original code", async ({ page }) => {
  const png = await readFile(new URL("./fixtures/parking.png", import.meta.url));
  const webp = await readFile(new URL("./fixtures/parking.webp", import.meta.url));
  webp.writeUInt32LE(0xffffffc1, 20);
  const trailing = Buffer.from([0, 1]);
  await gotoControlled(page);
  const picker = page.locator('input[type="file"]');
  for (const { heading, ...file } of [
    { name: "tail.png", mimeType: "image/png", buffer: Buffer.concat([png, trailing]), heading: COPY.imageUnreadableHeading },
    { name: "tail.webp", mimeType: "image/webp", buffer: Buffer.concat([webp, trailing]), heading: COPY.imageUnreadableHeading },
    { name: "rotation.jpg", mimeType: "image/jpeg", buffer: await orientedJpeg(9), heading: COPY.imageUnreadableHeading },
    { name: "unsupported.gif", mimeType: "image/gif", buffer: png, heading: COPY.unsupportedImageHeading },
    { name: "renamed.jpg", mimeType: "image/jpeg", buffer: Buffer.concat([png, trailing]), heading: COPY.imageUnreadableHeading },
    { name: "renamed.png", mimeType: "image/png", buffer: await orientedJpeg(9), heading: COPY.imageUnreadableHeading },
  ]) {
    await picker.setInputFiles(file);
    const error = page.getByRole("alert");
    await expect(error.getByRole("heading", { name: heading })).toBeFocused();
    await expect(page.locator(".destination-origin, button.selection-option, dialog")).toHaveCount(0);
    await error.getByRole("button", { name: COPY.tryAnotherCode }).click();
  }
  await picker.setInputFiles({ name: "parking.png", mimeType: "image/png", buffer: png });
  await expect(page.locator(".site-name")).toHaveText("pay.north-lot.pages.dev");
});

test("a confirmed two-pass image can finish after the initial five seconds", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    window.Worker = class extends Worker {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        // Delay the two real messages, leaving the reader, the scan ID and
        // the result intact. The page clock does not advance the worker.
        const hold = (event: MessageEvent<DecoderResponse>) => {
          if (event.data.type !== "checking-image" && event.data.type !== "result") return;
          event.stopImmediatePropagation();
          const type = event.data.type;
          document.body.dataset.held = type;
          window.addEventListener("deliver-" + type, () => {
            this.dispatchEvent(new MessageEvent("message", { data: event.data }));
          }, { once: true });
          if (type === "result") this.removeEventListener("message", hold);
        };
        this.addEventListener("message", hold);
      }
    };
  });
  await gotoControlled(page);
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 60_000));
  const file = fileURLToPath(new URL("./fixtures/same-host-alpha.png", import.meta.url));
  await page.locator('input[type="file"]').setInputFiles(file);
  await expect(page.locator("body")).toHaveAttribute("data-held", "result");
  await page.clock.fastForward(3_000);
  await page.evaluate(() => { window.dispatchEvent(new Event("deliver-checking-image")); });
  await page.clock.fastForward(3_000);
  await expect(page.locator(".view-reading")).toBeVisible();
  await expect(page.locator(".site-name, button.selection-option, dialog")).toHaveCount(0);
  await page.evaluate(() => { window.dispatchEvent(new Event("deliver-result")); });
  await page.clock.resume();
  await expect(page.locator("button.selection-option")).toHaveCount(2);
});

for (const mode of ["stalled", "conflicting"] as const) {
  test(`a ${mode} second read offers recovery without exposing the first code`, async ({ page }) => {
    await page.clock.install();
    await page.addInitScript((failure) => {
      let intercepted = false;
      window.Worker = class extends Worker {
        constructor(...args: ConstructorParameters<typeof Worker>) {
          super(...args);
          // Suppress only the final reply for the first two-pass image.
          let hold = false;
          this.addEventListener("message", (event: MessageEvent<DecoderResponse>) => {
            if (hold) {
              event.stopImmediatePropagation();
              if (failure === "conflicting" && event.data.type === "result") {
                // Use the real job and epoch. Conflicting detections produce
                // this failure in the worker lifecycle tests.
                hold = false;
                const { jobId, epoch } = event.data;
                const data: DecoderResponse = { type: "failure", jobId, epoch, code: "image-unreadable" };
                this.dispatchEvent(new MessageEvent("message", { data }));
              }
            } else if (!intercepted && event.data.type === "checking-image") {
              intercepted = hold = true;
              document.body.dataset.checkKeys = Object.keys(event.data).sort().join(",");
            }
          });
        }
      };
    }, mode);
    await gotoControlled(page);
    const picker = page.locator('input[type="file"]');
    const file = fileURLToPath(new URL("./fixtures/same-host-alpha.png", import.meta.url));
    await picker.setInputFiles(file);
    await expect(page.locator("body")).toHaveAttribute("data-check-keys", "epoch,jobId,type");
    if (mode === "stalled") await page.clock.fastForward(MAX_IMAGE_TIMEOUT_MS);
    const error = page.getByRole("alert");
    await expect(error.getByRole("heading", { name: COPY.imageUnconfirmedHeading })).toBeFocused();
    await expect(error).toContainText(COPY.imageUnconfirmedBody);
    await expect(page.locator(".destination-origin, button.selection-option, dialog")).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText("tickets.example.org");
    await error.getByRole("button", { name: COPY.tryAnotherCode }).click();
    await picker.setInputFiles(file);
    await expect(page.locator("button.selection-option")).toHaveCount(2);
  });
}

test("keeps mixed byte and Kanji addresses inspect-only through the worker", async ({ page }) => {
  await gotoControlled(page);
  const picker = page.locator('input[type="file"]');
  await picker.setInputFiles(fixture("mixed-link.png"));
  await page.getByText("Show text", { exact: true }).click();
  await expect(page.locator("details[open] bdi.field-value")).toHaveText("https://train.pages.dev/東京");
  await expect(page.getByRole("button", { name: COPY.continueToLink })).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.openLink })).toHaveCount(0);
  await expect(page.locator(".destination-origin")).toHaveCount(0);

  await page.getByRole("button", { name: COPY.scanAnother }).click();
  await picker.setInputFiles(fixture("mixed-unresolved.png"));
  await expect(page.getByRole("heading", { name: COPY.rawBytesHeading })).toBeVisible();
  await expect(page.getByRole("button", { name: COPY.continueToLink })).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.openLink })).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("train.pages.dev");
});

test("explicit Shift JIS permits only an unambiguous web address to reach confirmation", async ({ page }) => {
  await gotoControlled(page);
  const picker = page.locator('input[type="file"]');
  await picker.setInputFiles(fixture("eci-wave.png"));
  await expect(page.getByRole("heading", { name: COPY.rawBytesHeading })).toBeVisible();
  await expect(page.getByRole("button", { name: COPY.continueToLink })).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.openLink })).toHaveCount(0);
  await page.getByRole("button", { name: COPY.scanAnother }).click();
  await picker.setInputFiles(fixture("eci-station.png"));
  await page.getByRole("button", { name: COPY.continueToLink }).click();
  await expect(page.getByRole("dialog").getByRole("region", { name: COPY.confirmFullUrlLabel }))
    .toHaveText("https://train.pages.dev/%E6%9D%B1%E4%BA%AC");
  await page.getByRole("button", { name: COPY.cancel }).click();
});

test("positions both codes after rotating a 12 MP JPEG into portrait", async ({ page }) => {
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles(fixture("phone-12mp-rotated.jpg"));
  const choices = page.locator("button.selection-option");
  await expect(choices).toHaveCount(2, { timeout: 15_000 });
  await expect(choices.first()).toHaveAccessibleName(/^Code 1 Web link left east\.example\.org$/i);
  await expect(choices.last()).toHaveAccessibleName(/^Code 2 Web link right west\.example\.org$/i);
  await choices.first().click();
  await expect(page.locator(".destination-origin")).toHaveText("https://east.example.org");
});

test("refuses a 24 MP JPEG then reads a 16 MP JPEG with orientation zero", async ({ page }) => {
  await gotoControlled(page);
  const picker = page.locator('input[type="file"]');
  await picker.setInputFiles(fixture("phone-24mp-over.jpg"));
  const error = page.getByRole("alert");
  await expect(error.getByRole("heading", { name: COPY.imageTooLargeHeading })).toBeFocused();
  await expect(error).toContainText(COPY.imageTooLargeBody);
  await expect(page.locator(".destination-origin")).toHaveCount(0);
  await error.getByRole("button", { name: COPY.tryAnotherCode }).click();

  await picker.setInputFiles(fixture("phone-16mp-upright.jpg"));
  await expect(page.locator(".destination-origin")).toHaveText("https://meter.example.org", {
    timeout: 15_000,
  });
});
