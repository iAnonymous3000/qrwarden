import { execFile } from "node:child_process";
import { once } from "node:events";
import type { Server } from "node:http";
import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test, type Page } from "@playwright/test";

import { createDistServer } from "../../scripts/serve-dist.mjs";
import { COPY } from "../../src/copy";
import { gotoControlled } from "./support";

/**
 * A self-hosted rebuild runs a bare `npm run build`, so QRWARDEN_COMMIT keeps
 * its development default of forty zeros and two materially different builds
 * carry the same release id — and therefore the same precache name. Deploying
 * the second build while the first build's worker is still active used to fail
 * the new install on the sibling's cache keys, wipe the shared cache, and put
 * every navigation on net::ERR_FAILED until the last tab closed.
 *
 * Build A is whatever the Playwright web server built; build B is produced
 * in an isolated source copy with a harmless document marker. Its entry
 * bundle changes while all user-facing text stays the same. Each worker swaps only its
 * own temporary copy, served on a private loopback port. Other projects
 * can keep testing the original distribution, even during an interruption.
 */

const runCommand = promisify(execFile);

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const buildA = path.join(repositoryRoot, "dist");
let workspace = "";
let distDirectory = "";
let fixture = "";
let server: Server | undefined;
let deploymentOrigin: string;
let buildB = "";
let differentRelease = "";
let scriptA = "";
let scriptB = "";
let siblingOnlyAsset = "";

async function moduleScript(build: string): Promise<string> {
  const document = await readFile(path.join(build, "index.html"), "utf8");
  const source = /<script type="module"[^>]*\ssrc="([^"]+)"/u.exec(document);
  const found = source?.[1];
  if (found === undefined) {
    throw new TypeError("Built index.html has no module script");
  }
  return found;
}

async function deploy(build: string): Promise<void> {
  await rm(distDirectory, { recursive: true, force: true });
  await cp(build, distDirectory, { recursive: true });
}

async function registrationState(page: Page): Promise<{
  readonly installing: boolean;
  readonly waiting: boolean;
  readonly active: boolean;
}> {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (registration === undefined) {
      return { installing: false, waiting: false, active: false };
    }
    return {
      installing: registration.installing !== null,
      waiting: registration.waiting !== null,
      active: registration.active !== null,
    };
  });
}

/**
 * Observe the sibling's actual install outcome. Start an update only if the
 * browser has not already found this deployment.
 */
async function updateSibling(
  page: Page,
): Promise<"installed" | "redundant" | "none"> {
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration("/");
    if (registration === undefined) {
      throw new Error("Expected an existing registration");
    }
    // The app checks for updates when it becomes idle. It may already have
    // started or finished installing the sibling before this helper runs.
    const existing = registration.installing ?? registration.waiting;
    const settled = new Promise<"installed" | "redundant" | "none">(
      (resolve) => {
        const deadline = window.setTimeout(() => resolve("none"), 45_000);
        const observe = (worker: ServiceWorker): void => {
          const report = (): void => {
            if (worker.state === "installed" || worker.state === "activated") {
              window.clearTimeout(deadline);
              resolve("installed");
            } else if (worker.state === "redundant") {
              window.clearTimeout(deadline);
              resolve("redundant");
            }
          };
          worker.addEventListener("statechange", report);
          report();
        };
        if (existing !== null) {
          observe(existing);
          return;
        }
        registration.addEventListener(
          "updatefound",
          () => {
            const worker = registration.installing ?? registration.waiting;
            if (worker !== null) observe(worker);
          },
          { once: true },
        );
      },
    );
    if (existing === null) await registration.update().catch(() => undefined);
    return settled;
  });
}

async function installSibling(page: Page): Promise<void> {
  expect(await updateSibling(page)).toBe("installed");
  await expect
    .poll(() => registrationState(page).then((state) => state.waiting), {
      timeout: 45_000,
    })
    .toBe(true);
}

/**
 * Playwright's Firefox never settles page.reload() on a service-worker
 * controlled document, so reloads are driven from inside the page. A failed
 * navigation still lands on an error document, which the serving assertions
 * then reject.
 */
async function reloadDocument(page: Page): Promise<void> {
  await Promise.all([
    page.waitForEvent("framenavigated"),
    page.evaluate(() => {
      location.reload();
    }),
  ]);
  await page.waitForLoadState("load");
}

async function expectServing(page: Page, script: string): Promise<void> {
  await expect(page.locator('script[type="module"]')).toHaveAttribute(
    "src",
    script,
  );
  await expect(
    page.getByRole("heading", { name: COPY.primaryMessage }),
  ).toBeVisible({ timeout: 20_000 });
}

