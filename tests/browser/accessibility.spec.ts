import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";

import { COPY } from "../../src/copy";
import { gotoControlled, installCanvasStream } from "./support";

const fixture = new URL("../corpus/url-review.png", import.meta.url).pathname;

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

// Rules that axe can only ever report as "incomplete", yet which flag a
// definite authoring error rather than a genuinely indeterminate result such
// as contrast measured over a modal backdrop. Because axe never escalates
// them to violations, a real defect here is otherwise invisible to CI: a
// name-prohibited container silently dropped its accessible name this way.
const DEFINITE_INCOMPLETE_RULES = new Set(["aria-prohibited-attr"]);

// Give a cold service-worker install, a real decode and a full axe pass
// additional time on loaded machines.
test.beforeEach(() => {
  test.slow();
});

function describe(
  entries: readonly { id: string; impact?: string | null; nodes: readonly { target: unknown[] }[] }[],
): string[] {
  return entries.map(
    (entry) =>
      `${entry.id} (${entry.impact ?? "unknown impact"}): ${entry.nodes
        .map((node) => node.target.join(" "))
        .join(" | ")}`,
  );
}

async function saveReview(
  page: Page, view: string, incomplete: Awaited<ReturnType<AxeBuilder["analyze"]>>["incomplete"],
): Promise<void> {
  // Keep a reviewable location without serializing HTML, text, attributes,
  // selectors or axe diagnostics that might include the decoded contents.
  const targets = incomplete.map(({ nodes }) => nodes.map(({ target }) =>
    target.length === 1 && typeof target[0] === "string" ? target[0] : null));
  const locations = await page.evaluate((groups) => groups.map((group) => group.map((selector) => {
    if (!selector) return null;
    let node: Element | null;
    try {
      node = document.querySelector(selector);
    } catch {
      return null;
    }
    if (!node) return null;
    const path: number[] = [];
    while (node.parentElement) {
      path.unshift(Array.prototype.indexOf.call(node.parentElement.children, node) + 1);
      node = node.parentElement;
    }
    return ":root" + path.map((index) => " > :nth-child(" + index + ")").join("");
  })), targets);
  const info = test.info();
  const review = {
    view, project: info.project.name, attempt: info.retry + 1,
    incomplete: incomplete.map(({ id, impact, nodes }, rule) => ({
      id, impact, blocking: DEFINITE_INCOMPLETE_RULES.has(id),
      nodes: nodes.map((_, index) => ({ ordinal: index + 1, location: locations[rule]?.[index] ?? null })),
    })),
  };
  await writeFile(info.outputPath("axe-" + view + ".json"), JSON.stringify(review, null, 2) + "\n", { flag: "wx" });
}

async function expectNoWcagViolations(page: Page, view: string): Promise<void> {
  // Axe does not test reflow. Check the page and any open modal separately
  // since a modal can clip its controls without making the document wider.
  const overflow = await page.evaluate(() => [
    document.documentElement,
    ...document.querySelectorAll<HTMLElement>("dialog[open], .selection-list, .camera-controls"),
  ].filter((element) => element.scrollWidth > element.clientWidth + 1)
    .map((element) => ({
      target: element.className || element.tagName,
      width: element.clientWidth,
      content: element.scrollWidth,
    })));
  expect(overflow, "Horizontal overflow").toEqual([]);
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  await saveReview(page, view, results.incomplete);
  // The dist ships default-src 'none'; script-src 'self'. An injection that the
  // page rejected would report an empty violation list exactly like a clean
  // state, so a non-empty pass list is what proves axe actually ran.
  expect(results.passes.length).toBeGreaterThan(0);
  // Mapped to strings so a regression names the rule, its impact and the
  // failing selector in the run output instead of an opaque object diff.
  expect(describe(results.violations)).toEqual([]);
  expect(
    describe(results.incomplete.filter((entry) => DEFINITE_INCOMPLETE_RULES.has(entry.id))),
  ).toEqual([]);
}

async function openReview(page: Page): Promise<void> {
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles(fixture);
  await expect(page.getByRole("heading", { name: COPY.reviewHeading })).toBeVisible({
    timeout: 15_000,
  });
}

test("home view carries no WCAG violations", async ({ page }) => {
  await gotoControlled(page);
  await expect(page.getByRole("heading", { name: COPY.primaryMessage })).toBeVisible();

  await expectNoWcagViolations(page, "home");
});

test("decoded URL review carries no WCAG violations", async ({ page }) => {
  await openReview(page);

  await expectNoWcagViolations(page, "link");
});

