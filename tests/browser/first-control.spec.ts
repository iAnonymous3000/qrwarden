import { createServer, get } from "node:http";
import { expect, test } from "@playwright/test";

const multi = new URL("../corpus/multi-selection.png", import.meta.url).pathname;

test("first offline installation preserves the active selection through claim", async ({
  page, baseURL,
}) => {
  // A page route cannot reliably pause a worker fetch across engines. Give
  // this fresh origin a real install barrier without delaying the document.
  if (baseURL === undefined) throw new Error("Missing local test server");
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => { release = resolve; });
  let held = false;
  const proxy = createServer((request, response) => {
    const path = request.url ?? "/";
    const forward = (): void => {
      get(baseURL, { path }, (result) => {
        response.writeHead(result.statusCode ?? 502, result.headers);
        result.pipe(response);
      }).on("error", () => response.destroy());
    };
    if (path === "/icons/monochrome-512.png") {
      held = true;
      void barrier.then(forward);
    } else forward();
  });
  await new Promise<void>((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = proxy.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    await page.goto("http://127.0.0.1:" + address.port);
    const picker = page.locator('input[type="file"]');
    await expect(picker).toBeEnabled();
    await picker.setInputFiles(multi);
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
    proxy.close();
    proxy.closeAllConnections();
  }
});
