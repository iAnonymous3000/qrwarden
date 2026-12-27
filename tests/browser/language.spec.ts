import { expect, test } from "@playwright/test";
import { gotoControlled } from "./support";

test.use({ locale: "fr-FR" });

test("the English interface and report are independent of browser language", async ({ page }) => {
  await page.setViewportSize({ width: 280, height: 653 });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => { document.body.dataset.copy = text; } },
    });
  });
  await gotoControlled(page);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByRole("heading", { name: "Inspect a QR code" })).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles(
    new URL("../corpus/url-review.png", import.meta.url).pathname,
  );
  await expect(page.getByRole("heading", { name: "Review before opening." })).toBeVisible();
  await page.getByText("Unencrypted HTTP", { exact: true }).click();
  await expect(page.getByText("The address uses HTTP rather than HTTPS.", { exact: true })).toBeVisible();
  await expect(page.getByText("8080 (explicit)", { exact: true })).toBeVisible();
  const copy = page.getByRole("button", { name: "Copy redacted summary" });
  await copy.click();
  const summary = await page.locator("body").getAttribute("data-copy");
  expect(summary).toContain("First site: 127[.]0[.]0[.]1");
  expect(summary).toContain("Port: 8080 (explicit)");
  expect(summary).toContain("Unencrypted HTTP");
  expect(summary).not.toContain("token");
  await page.locator(".review-button").click();
  const dialog = page.getByRole("dialog", { name: "Open this link?" });
  await expect(dialog).toContainText("127.0.0.1:8080");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Privacy" }).click();
  await expect(page.getByRole("heading", { name: "What stays on your device" })).toBeVisible();
  await page.getByRole("button", { name: "About" }).click();
  await expect(page.getByRole("heading", { name: "How QRWarden works" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(280);
});

test("the header and a non-Latin code both fit at 401px", async ({ page }) => {
  await page.setViewportSize({ width: 401, height: 744 });
  await gotoControlled(page);
  await expect(page.locator(".source-image")).toBeInViewport();
  await page.locator('input[type="file"]').setInputFiles(
    new URL("../corpus/tokyo-byte.png", import.meta.url).pathname,
  );
  await expect(page.locator("main")).not.toContainText("東京");
  await page.getByRole("button", { name: /^Reveal possible Japanese text/iu }).click();
  await expect(page.getByText("東京", { exact: true })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(401);
});
