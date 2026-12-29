import { expect, test } from "@playwright/test";
import { COPY } from "../../src/copy";
import { gotoControlled } from "./support";

const multi = new URL("../corpus/multi-selection.png", import.meta.url).pathname;
const link = new URL("../corpus/url-review.png", import.meta.url).pathname;

test("rechecks a finished result without restoring its revealed password", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles(multi);
  await page.getByRole("button", { name: /Code 2.*Wi-Fi/ }).click();
  const reveal = page.getByRole("button", { name: "Reveal password" });
  await reveal.click();
  const password = page.locator("#field-value-password");
  await expect(password).toContainText("correct horse");

  await page.evaluate(() => {
    // Fail only the bundled test request, after the real reader starts.
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (...args) {
      const message: unknown = args[0];
      if (message && typeof message === "object" && "type" in message && message.type === "smoke") {
        throw new DOMException("Reader stopped", "InvalidStateError");
      }
      Reflect.apply(send, this, args);
    };
    window.addEventListener("restore-reader", () => { Worker.prototype.postMessage = send; }, { once: true });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await expect(page.locator("body")).not.toContainText("correct horse");
  await expect(password).toHaveText("••••••••");
  const retry = page.getByRole("button", { name: COPY.retryVerification });
  await expect(retry).toHaveAccessibleDescription(COPY.reviewPausedBody, { timeout: 20_000 });
  await expect(reveal).toBeDisabled();
  await expect(page.getByRole("button", { name: COPY.copyReportButton })).toBeDisabled();
  await expect(page.getByRole("button", { name: COPY.copyField("password") })).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.reloadApp })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  await expect(retry).toBeEnabled({ timeout: 20_000 });
  await expect(reveal).toBeDisabled();
  await expect(page.locator("body")).not.toContainText("correct horse");
  await page.evaluate(() => window.dispatchEvent(new Event("restore-reader")));
  await retry.press("Enter");
  await expect(reveal).toBeEnabled({ timeout: 20_000 });
  await expect(page.locator("#result-title")).toBeFocused();
  await expect(password).toHaveText("••••••••");
  await expect(page.getByRole("button", { name: COPY.copyField("password") })).toHaveCount(0);
  await reveal.click();
  await expect(password).toContainText("correct horse");
});

test("unanswered release checks cancel opening and let the user retry or clear the result", async ({ page }) => {
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles(link);
  const review = page.getByRole("button", { name: COPY.continueToLink });
  await review.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.evaluate(() => {
    const send = ServiceWorker.prototype.postMessage;
    ServiceWorker.prototype.postMessage = function (...args) {
      const message: unknown = args[0];
      if (message && typeof message === "object" && "type" in message && message.type === "QUERY_WORKER_STATE") {
        throw new DOMException("Worker unavailable", "InvalidStateError");
      }
      Reflect.apply(send, this, args);
    };
    window.addEventListener("restore-queries", () => { ServiceWorker.prototype.postMessage = send; }, { once: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(review).toBeDisabled();
  const retry = page.getByRole("button", { name: COPY.retryVerification });
  await expect(retry).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("restore-queries")));
  await retry.click();
  await expect(review).toBeEnabled({ timeout: 20_000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // A second pause must remain escapable even if verification stays down.
  await page.evaluate(() => {
    navigator.serviceWorker.getRegistration = () => Promise.reject(new Error("Lookup failed"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.getByRole("button", { name: COPY.clearResult }).press("Enter");
  await expect(page.locator("#hero-title")).toBeFocused();
  await expect(review).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.reloadApp })).toBeEnabled();
  await expect(page.locator('input[type="file"]')).toBeDisabled();
});

test("an incompatible reader retires the result instead of offering an in-place retry", async ({ page }) => {
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles(link);
  await expect(page.getByRole("button", { name: COPY.continueToLink })).toBeEnabled();
  await page.evaluate(() => {
    const OriginalWorker = window.Worker;
    window.Worker = class extends OriginalWorker {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", {
          data: { type: "ready", identity: "different-reader" },
        })));
      }
    };
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByRole("button", { name: COPY.reloadApp })).toBeEnabled();
  await expect(page.locator("#result-title")).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.retryVerification })).toHaveCount(0);
});
