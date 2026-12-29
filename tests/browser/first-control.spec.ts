import { expect, test, type Page } from "@playwright/test";
import { COPY } from "../../src/copy";
import { serveInstallation } from "./serveInstallation";

const corpus = (name: string): string => new URL(`../corpus/${name}.png`, import.meta.url).pathname;

test("the source and runtime notices are readable with the server shut down", async ({
  page, context, baseURL,
}) => {
  const server = await serveInstallation(baseURL);
  try {
    await page.goto(server.origin);
    await expect(page.getByText(COPY.readyOfflineHeading, { exact: true })).toBeVisible({ timeout: 25_000 });
    const development = await page.locator("#build-notice").count() === 1;
    await server.stop();
    await page.getByRole("button", { name: "About", exact: true }).click();
    if (development) await expect(page.getByText(COPY.developmentInstall, { exact: true })).toBeVisible();
    await expect(page.getByText(COPY.releaseVerification, { exact: true })).toBeVisible();
    const link = page.getByRole("link", { name: COPY.aboutNotices });
    const [notices] = await Promise.all([context.waitForEvent("page"), link.click()]);
    await expect(notices).toHaveURL(server.origin + "/notices.txt");
    const contents = notices.locator("body");
    await expect(contents).toContainText("GNU AFFERO GENERAL PUBLIC LICENSE");
    await expect(contents).toContainText("Supplemental notices for the reader");
    await expect(contents).toContainText("UNICODE LICENSE V3");
    await expect(contents).toContainText("package: preact@");
    await expect(contents).toContainText("package: workbox-precaching@");
    if (process.env.QRWARDEN_COMMIT && process.env.QRWARDEN_COMMIT !== "0".repeat(40)) {
      await expect(contents).toContainText("/archive/" + process.env.QRWARDEN_COMMIT + ".tar.gz");
    }
    expect(await notices.evaluate(() => window.opener === null)).toBe(true);
  } finally {
    await server.stop();
  }
});

test("a fresh install can decode an image after its origin goes away", async ({ page, baseURL }) => {
  const server = await serveInstallation(baseURL);
  try {
    await page.goto(server.origin);
    await expect(page.locator(".offline-ready")).toBeVisible({ timeout: 25_000 });
    await server.stop();
    await page.locator('input[type="file"]').setInputFiles(corpus("before-at"));
    await expect(page.locator(".destination-origin")).toContainText("books.example.org", { timeout: 20_000 });
  } finally {
    await server.stop();
  }
});

test("startup can show legacy share recovery when history writes fail", async ({ page }) => {
  await page.addInitScript(() => {
    history.replaceState = () => { throw new DOMException("Blocked", "SecurityError"); };
  });
  await page.goto("/?share-rejected=busy");
  await expect(page.getByRole("heading", { name: COPY.shareBusyHeading })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("#startup")).toHaveCount(0);
  await expect(page.locator('input[type="file"]')).toBeEnabled();
});

async function holdFirstInstall(baseURL: string | undefined) {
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
  return { server, release, held: () => held };
}

async function holdVersionQueries(page: Page): Promise<void> {
  // Hold only the page's version query after the real worker claims this tab.
  await page.evaluate(() => {
    const send = ServiceWorker.prototype.postMessage;
    const pending: (() => void)[] = [];
    ServiceWorker.prototype.postMessage = function (...args) {
      const query: unknown = args[0];
      if (navigator.serviceWorker.controller && query && typeof query === "object" &&
          "type" in query && query.type === "QUERY_WORKER_STATE") {
        pending.push(() => { Reflect.apply(send, this, args); });
        document.documentElement.dataset.heldQueries = String(pending.length);
      } else Reflect.apply(send, this, args);
    };
    window.addEventListener("release-queries", () => {
      ServiceWorker.prototype.postMessage = send;
      pending.forEach((deliver) => deliver());
    }, { once: true });
  });
}

test("both inputs explain the first version handover and require a fresh action", async ({ page, baseURL }) => {
  const { server, release, held } = await holdFirstInstall(baseURL);
  let pickers = 0;
  try {
    await page.goto(server.origin);
    // Firefox installs interception on the current document. Count only
    // after leaving about:blank, still before the first possible handover.
    page.on("filechooser", () => { pickers++; });
    const camera = page.locator(".source-camera");
    const image = page.locator(".source-image");
    const picker = image.locator("input");
    await expect(camera).toBeEnabled();
    await expect.poll(held).toBe(true);
    await holdVersionQueries(page);
    release();
    await expect(page.locator('.source-grid[aria-busy="true"]')).toBeVisible({ timeout: 20_000 });
    await expect(camera).toBeDisabled();
    await expect(picker).toBeDisabled();
    await expect(camera).toContainText(COPY.sourcePreparing);
    await expect(picker).toHaveAccessibleDescription(new RegExp(COPY.sourcePreparing));
    await image.click({ force: true });
    await camera.click({ force: true });
    await page.evaluate(() => { window.dispatchEvent(new Event("release-queries")); });
    await expect(page.locator(".offline-ready")).toBeVisible({ timeout: 25_000 });
    await expect(camera).toBeEnabled();
    await expect(picker).toBeEnabled();
    await expect(camera).toContainText(COPY.sourceCameraBody);
    await expect(image).toContainText(COPY.sourceImageBody);
    expect(pickers).toBe(0);
    const [choice] = await Promise.all([page.waitForEvent("filechooser", { timeout: 10_000 }), image.click()]);
    await choice.setFiles(corpus("tenant"));
    await expect(page.locator(".site-name")).toHaveText("fictional-team.pages.dev", { timeout: 15_000 });
    expect(pickers).toBe(1);
  } finally {
    release();
    await server.stop();
  }
});