async function expectOfflineReady(page: Page): Promise<void> {
  await expect(
    page.getByText(COPY.readyOfflineHeading, { exact: true }),
  ).toBeVisible({ timeout: 20_000 });
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  workspace = await mkdtemp(path.join(tmpdir(), "qrwarden-redeploy-"));
  distDirectory = path.join(workspace, "served");
  buildB = path.join(workspace, "b");

  // Never rewrite a developer's working sources, even on interruption.
  fixture = path.join(workspace, "source");
  await mkdir(fixture);
  for (const name of await readdir(repositoryRoot)) {
    if (["src", "public", "decoder-worker", "release", "scripts", "index.html", "package.json", "package-lock.json",
      "data-src", "LICENSE",
      "vite.config.ts", "vitest.config.ts", "playwright.config.ts"].includes(name) ||
      /^tsconfig.*\.json$/u.test(name)) {
      await cp(path.join(repositoryRoot, name), path.join(fixture, name), { recursive: true });
    }
  }
  // The build type-checks Playwright's configuration and its port policy.
  await cp(path.join(repositoryRoot, "tests/browserPort.ts"), path.join(fixture, "tests/browserPort.ts"));
  await symlink(path.join(repositoryRoot, "node_modules"), path.join(fixture, "node_modules"), "junction");
  await appendFile(path.join(fixture, "src/main.tsx"), '\ndocument.documentElement.dataset.fixture = "b";\n');
  await runCommand("npm", ["run", "build"], { cwd: fixture });
  await cp(path.join(fixture, "dist"), buildB, { recursive: true });

  scriptA = await moduleScript(buildA);
  scriptB = await moduleScript(buildB);
  if (scriptA === scriptB) {
    throw new TypeError("Both builds emitted the same bundle; nothing to swap");
  }
  const assetsA = new Set(await readdir(path.join(buildA, "assets")));
  const onlyInB = (await readdir(path.join(buildB, "assets"))).filter(
    (name) => !assetsA.has(name),
  );
  const candidate = onlyInB[0];
  if (candidate === undefined) {
    throw new TypeError("Sibling build shares every asset name with build A");
  }
  siblingOnlyAsset = candidate;

  await deploy(buildA);
  server = await createDistServer(distDirectory);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing redeployment server");
  deploymentOrigin = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  if (server?.listening) {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
  if (workspace !== "") await rm(workspace, { recursive: true, force: true });
});

test.beforeEach(async () => {
  await deploy(buildA);
});

test("serves the deployed build after a same-release redeploy", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoControlled(page, deploymentOrigin);
  await expectServing(page, scriptA);
  await expectOfflineReady(page);

  await deploy(buildB);
  await installSibling(page);

  await reloadDocument(page);
  await expectServing(page, scriptA);
  await expectOfflineReady(page);
});

test("serves a tab opened after a sibling deployment installs", async ({
  context,
  page,
}) => {
  test.setTimeout(120_000);
  await gotoControlled(page, deploymentOrigin);
  await deploy(buildB);
  // Exercise a check that starts before the helper subscribes to updatefound.
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    await registration.update();
  });
  await installSibling(page);

  const opened = await context.newPage();
  const navigation = await opened.goto(deploymentOrigin);
  expect(navigation?.ok()).toBe(true);
  await expectServing(opened, scriptA);
  await expectOfflineReady(opened);
  await expectServing(page, scriptA);
});

test("cold-renders offline after a same-release redeploy", async ({
  browserName,
  context,
  page,
}) => {
  test.setTimeout(120_000);
  test.skip(
    browserName === "webkit",
    "Playwright WebKit cannot reliably emulate an offline navigation; physical Safari remains the release gate.",
  );
  await gotoControlled(page, deploymentOrigin);
  await expectOfflineReady(page);

  await deploy(buildB);
  await installSibling(page);
  await context.setOffline(true);

  await reloadDocument(page);
  await expectServing(page, scriptA);
});

test("a retry can install after the first download lost its reader", async ({ page }) => {
  const assets = path.join(distDirectory, "assets");
  const reader = (await readdir(assets)).find((name) => name.endsWith(".wasm"));
  if (!reader) throw new Error("Compiled reader missing before the interruption");
  await rm(path.join(assets, reader));
  await page.goto(deploymentOrigin);
  await expect(page.locator(".offline-incomplete")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".offline-ready")).toHaveCount(0);
  await deploy(buildA);
  await Promise.all([
    page.waitForEvent("framenavigated"),
    page.getByRole("button", { name: COPY.reloadApp }).click({ noWaitAfter: true }),
  ]);
  await expectOfflineReady(page);
  expect(await page.evaluate(async () => {
    const key = (await caches.keys()).find((name) => name.startsWith("qrwarden-precache-"));
    const entries = key ? await (await caches.open(key)).keys() : [];
    return entries.some((item) => new URL(item.url).pathname === "/");
  })).toBe(true);
  await page.locator('input[type="file"]').setInputFiles(
    new URL("../corpus/before-at.png", import.meta.url).pathname,
  );
  await expect(page.locator(".site-name")).toHaveText("books.example.org");
});

