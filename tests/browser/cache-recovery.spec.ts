import { expect, test } from "@playwright/test";

import { COPY } from "../../src/copy";
import { gotoControlled } from "./support";

const photo = new URL("../corpus/canary-url.png", import.meta.url).pathname;

test("repairs an evicted app on a new launch, including a query-string navigation", async ({
  context, page,
}) => {
  await gotoControlled(page);
  const count = await page.evaluate(async () => {
    const name = (await caches.keys()).find((key) => key.startsWith("qrwarden-precache-"));
    if (!name) throw new Error("Missing app cache");
    const before = (await (await caches.open(name)).keys()).length;
    if (!(await caches.delete(name))) throw new Error("Cannot simulate eviction");
    return before;
  });
  expect(count).toBeGreaterThan(1);
  const next = await context.newPage();
  await next.goto("/?test=offline-recovery", { waitUntil: "commit" });
  await expect(next.locator(".offline-ready")).toBeVisible({ timeout: 20_000 });
  expect(await next.evaluate(async () => {
    const name = (await caches.keys()).find((key) => key.startsWith("qrwarden-precache-"));
    return name ? (await (await caches.open(name)).keys()).length : 0;
  })).toBe(count);
  await next.locator('input[type="file"]').setInputFiles(photo);
  await expect(next.locator("#result-title")).toBeVisible();
});

test("retires a stale ready state and repairs a missing reader on explicit reload", async ({ page }) => {
  await gotoControlled(page);
  await page.evaluate(async () => {
    const name = (await caches.keys()).find((key) => key.startsWith("qrwarden-precache-"));
    if (!name) throw new Error("Missing app cache");
    const cache = await caches.open(name);
    const reader = (await cache.keys()).find((key) => new URL(key.url).pathname.endsWith(".wasm"));
    if (!reader || !(await cache.delete(reader))) throw new Error("Cannot remove test reader");
  });
  await page.locator('input[type="file"]').setInputFiles(photo);
  const alert = page.getByRole("alert");
  await expect(alert).toContainText(COPY.offlineIncompleteBody);
  await expect(page.locator(".offline-ready")).toHaveCount(0);
  await Promise.all([
    page.waitForEvent("framenavigated"),
    alert.getByRole("button", { name: COPY.reloadApp }).click({ noWaitAfter: true }),
  ]);
  await expect(page.locator(".offline-ready")).toBeVisible({ timeout: 20_000 });
  await page.locator('input[type="file"]').setInputFiles(photo);
  await expect(page.locator("#result-title")).toBeVisible();
});