for (const choice of [COPY.stayHere, COPY.goToPrivacy]) {
  test(`A pending file survives a first-control retry until the user chooses ${choice}`, async ({ page, baseURL }) => {
    const { server, release, held } = await holdFirstInstall(baseURL);
    try {
      await page.goto(server.origin);
      await expect.poll(held).toBe(true);
      const [picker] = await Promise.all([
        page.waitForEvent("filechooser", { timeout: 10_000 }),
        page.locator(".source-image").click(),
      ]);
      await holdVersionQueries(page);
      release();
      await expect(page.locator('.source-grid[aria-busy="true"]')).toBeVisible({ timeout: 20_000 });
      await picker.setFiles(corpus("tenant"));
      await page.getByRole("button", { name: COPY.navPrivacy, exact: true }).click();
      const question = page.getByRole("dialog", { name: COPY.leaveScanHeading });
      await expect(question).toBeVisible();
      // Let a real query time out. A retry must not silently choose to stay
      // and start decoding the returned file when the new query succeeds.
      const heldQueries = () => page.evaluate(() => Number(document.documentElement.dataset.heldQueries));
      // The active and controlling worker can be queried in the same batch.
      await expect.poll(heldQueries).toBeGreaterThan(0);
      const firstBatch = await heldQueries();
      await expect.poll(heldQueries, { timeout: 10_000 }).toBeGreaterThan(firstBatch);
      await expect(question).toBeVisible();
      await page.evaluate(() => { window.dispatchEvent(new Event("release-queries")); });
      await expect(question.getByRole("button", { name: COPY.goToPrivacy })).toBeEnabled({ timeout: 20_000 });
      await expect(page.locator(".site-name")).toHaveCount(0);
      await question.getByRole("button", { name: choice }).click();
      if (choice === COPY.goToPrivacy) {
        await expect(page.locator(".view-privacy")).toBeVisible();
        await page.getByRole("button", { name: COPY.backToScanner }).first().click();
        await expect(page.locator(".source-image")).toBeVisible();
        await expect(page.locator(".site-name")).toHaveCount(0);
      } else {
        await expect(page.locator(".site-name")).toHaveText("fictional-team.pages.dev", { timeout: 15_000 });
      }
    } finally {
      release();
      await server.stop();
    }
  });
}

test("a recovery picker opened before first control delivers the chosen file after verification", async ({
  page, baseURL,
}) => {
  const { server, release, held } = await holdFirstInstall(baseURL);
  try {
    await page.goto(server.origin + "/?share-rejected=busy");
    await expect(page.getByRole("heading", { name: COPY.shareBusyHeading })).toBeVisible();
    await expect.poll(held).toBe(true);
    expect(await page.evaluate(() => navigator.serviceWorker.controller === null)).toBe(true);
    const choose = page.getByRole("button", { name: COPY.chooseImage });
    const [picker] = await Promise.all([
      page.waitForEvent("filechooser", { timeout: 10_000 }),
      choose.click(),
    ]);
    release();
    await expect(page.locator(".offline-ready")).toBeAttached({ timeout: 25_000 });
    await expect(choose).toBeEnabled();
    expect(await picker.element().evaluate((input) => input.isConnected)).toBe(true);
    await picker.setFiles(corpus("tenant"));
    await expect(page.locator(".site-name")).toHaveText("fictional-team.pages.dev", { timeout: 15_000 });
  } finally {
    release();
    await server.stop();
  }
});

async function checkSelectionThroughClaim(
  page: Page,
  baseURL: string | undefined,
  timing: "normal" | "after timeout",
): Promise<void> {
  const { server, release, held } = await holdFirstInstall(baseURL);
  try {
    if (timing === "after timeout") await page.clock.install();
    await page.goto(server.origin);
    const picker = page.locator('input[type="file"]');
    await expect(picker).toBeEnabled();
    await picker.setInputFiles(corpus("multi-selection"));
    const options = page.locator("button.selection-option");
    await expect(options.first()).toBeVisible();
    await expect.poll(held).toBe(true);
    expect(await page.evaluate(() => navigator.serviceWorker.controller === null)).toBe(true);
    if (timing === "after timeout") {
      // Advance only the page's activation wait. The real worker is still
      // installing and cannot claim this origin until the server releases it.
      await page.clock.fastForward(30_000);
      await expect(page.locator(".offline-incomplete")).toBeAttached();
      await expect(options).toHaveCount(2);
      await expect(options.first()).toBeEnabled();
    }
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
}

test("first offline installation preserves the active selection through claim", async ({ page, baseURL }) => {
  await checkSelectionThroughClaim(page, baseURL, "normal");
});

test("a first claim after the activation timeout preserves the active selection", async ({ page, baseURL }) => {
  await checkSelectionThroughClaim(page, baseURL, "after timeout");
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
