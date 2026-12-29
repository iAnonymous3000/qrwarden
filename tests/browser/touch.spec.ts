import { expect, test, type Page } from "@playwright/test";
import { gotoControlled } from "./support";

const corpus = (name: string): string => new URL(`../corpus/${name}.png`, import.meta.url).pathname;

async function choose(page: Page, name: string, target = page.locator(".source-image")): Promise<void> {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser", { timeout: 10_000 }),
    target.tap(),
  ]);
  await chooser.setFiles(corpus(name));
}

async function fits(page: Page): Promise<void> {
  const excess = await page.evaluate(() => {
    const targets = [document.documentElement, ...document.querySelectorAll("main, dialog, .field-row, .result-card")];
    return Math.max(...targets.map((item) => item.scrollWidth - item.clientWidth));
  });
  expect(excess).toBeLessThanOrEqual(1);
}

test("a refused camera has a direct touch path to the saved image and back", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async () => {
          document.body.dataset.requested = "yes";
          throw new DOMException("Denied for this test", "NotAllowedError");
        },
      },
    });
  });
  await gotoControlled(page);
  await expect(page.locator("body")).not.toHaveAttribute("data-requested");
  await page.locator(".source-camera").tap();
  await expect(page.getByRole("heading", { name: "Camera access needed." })).toBeFocused();
  await expect(page.locator("body")).toHaveAttribute("data-requested", "yes");
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Choose an image" }).tap(),
  ]);
  await chooser.setFiles(corpus("before-at"));
  await expect(page.locator(".site-name")).toHaveText("books.example.org");
  await expect(page.locator("#result-reason")).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".result-actions button")).toHaveCount(1);
  await page.getByRole("button", { name: "Scan again" }).tap();
  await expect(page.locator(".source-image")).toBeInViewport({ ratio: 1 });
  await fits(page);
});

test("choosing the same image twice allows different codes and retires private data", async ({ page }) => {
  await gotoControlled(page);
  await choose(page, "multi-selection");
  await page.getByRole("button", { name: /code 2.*wi-fi.*right/i }).tap();
  const password = page.locator("#field-value-password");
  await expect(password).toHaveText("••••••••");
  await page.getByRole("button", { name: "Reveal password" }).tap();
  await expect(password).toHaveText("correct horse battery staple");
  await fits(page);
  await page.getByRole("button", { name: "Mask password" }).tap();
  await expect(password).toHaveText("••••••••");
  await page.getByRole("button", { name: "Scan again" }).tap();
  await choose(page, "multi-selection");
  await page.getByRole("button", { name: /code 1.*web link.*left.*example\.com/i }).tap();
  await expect(page.locator(".site-name")).toHaveText("example.com");
  await expect(page.locator("main")).not.toContainText("correct horse");
});

