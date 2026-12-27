import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

import { COPY } from "../../src/copy";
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
  await expect(page.locator(".destination-origin")).toHaveCount(0);
  await error.getByRole("button", { name: COPY.tryAnotherCode }).click();

  await picker.setInputFiles(fixture("phone-16mp-upright.jpg"));
  await expect(page.locator(".destination-origin")).toHaveText("https://meter.example.org", {
    timeout: 15_000,
  });
});