test("keeps the active deployment serving when a sibling install fails", async ({
  context,
  page,
}) => {
  test.setTimeout(120_000);
  await gotoControlled(page, deploymentOrigin);

  // Remove the bundle before serving the new worker. Otherwise the app's
  // idle check can cache a complete build B before the file is removed.
  const incomplete = path.join(workspace, "incomplete");
  await cp(buildB, incomplete, { recursive: true });
  await rm(path.join(incomplete, "assets", siblingOnlyAsset));
  await deploy(incomplete);

  expect(await updateSibling(page)).toBe("redundant");
  await expect
    .poll(
      () =>
        registrationState(page).then(
          (state) => !state.installing && !state.waiting && state.active,
        ),
      { timeout: 45_000 },
    )
    .toBe(true);

  await reloadDocument(page);
  await expectServing(page, scriptA);
  await expectOfflineReady(page);

  const opened = await context.newPage();
  const navigation = await opened.goto(deploymentOrigin);
  expect(navigation?.ok()).toBe(true);
  await expectServing(opened, scriptA);
});

test("activates the sibling deployment and prunes build A once every tab closes", async ({
  context,
  page,
}) => {
  test.setTimeout(120_000);
  await gotoControlled(page, deploymentOrigin);
  await deploy(buildB);
  await installSibling(page);
  await page.close();

  const opened = await context.newPage();
  const navigation = await opened.goto(deploymentOrigin);
  expect(navigation?.ok()).toBe(true);
  await expect
    .poll(
      () =>
        registrationState(opened).then(
          (state) => !state.installing && !state.waiting && state.active,
        ),
      { timeout: 45_000 },
    )
    .toBe(true);
  await reloadDocument(opened);
  await expectServing(opened, scriptB);
  await expectOfflineReady(opened);

  const precached = await opened.evaluate(async () => {
    const names = (await caches.keys()).filter((name) =>
      name.startsWith("qrwarden-precache-"),
    );
    const paths: string[] = [];
    for (const name of names) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        paths.push(new URL(request.url).pathname);
      }
    }
    return { names, paths };
  });
  expect(precached.names).toHaveLength(1);
  expect(precached.paths).toContain(scriptB);
  expect(precached.paths).not.toContain(scriptA);
});

async function buildDifferentRelease(): Promise<string> {
  if (differentRelease !== "") return differentRelease;
  const candidate = "a".repeat(40);
  const next = process.env.QRWARDEN_COMMIT === candidate ? "b".repeat(40) : candidate;
  await runCommand("npm", ["run", "build"], {
    cwd: fixture, env: { ...process.env, QRWARDEN_COMMIT: next },
  });
  differentRelease = path.join(fixture, "dist");
  return differentRelease;
}

test("an uncontrolled tab never sends a photo to another release's decoder", async ({ page }) => {
  const next = await buildDifferentRelease();
  await page.addInitScript(() => {
    Reflect.deleteProperty(Navigator.prototype, "serviceWorker");
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (...args) {
      document.body.dataset.sent = "yes";
      return Reflect.apply(original, this, args);
    };
  });
  const picker = page.locator('input[type="file"]');
  const image = new URL("../corpus/tenant.png", import.meta.url).pathname;
  for (const [current, other] of [[buildA, next], [next, buildA]] as const) {
    await deploy(current);
    await page.goto(deploymentOrigin);
    expect(await page.evaluate(() => "serviceWorker" in navigator)).toBe(false);
    await expect(picker).toBeEnabled();
    await deploy(other);
    await picker.setInputFiles(image);
    await expect(page.getByRole("heading", { name: COPY.readerStoppedHeading })).toBeVisible();
    expect(await page.locator("body").getAttribute("data-sent")).toBeNull();
    await expect(page.locator("#result-title")).toHaveCount(0);
    await page.goto(deploymentOrigin);
    await picker.setInputFiles(image);
    await expect(page.locator(".site-name")).toHaveText("fictional-team.pages.dev");
    await expect(page.locator("body")).toHaveAttribute("data-sent", "yes");
  }
});

