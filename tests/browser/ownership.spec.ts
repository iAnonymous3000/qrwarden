import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { COPY } from "../../src/copy";
import { gotoControlled } from "./support";

const multi = new URL("../corpus/multi-selection.png", import.meta.url).pathname;

test("a paste during a view change cannot replace the new view", async ({ page }) => {
  await gotoControlled(page);
  const accepted = await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>("nav button")!.click();
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(["a"], "ignored.txt", { type: "text/plain" }));
    const paste = new Event("paste", { cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: clipboardData });
    window.dispatchEvent(paste);
    return paste.defaultPrevented;
  });
  expect(accepted).toBe(false);
  await expect(page.getByRole("heading", { name: COPY.privacyTitle })).toBeFocused();
});

test("a drop owns its scan before the next paste handler can run", async ({ page }) => {
  await gotoControlled(page);
  const accepted = await page.evaluate((bytes) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array(bytes)], "choices.png", { type: "image/png" }));
    const drop = new Event("drop", { cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: dataTransfer });
    window.dispatchEvent(drop);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(["a"], "ignored.txt", { type: "text/plain" }));
    const paste = new Event("paste", { cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: clipboardData });
    window.dispatchEvent(paste);
    return [drop.defaultPrevented, paste.defaultPrevented];
  }, [...await readFile(multi)]);
  expect(accepted).toEqual([true, false]);
  await expect(page.getByRole("heading", { name: COPY.chooseQrHeading })).toBeVisible();
});

test("leaving a review remasks secrets without losing the review", async ({ page }) => {
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles(multi);
  await page.getByRole("button", { name: /code 2.*wi-fi/i }).click();
  const password = page.locator("#field-value-password");
  await page.getByRole("button", { name: "Reveal password" }).click();
  await expect(password).not.toHaveText("••••••••");
  await page.getByRole("button", { name: COPY.navPrivacy }).click();
  await page.getByRole("button", { name: COPY.backToReview }).first().click();
  await expect(password).toHaveText("••••••••");
  await expect(page.getByRole("button", { name: COPY.copyField("password") })).toHaveCount(0);
});
