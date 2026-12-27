import { createServer, get } from "node:http";
import { expect, test } from "@playwright/test";
import { COPY } from "../../src/copy";

const corpus = (name: string): string => new URL(`../corpus/${name}.png`, import.meta.url).pathname;

// A page route cannot reliably intercept the worker's own network traffic
// across engines. Give each install a disposable origin with an actual socket.
async function serveInstallation(
  baseURL: string | undefined,
  allow: (path: string) => Promise<boolean> = async () => true,
) {
  if (baseURL === undefined) throw new Error("Missing local test server");
  const proxy = createServer((request, response) => {
    const path = request.url ?? "/";
    void allow(path).then((permitted) => {
      if (!permitted) {
        response.writeHead(503).end("Fixture interrupted");
        return;
      }
      get(baseURL, { path }, (result) => {
        response.writeHead(result.statusCode ?? 502, result.headers);
        result.pipe(response);
      }).on("error", () => response.destroy());
    });
  });
  await new Promise<void>((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", resolve);
  });
  const address = proxy.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  return {
    origin: "http://127.0.0.1:" + address.port,
    async stop() {
      if (!proxy.listening) return;
      await new Promise<void>((resolve) => {
        proxy.close(() => resolve());
        proxy.closeAllConnections();
      });
    },
  };
}

test("startup can show legacy share recovery when history writes fail", async ({ page }) => {
  await page.addInitScript(() => {
    history.replaceState = () => { throw new DOMException("Blocked", "SecurityError"); };
  });
  await page.goto("/?share-rejected=busy");
  await expect(page.getByRole("heading", { name: COPY.shareBusyHeading })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#startup")).toHaveCount(0);
  await expect(page.locator('input[type="file"]')).toBeEnabled();
});

test("first offline installation preserves the active selection through claim", async ({
  page, baseURL,
}) => {
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => { release = resolve; });
  let held = false;
  const server = await serveInstallation(baseURL, async (path) => {
    if (path === "/icons/monochrome-512.png") {
      held = true;
      await barrier;
    }
    return true;
  });
  try {
    await page.goto(server.origin);
    const picker = page.locator('input[type="file"]');
    await expect(picker).toBeEnabled();
    await picker.setInputFiles(corpus("multi-selection"));
    const options = page.locator("button.selection-option");
    await expect(options.first()).toBeVisible();
    await expect.poll(() => held).toBe(true);
    expect(await page.evaluate(() => navigator.serviceWorker.controller === null)).toBe(true);
    release();
    // The ready strip is intentionally hidden during selection.
    await expect(page.locator(".offline-ready")).toBeAttached({ timeout: 20_000 });
    await expect(options.first()).toBeEnabled();
    await options.first().click();
    await expect(page.locator("#result-title")).toBeVisible();
  } finally {
    release();
    await server.stop();
  }
});

test("recovers a failed first reader install and scans in a fresh offline tab", async ({
  page, baseURL, context,
}) => {
  let interrupted = true;
  const server = await serveInstallation(baseURL, async (path) =>
    !(interrupted && path.includes(".wasm")),
  );
  try {
    await page.goto(server.origin);
    await expect(page.locator(".offline-incomplete")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator(".offline-ready")).toHaveCount(0);
    interrupted = false;
    await Promise.all([
      page.waitForEvent("framenavigated"),
      page.getByRole("button", { name: "Reload app" }).click({ noWaitAfter: true }),
    ]);
    await expect(page.locator(".offline-ready")).toBeVisible({ timeout: 20_000 });
    await page.close();
    expect(context.pages()).toHaveLength(0);
    await server.stop();
    await expect(fetch(server.origin)).rejects.toThrow();

    // This is a new, uncached document URL. Even a working shell is
    // insufficient unless the worker and decoder can read an actual image.
    const cold = await context.newPage();
    await cold.goto(server.origin + "/?test=cold", { waitUntil: "domcontentloaded" });
    await expect(cold.locator(".offline-ready")).toBeVisible({ timeout: 20_000 });
    await cold.locator('input[type="file"]').setInputFiles(corpus("before-at"));
    await expect(cold.locator(".site-name")).toHaveText("books.example.org");
    await expect(cold.getByRole("heading", { name: "Opening is disabled." })).toBeVisible();
  } finally {
    await server.stop();
  }
});

test("a missing first module leaves an English way back without a working app", async ({
  page, baseURL,
}) => {
  let missing = true;
  const server = await serveInstallation(baseURL, async (path) =>
    !(missing && path.startsWith("/assets/app-") && path.endsWith(".js")),
  );
  try {
    await page.goto(server.origin);
    await expect(page.getByRole("button")).toHaveCount(0);
    const retry = page.getByRole("link", { name: "Reload app" });
    await expect(retry).toBeVisible();
    await expect(retry).toHaveAttribute("href", "/");
    missing = false;
    await retry.click();
    await expect(page.locator(".offline-ready")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("#startup")).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  } finally {
    await server.stop();
  }
});

test("a missing offline reader at launch offers a token-free retry", async ({
  page, baseURL,
}) => {
  let available = true;
  const requests: string[] = [];
  const server = await serveInstallation(baseURL, async (path) => {
    requests.push(path);
    return available || !path.includes(".wasm");
  });
  try {
    await page.goto(server.origin);
    await expect(page.locator(".offline-ready")).toBeVisible({ timeout: 20_000 });
    const removed = await page.evaluate(async () => {
      const name = (await caches.keys()).find((key) => key.startsWith("qrwarden-precache-"));
      if (!name) return false;
      const cache = await caches.open(name);
      const reader = (await cache.keys()).find((key) => new URL(key.url).pathname.endsWith(".wasm"));
      return !!reader && cache.delete(reader);
    });
    expect(removed).toBe(true);
    available = false;
    const response = await page.goto(server.origin + "/?sample=QRWARDEN-CANARY");
    expect(response?.status()).toBe(503);
    const retry = page.getByRole("link", { name: "Reload app" });
    await expect(retry).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.locator("script, input")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("CANARY");
    available = true;
    await retry.click();
    await expect(page.locator(".offline-ready")).toBeVisible({ timeout: 20_000 });
    expect(new URL(page.url()).search).toBe("");
    expect(requests.some((path) => path.includes("CANARY"))).toBe(false);
    await page.locator('input[type=file]').setInputFiles(corpus("before-at"));
    await expect(page.locator(".site-name")).toHaveText("books.example.org");
  } finally {
    await server.stop();
  }
});
