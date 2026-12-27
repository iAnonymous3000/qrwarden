import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { COPY } from "../../src/copy";
import { gotoControlled } from "./support";

// A fresh context, with no theme changes or upgrades. Keep only counts and
// digests, so an unexpected stored value cannot become part of the log.
async function observedStorage(page: Page) {
  const cookies = (await page.context().cookies()).length;
  const state = await page.evaluate(async () => {
    const digest = async (bytes: ArrayBuffer) =>
      Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
        .map((value) => value.toString(16).padStart(2, "0")).join("");
    const metadata = async (value: unknown) => digest(new TextEncoder().encode(JSON.stringify(value)).buffer);
    const records: string[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      records.push(await metadata(name));
      for (const request of await cache.keys()) {
        const response = await cache.match(request);
        if (!response) throw new Error("Cache entry changed while reading");
        records.push(await metadata([name, request.url, [...request.headers], response.status,
          [...response.headers], await digest(await response.arrayBuffer())]));
      }
    }
    return {
      records: records.sort(),
      local: localStorage.length,
      session: sessionStorage.length,
      databases: (await indexedDB.databases()).length,
      historyState: await metadata(history.state),
    };
  });
  expect(state.records.length).toBeGreaterThan(1);
  expect([cookies, state.local, state.session, state.databases]).toEqual([0, 0, 0, 0]);
  return state;
}

test("inspection leaves the origin's persistent storage and cache bytes unchanged", async ({ page, context }) => {
  await gotoControlled(page);
  await expect(page.locator(".offline-ready")).toBeVisible({ timeout: 25_000 });
  const baseline = await observedStorage(page);
  const input = page.locator('input[type="file"]');
  await input.setInputFiles(fileURLToPath(new URL("../corpus/canary-url.png", import.meta.url)));
  await page.getByRole("button", { name: COPY.continueToLink }).click();
  await expect(page.getByRole("dialog")).toContainText("should-stay-local");
  expect(await observedStorage(page)).toEqual(baseline);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: COPY.scanAnother }).click();
  await input.setInputFiles(fileURLToPath(new URL("./fixtures/mail-private.png", import.meta.url)));
  await page.getByRole("button", { name: "Reveal email subject", exact: true }).click();
  await expect(page.locator("#field-value-subject")).toContainText("PRIVATE-SUBJECT");
  expect(await observedStorage(page)).toEqual(baseline);
  await page.close();
  const fresh = await context.newPage();
  await gotoControlled(fresh);
  await expect(fresh.locator(".offline-ready")).toBeVisible({ timeout: 25_000 });
  await expect(fresh.locator(".view-result, dialog")).toHaveCount(0);
  expect(await observedStorage(fresh)).toEqual(baseline);
});