test("revealing an address shows the text and hiding it restores the decision", async ({ page }) => {
  await gotoControlled(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.locator('input[type=file]').setInputFiles(
    new URL("./fixtures/parking.png", import.meta.url).pathname,
  );
  const disclosure = page.locator(".result-card summary");
  const value = page.locator("#field-value-original");
  const site = page.locator(".site-name");
  await expect(site).toHaveText("pay.north-lot.pages.dev");
  await expect(disclosure).toBeInViewport({ ratio: 1 });
  await expect(value).toHaveCount(0);
  const target = await disclosure.boundingBox();
  await disclosure.tap();
  await expect(value).toBeInViewport({ ratio: 1 });
  await expect(value).toContainText("ticket=CANARY-17");
  await expect(page.getByRole("button", { name: "Copy original text" })).toBeInViewport({ ratio: 1 });
  expect(await disclosure.boundingBox()).toEqual(target);
  await disclosure.tap();
  await expect(value).toHaveCount(0);
  await expect(site).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Scan again" })).toBeInViewport({ ratio: 1 });
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await fits(page);
});

test("a rotated confirmation shows the first site and can be canceled by touch", async ({ page }) => {
  const size = page.viewportSize()!;
  await gotoControlled(page);
  await choose(page, "long-address");
  const trigger = page.getByRole("button", { name: "Review link…" });
  await trigger.tap();
  await page.setViewportSize({ width: size.height, height: size.width });
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading")).toBeInViewport({ ratio: 1 });
  await expect(dialog.locator("#confirm-description strong")).toHaveText("books.example.org");
  await expect(dialog.locator("#confirm-description strong")).toBeInViewport({ ratio: 1 });
  await fits(page);
  await dialog.getByRole("button", { name: "Cancel" }).tap();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.getByRole("button", { name: "Scan again" }).tap();
  await expect(page.locator(".view-home")).toBeVisible();
});

test("large text leaves masked and revealed content usable by touch", async ({ page }) => {
  await gotoControlled(page);
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await expect(page.locator("html")).toHaveCSS("font-size", "32px");
  await fits(page);
  for (const source of [".source-camera", ".source-image"]) {
    await expect(page.locator(source)).toBeInViewport({ ratio: .9 });
  }
  await choose(page, "contact-link");
  await expect(page.locator("#embedded-hosts")).toBeHidden();
  await page.getByRole("button", { name: "Reveal site names" }).tap();
  await expect(page.locator("#embedded-hosts bdi")).toHaveText("www.example.org");
  await fits(page);
  await page.getByRole("button", { name: "Hide site names" }).tap();
  await expect(page.locator("#embedded-hosts bdi")).toHaveCount(0);
  await page.getByRole("button", { name: "Scan again" }).tap();
  await choose(page, "url-review", page.locator(".source-image .source-icon"));
  await page.getByRole("button", { name: "Review link…" }).tap();
  await fits(page);
  await page.getByRole("button", { name: "Cancel" }).tap();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("phone data stays inert even when revealed", async ({ page }) => {
  await gotoControlled(page);
  // Safari on iOS can linkify phone numbers outside the app's own renderer.
  await expect(page.locator('meta[name="format-detection"]')).toHaveAttribute("content", "telephone=no");
  await page.locator('input[type=file]').setInputFiles(
    new URL("./fixtures/telephone.png", import.meta.url).pathname,
  );
  await expect(page.locator("#field-value-number")).toHaveText("••••••••");
  await page.getByRole("button", { name: "Reveal telephone number" }).tap();
  await expect(page.locator("#field-value-number")).toHaveText("+1-202-555-0103;ext=42");
  await page.getByRole("button", { name: /^Reveal original/ }).tap();
  await expect(page.locator("#field-value-original")).toHaveText("tel:+1-202-555-0103;ext=42");
  await expect(page.locator("main a")).toHaveCount(0);
  await expect(page.locator(".result-actions button")).toHaveCount(1);
  await fits(page);
});

test("a crowded screenshot keeps four distinct touch targets after rotation", async ({ page }) => {
  await gotoControlled(page);
  const portrait = page.viewportSize()!;
  const corner = new URL("./fixtures/corner.png", import.meta.url).pathname;
  const sites = ["east", "west", "lower", "top"];
  for (const index of [0, 1, 2, 3]) {
    await page.locator('input[type=file]').setInputFiles(corner);
    const stage = page.locator(".selection-map");
    const targets = stage.locator("circle");
    await expect(targets).toHaveCount(4);
    await expect(page.locator("#selection-region")).toHaveText(/Close-up.*top left/i);
    const choice = page.getByRole("button", { name: /code 4.*row 2, column 2.*top\.example\.org/i });
    await expect(choice).toBeVisible();
    await page.setViewportSize(index % 2
      ? { width: portrait.height, height: portrait.width }
      : portrait);
    await expect.poll(() => stage.evaluate((surface) => {
      const bounds = surface.getBoundingClientRect();
      const labels = [...surface.querySelectorAll("circle")].map((c) => c.getBoundingClientRect());
      // A 44px SVG circle at a fractional center can measure 43.999985px.
      return labels.every((rect, i) => Math.min(rect.width, rect.height) >= 44 - .001 &&
        rect.left >= bounds.left &&
        rect.top >= bounds.top && rect.right <= bounds.right && rect.bottom <= bounds.bottom &&
        labels.slice(i + 1).every((other) => Math.hypot(rect.x - other.x, rect.y - other.y) >= 48 - .001));
    })).toBe(true);
    await targets.nth(index).tap();
    await expect(page.locator(".site-name")).toHaveText(sites[index] + ".example.org");
    await page.getByRole("button", { name: "Scan again" }).tap();
  }
});

test("a repeated tap on Reveal masks the password without copying it", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async () => { document.body.dataset.copied = "yes"; },
    } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoControlled(page);
  await choose(page, "multi-selection");
  await page.getByRole("button", { name: /code 2.*wi-fi/i }).tap();
  const reveal = page.getByRole("button", { name: "Reveal password" });
  await reveal.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const target = (await reveal.boundingBox())!;
  const tap = () => page.touchscreen.tap(
    Math.floor(target.x + target.width / 2), Math.floor(target.y + target.height / 2),
  );
  await tap();
  const password = page.locator("#field-value-password");
  await expect(password).toHaveText("correct horse battery staple");
  await tap();
  await expect(page.locator("body")).not.toHaveAttribute("data-copied");
  await expect(password).toHaveText("••••••••");
  await reveal.tap();
  await page.getByRole("button", { name: "Copy displayed text for password" }).tap();
  await expect(page.locator("body")).toHaveAttribute("data-copied", "yes");
});

test("wider text spacing keeps the full first site and both dialog actions reachable", async ({ page }) => {
  await gotoControlled(page);
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      *:not(svg *) { line-height: 1.5 !important; letter-spacing: .12em !important; word-spacing: .16em !important; }
      p { margin-bottom: 2em !important; }
    `);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });
  await fits(page);
  await choose(page, "before-at");
  const host = page.locator(".site-name");
  await expect(host).toHaveText("books.example.org");
  await expect(host).toBeInViewport({ ratio: 1 });
  await fits(page);
  await page.getByRole("button", { name: "Scan again" }).tap();
  // With wider spacing the two control centers can round to 24 px apart.
  // Aim at the image icon for a distinct tap. The repeat tests below
  // exercise the deliberate suppression of a second tap at the exit.
  await choose(page, "long-address", page.locator(".source-image .source-icon"));
  const review = page.getByRole("button", { name: "Review link…" });
  await review.tap();
  const modal = page.getByRole("dialog");
  await expect(modal).toBeVisible();
  await fits(page);
  const buttons = modal.getByRole("button");
  await expect(buttons).toHaveCount(2);
  for (const choice of await buttons.all()) {
    await choice.scrollIntoViewIfNeeded();
    await expect(choice).toBeInViewport({ ratio: 1 });
  }
  await modal.getByRole("button", { name: "Cancel" }).tap();
  await expect(review).toBeFocused();
});

test("copy feedback is visible at the lower edge without chasing a late response", async ({ page }) => {
  await page.addInitScript(() => {
    let first = true;
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async () => {
          if (first) {
            first = false;
            throw new DOMException("Blocked", "NotAllowedError");
          }
          await new Promise<void>((resolve) => window.addEventListener("copied", () => resolve(), { once: true }));
        },
      },
    });
  });
  await gotoControlled(page);
  await choose(page, "tenant");
  const copy = page.getByRole("button", { name: "Copy redacted summary" });
  const receipt = page.locator(".copy-status");
  await copy.evaluate((button) => button.scrollIntoView({ block: "end" }));
  await copy.tap();
  await expect(receipt).toContainText("Couldn’t copy.");
  await expect(receipt).toBeInViewport({ ratio: 1 });
  await expect(copy).toBeInViewport({ ratio: 1 });
  await copy.tap();
  await expect(receipt).toContainText("Waiting for the clipboard.");
  await expect(receipt).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.evaluate(() => window.dispatchEvent(new Event("copied")));
  await expect(receipt).toHaveText("Redacted summary copied.");
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test.describe("repeat presses", () => {
  test.beforeEach(async ({ page }) => {
    // Count attempts at the browser boundary without opening any destination,
    // touching a real camera or changing the system clipboard.
    await page.addInitScript(() => {
      const record = (name: string) => {
        const key = "data-count-" + name;
        document.body.setAttribute(key, String(Number(document.body.getAttribute(key)) + 1));
      };
      HTMLAnchorElement.prototype.click = function () {
        record("open");
        document.body.setAttribute("data-requested", this.href);
      };
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: async () => record("copy") },
      });
      Object.defineProperty(navigator, "mediaDevices", {
        value: {
          getUserMedia() {
            record("camera");
            return Promise.reject(new DOMException("Denied", "NotAllowedError"));
          },
        },
      });
    });
    await gotoControlled(page);
  });

  test("a second tap on Review cannot authorize the dialog underneath", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await page.locator('input[type=file]').setInputFiles(corpus("url-review"));
    const trigger = page.getByRole("button", { name: "Review link…" });
    await expect(trigger).toBeInViewport({ ratio: 1 });
    const box = (await trigger.boundingBox())!;
    const tap = () => page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await tap();
    await tap();
    const dialog = page.getByRole("dialog");
    expect(await page.locator("body").getAttribute("data-count-open")).toBeNull();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Open link" }).press("Enter");
    await expect(page.locator("body")).toHaveAttribute("data-count-open", "1");
    await expect(page.locator("body")).toHaveAttribute(
      "data-requested", "http://127.0.0.1:8080/review?token=hidden#part",
    );
  });

  test("Escape allows immediate reconsideration at the original pointer position", async ({ page }) => {
    await page.locator('input[type=file]').setInputFiles(corpus("url-review"));
    const review = page.getByRole("button", { name: "Review link…" });
    await review.tap();
    await page.keyboard.press("Escape");
    await expect(review).toBeFocused();
    await review.tap();
    await expect(page.getByRole("dialog")).toBeVisible();
    expect(await page.locator("body").getAttribute("data-count-open")).toBeNull();
  });

  test("a held Enter cannot repeat Open, and another launch needs a fresh review", async ({ page }) => {
    await page.locator('input[type=file]').setInputFiles(corpus("tenant"));
    const review = page.getByRole("button", { name: "Review link…" });
    const dialog = page.getByRole("dialog");
    const open = dialog.getByRole("button", { name: "Open link" });
    await review.press("Enter");
    await open.focus();
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    const body = page.locator("body");
    expect(await body.getAttribute("data-count-open")).toBe("1");
    await expect(dialog).toHaveCount(0);
    await expect(review).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("region")).toHaveText("https://fictional-team.pages.dev/share?docs=HIDDEN");
    expect(await body.getAttribute("data-count-open")).toBe("1");
    await open.press("Enter");
    expect(await body.getAttribute("data-count-open")).toBe("2");
  });

  test("a repeated marker tap selects once without opening or copying", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('input[type=file]').setInputFiles(
      new URL("./fixtures/four-sites.png", import.meta.url).pathname,
    );
    const fourth = page.locator(".marker-target").nth(3);
    await expect(fourth).toBeInViewport({ ratio: 1 });
    const box = (await fourth.boundingBox())!;
    for (let tap = 0; tap < 2; tap += 1) {
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    }
    await expect(page.locator(".site-name")).toHaveText("qrdemo-3.pages.dev");
    const body = page.locator("body");
    expect(await body.getAttribute("data-count-open")).toBeNull();
    expect(await body.getAttribute("data-count-copy")).toBeNull();
    await expect(page.locator("#result-kind")).toContainText("Code 4 of 4");
    await expect(page.getByRole("button", { name: "Open link" })).toHaveCount(0);
    await page.getByRole("button", { name: "Review link…" }).press("Space");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toHaveAccessibleDescription(/Code 4 of 4.*qrdemo-3/i);
    expect(await body.getAttribute("data-count-open")).toBeNull();
    await dialog.getByRole("button", { name: "Open link" }).press("Space");
    await expect(body).toHaveAttribute("data-requested", "https://qrdemo-3.pages.dev/parking");
  });

  test("a second tap on Scan again cannot start the camera or picker", async ({ page }) => {
    await page.setViewportSize({ width: 414, height: 896 });
    await page.locator('input[type=file]').setInputFiles(corpus("tenant"));
    const exit = page.getByRole("button", { name: "Scan again" });
    await expect(exit).toBeInViewport({ ratio: 1 });
    const box = (await exit.boundingBox())!;
    let opened = false;
    page.on("filechooser", () => { opened = true; });
    for (let tap = 0; tap < 2; tap += 1) {
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    }
    expect(await page.locator("body").getAttribute("data-count-camera")).toBeNull();
    await expect(page.locator(".view-home")).toBeVisible();
    expect(opened).toBe(false);
  });

  test("one quick pair on Open link makes only one request", async ({ page }) => {
    await page.locator('input[type=file]').setInputFiles(corpus("tenant"));
    await page.getByRole("button", { name: "Review link…" }).press("Enter");
    const dialog = page.getByRole("dialog");
    const open = dialog.getByRole("button", { name: "Open link" });
    await open.scrollIntoViewIfNeeded();
    const box = (await open.boundingBox())!;
    for (const shift of [0, 3]) {
      await page.touchscreen.tap(box.x + box.width / 2 + shift, box.y + box.height / 2);
    }
    expect(await page.locator("body").getAttribute("data-count-open")).toBe("1");
    await expect(dialog).toHaveCount(0);
  });
});