test("open confirmation dialog carries no WCAG violations", async ({ page }) => {
  await openReview(page);
  await page.getByRole("button", { name: COPY.continueToLink }).click();
  const dialog = page.getByRole("dialog", { name: COPY.confirmHeading });
  await expect(dialog).toBeVisible();
  // showModal() makes the rest of the document inert; scanning before the
  // dialog is actually modal would grade a different tree.
  expect(await dialog.evaluate((element) => element.matches(":modal"))).toBe(true);

  await expectNoWcagViolations(page, "confirmation");
});

test("unsupported image recovery carries no WCAG violations", async ({ page }) => {
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles({
    buffer: Buffer.from("not an image"),
    mimeType: "text/plain",
    name: "not-an-image.txt",
  });
  // Recovery views take keyboard focus as they mount. Scanning on visibility
  // alone can catch the view mid-transition, which grades a tree the user
  // never sees; wait for the focus handoff that marks the view settled.
  const heading = page.getByRole("heading", { name: COPY.unsupportedImageHeading });
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();

  await expectNoWcagViolations(page, "image-error");
});

test("privacy view carries no WCAG violations", async ({ page }) => {
  await gotoControlled(page);
  await page.getByRole("button", { name: COPY.navPrivacy }).click();
  await expect(page.getByRole("heading", { name: COPY.privacyTitle })).toBeVisible();

  await expectNoWcagViolations(page, "privacy");
});

test("checks the numbered picker, sensitive fields and expanded help in dark mode", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await gotoControlled(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const development = await page.locator("#build-notice").count() === 1;
  await page.locator('input[type="file"]').setInputFiles(
    new URL("../corpus/multi-selection.png", import.meta.url).pathname,
  );
  const choice = page.getByRole("button", { name: /Code 2.*Wi-Fi/ });
  await expect(page.getByRole("heading", { name: COPY.chooseCodeHeading })).toBeFocused();
  await expect(choice).toBeVisible();
  const home = page.getByRole("button", { name: COPY.brandHomeLabel, exact: true });
  await expect(home).toBeVisible();
  if (development) {
    await expect(page.getByText(COPY.testBuild, { exact: true })).toBeVisible();
    await expect(home).toHaveAccessibleDescription(COPY.developmentBuild);
  }
  await expectNoWcagViolations(page, "picker-dark");
  await choice.press("Enter");
  await expect(page.locator("#result-title")).toBeFocused();
  await page.getByRole("button", { name: "Reveal password" }).click();
  await expect(page.locator("#field-value-password")).toContainText("correct horse");
  await expectNoWcagViolations(page, "revealed-wifi-dark");
  await page.getByRole("button", { name: COPY.navAbout }).click();
  await page.getByText(COPY.technicalDetails).click();
  await expect(page.locator(".about-grid")).toBeVisible();
  await expectNoWcagViolations(page, "about-expanded-dark");
  await page.getByRole("button", { name: COPY.glossaryLink }).press("Enter");
  await expect(page.getByRole("heading", { name: COPY.glossaryTitle })).toBeFocused();
  await expectNoWcagViolations(page, "glossary-dark");
});

test("dark link review, confirmation and text reflow at 200% text size", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await openReview(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await page.getByText(COPY.signalGlossary.http.title, { exact: true }).click();
  await expect(page.getByText(COPY.signalGlossary.http.explanation, { exact: true })).toBeVisible();
  await expectNoWcagViolations(page, "link-zoom-dark");

  const review = page.getByRole("button", { name: COPY.continueToLink });
  await review.press("Enter");
  const dialog = page.getByRole("dialog", { name: COPY.confirmHeading });
  await expect(dialog.getByRole("region")).toHaveAccessibleDescription(COPY.scrollAddress);
  await expectNoWcagViolations(page, "confirmation-zoom-dark");
  await page.keyboard.press("Escape");
  await expect(review).toBeFocused();
  await page.getByRole("button", { name: COPY.scanAnother }).press("Enter");
  await page.locator('input[type="file"]').setInputFiles(
    new URL("../corpus/tokyo-byte.png", import.meta.url).pathname,
  );
  await page.getByRole("button", { name: /^Reveal possible Japanese text/iu }).press("Enter");
  await expect(page.locator("#field-value-possible-shift-jis")).toHaveText("東京");
  await expectNoWcagViolations(page, "possible-japanese-zoom-dark");
});