test("a silent tab blocks a corrective update until the user closes all copies", async ({ context, page }) => {
  // A suspended document may never answer. Keep its review open to check
  // that the timeout cannot substitute for the missing acknowledgement.
  await page.addInitScript(() => {
    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type === "RELEASE_UPDATE_PREPARE") {
        document.documentElement.dataset.silent = "yes";
        event.stopImmediatePropagation();
      }
    });
  });
  await gotoControlled(page, deploymentOrigin);
  await page.locator('input[type="file"]').setInputFiles(new URL("../corpus/tenant.png", import.meta.url).pathname);
  const result = page.locator(".site-name");
  await expect(result).toHaveText("fictional-team.pages.dev");
  await deploy(await buildDifferentRelease());
  const next = await moduleScript(distDirectory);
  expect(next).not.toBe(scriptA);
  await installSibling(page);
  const tab = await context.newPage();
  await tab.goto(deploymentOrigin);
  await tab.getByRole("button", { name: COPY.installUpdate }).click({ timeout: 20_000 });
  await expect(page.locator("html")).toHaveAttribute("data-silent", "yes", { timeout: 20_000 });
  await expect(tab.locator("#update-feedback")).toHaveText(COPY.updateDeferredBody, { timeout: 20_000 });
  await expect(result).toHaveText("fictional-team.pages.dev");
  await expect(page.locator('script[type="module"]')).toHaveAttribute("src", scriptA);
  expect((await registrationState(page)).waiting).toBe(true);
  await page.close();
  await tab.close();
  const reopened = await context.newPage();
  await reopened.goto(deploymentOrigin);
  await expect.poll(() => registrationState(reopened).then((state) => state.active && !state.waiting),
    { timeout: 45_000 }).toBe(true);
  await reloadDocument(reopened);
  await expectServing(reopened, next);
  await expectOfflineReady(reopened);
  await expect(reopened.locator(".site-name")).toHaveCount(0);
});

test("a second tab can defer a real update without losing the code picker", async ({
  context,
  page,
}) => {
  await gotoControlled(page, deploymentOrigin);
  await expectOfflineReady(page);
  // Exercise the cross-release protocol. Build a genuinely different release
  // locally, keeping the original running in two controlled tabs.
  await deploy(await buildDifferentRelease());
  const scriptNext = await moduleScript(distDirectory);
  expect(scriptNext).not.toBe(scriptA);
  // A system picker has claimed the next scan even though no file has
  // arrived yet. A sibling must not reload it out from under the user.
  const [picker] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator(".source-image").click(),
  ]);
  await installSibling(page);
  // Availability of the next release cannot certify this one. A failed
  // current reader must lock intake while still offering the parked update.
  const recovery = await context.newPage();
  await recovery.addInitScript(() => {
    Object.defineProperty(globalThis, "Worker", {
      configurable: true,
      value: function BlockedWorker(): never {
        throw new DOMException("Worker blocked", "SecurityError");
      },
    });
  });
  await recovery.goto(deploymentOrigin);
  await expect(recovery.getByText(COPY.updateFailedHeading, { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(recovery.locator('input[type="file"]')).toBeDisabled();
  const recover = recovery.getByRole("button", { name: COPY.installUpdate });
  await expect(recover).toBeVisible();
  await expect(recover).toBeEnabled();
  await recovery.close();
  const tab = await context.newPage();
  await tab.goto(deploymentOrigin);
  const install = tab.getByRole("button", { name: COPY.installUpdate });
  await expect(install).toBeEnabled({ timeout: 20_000 });
  await page.evaluate(() => {
    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type === "RELEASE_UPDATE_PREPARE") {
        document.documentElement.dataset.deferred = "yes";
      }
    });
  });
  // WebKit pointer clicks can leave focus on main. Exercise actual
  // keyboard activation before asserting restoration of keyboard focus.
  await install.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-deferred", "yes", { timeout: 20_000 });
  await expect(install).toBeEnabled({ timeout: 20_000 });
  await expect(tab.locator("#update-feedback")).toHaveText(COPY.updateDeferredBody);
  await expect(install).toBeFocused();
  await expect(tab.locator(".offline-update-ready")).toContainText("reloads all QRWarden tabs");
  await expect(tab.locator(".offline-update-ready")).toContainText(COPY.readyOfflineHeading);
  await expect(page.locator('script[type="module"]')).toHaveAttribute("src", scriptA);
  await picker.setFiles(new URL("../corpus/multi-selection.png", import.meta.url).pathname);
  const choice = page.getByRole("button", { name: /code 2.*wi-fi/i });
  await expect(choice).toBeEnabled();

  await page.evaluate(() => delete document.documentElement.dataset.deferred);
  await install.click();
  await expect(page.locator("html")).toHaveAttribute("data-deferred", "yes", { timeout: 20_000 });
  await expect(choice).toBeEnabled();
  await choice.click();
  await expect(page.locator("#field-value-password")).toHaveText("••••••••");

  await page.getByRole("button", { name: COPY.scanAnother }).click();
  await expect(install).toBeEnabled({ timeout: 20_000 });
  await install.click();
  for (const client of [page, tab]) {
    await expect(client.locator('script[type="module"]')).toHaveAttribute(
      "src", scriptNext, { timeout: 45_000 },
    );
    await expectOfflineReady(client);
  }
});