for (const controlled of [false, true]) {
  test(`offline setup failure stays accessible with ${controlled ? "a locked" : "a usable"} scanner`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.addInitScript((hasController) => {
      if (hasController) {
        Object.defineProperty(navigator.serviceWorker, "controller", { configurable: true, value: {} });
      }
      Object.defineProperty(Object.getPrototypeOf(navigator.serviceWorker), "getRegistration", {
        configurable: true,
        value: () => Promise.reject(new DOMException("Storage blocked", "SecurityError")),
      });
    }, controlled);
    await page.goto("/");
    const message = controlled ? COPY.updateFailedHeading : COPY.offlineIncompleteHeading;
    await expect(page.getByRole("status").filter({ hasText: message })).toBeVisible();
    await expect(page.getByRole("button", { name: COPY.reloadApp })).toBeEnabled();
    await expect(page.getByRole("button", { name: COPY.sourceCameraTitle })).toBeEnabled({ enabled: !controlled });
    await expect(page.locator('input[type="file"]')).toBeEnabled({ enabled: !controlled });
    await expectNoWcagViolations(page, controlled ? "offline-locked" : "offline-usable");
  });
}

test("camera permission, recovery and live controls support keyboard navigation", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await installCanvasStream(page);
  await page.addInitScript(() => {
    let ask = true;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        enumerateDevices: async () => ["Back", "Front"].map((label) => ({
          label, kind: "videoinput", deviceId: label,
        })),
        getUserMedia: async () => {
          if (ask) {
            ask = false;
            await new Promise<void>((resolve) => window.addEventListener("deny-camera", () => resolve(), { once: true }));
            throw new DOMException("Denied", "NotAllowedError");
          }
          const canvas = document.createElement("canvas");
          const stream = window.qrwardenTestStream(canvas, 8);
          const track = stream.getVideoTracks()[0]!;
          Object.defineProperties(track, {
            getSettings: { value: () => ({ deviceId: "Back", zoom: 1, torch: false }) },
            getCapabilities: { value: () => ({ torch: true, zoom: { min: 1, max: 3, step: 0.5 } }) },
            // A device may accept the request but silently skip the torch.
            applyConstraints: { value: async () => undefined },
          });
          return stream;
        },
      },
    });
  });
  await gotoControlled(page);
  await page.getByRole("button", { name: COPY.sourceCameraTitle }).press("Enter");
  await expect(page.getByRole("heading", { name: COPY.cameraHeading })).toBeFocused();
  const status = page.locator(".camera-search-status[role=status]");
  await expect(status).toHaveText(COPY.startingCamera);
  const prompt = page.getByText(COPY.awaitingCamera, { exact: true });
  await expect(prompt).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(prompt).toHaveCSS("background-color", "rgb(12, 10, 9)");
  await expect(page.getByRole("button", { name: COPY.cancel })).toBeEnabled();
  await expectNoWcagViolations(page, "camera-start");

  await page.evaluate(() => window.dispatchEvent(new Event("deny-camera")));
  await expect(page.getByRole("heading", { name: COPY.cameraAccessHeading })).toBeFocused();
  await expect(page.getByRole("button", { name: COPY.chooseImage })).toBeEnabled();
  await expectNoWcagViolations(page, "camera-access");

  await page.getByRole("button", { name: COPY.retryCamera }).press("Enter");
  await expect(status).toHaveText(COPY.lookingForCode);
  await expect(page.getByRole("combobox", { name: COPY.cameraSelectLabel })).toHaveValue("Back");
  await expect(page.getByRole("slider", { name: COPY.zoomLabel })).toHaveValue("1");
  const torch = page.getByRole("button", { name: COPY.flashlight });
  await torch.press("Space");
  await expect(status).toHaveText(COPY.torchUnavailableBody);
  await expect(torch).toBeFocused();
  await expect(torch).toHaveAttribute("aria-pressed", "false");
  await expectNoWcagViolations(page, "camera-live");
  await page.getByRole("button", { name: COPY.cancel }).press("Enter");
  await expect(page.getByRole("heading", { name: COPY.primaryMessage })).toBeFocused();
  await expect(page.locator("body")).toHaveAttribute("data-camera", "stopped");
});

test("reduced motion keeps the scanner in place during pointer use", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await gotoControlled(page);
  const camera = page.locator(".source-camera");
  const initial = await camera.boundingBox();
  await camera.hover();
  await expect(camera).toHaveCSS("transform", "none");
  await expect(camera).toHaveCSS("transition-duration", "0s");
  expect(await camera.boundingBox()).toEqual(initial);
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("explains how to start scanning without promising connectivity", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "QRWarden needs JavaScript" })).toBeVisible();
    const instructions = page.locator(".noscript-fallback p").first();
    await expect(instructions).toBeInViewport({ ratio: 1 });
    await expect(instructions).toContainText("reload, or try a different browser", { useInnerText: true });
    await expect(page.locator("button, input")).toHaveCount(0);
  });
});
