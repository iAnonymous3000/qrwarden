import { expect, test, type Page } from "@playwright/test";
import { COPY } from "../../src/copy";
import { gotoControlled } from "./support";

const corpus = (name: string): string => new URL(`../corpus/${name}.png`, import.meta.url).pathname;
const parking = new URL("./fixtures/parking.png", import.meta.url).pathname;
const pair = new URL("./fixtures/same-domain.png", import.meta.url).pathname;
const exact = "https://pay.north-lot.pages.dev/LOT-17?ticket=CANARY-17#receipt";

async function scan(page: Page, path: string): Promise<void> {
  const input = page.locator('input[type="file"]');
  await expect(input).toBeEnabled();
  await input.setInputFiles(path);
  await expect(page.locator(".view-result, .view-selection")).toBeVisible({ timeout: 15_000 });
}

test("the first phone screen identifies the site, explains @ and gives an exit", async ({ page, browserName }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await gotoControlled(page);
  await scan(page, corpus("before-at"));
  const title = page.locator("#result-title");
  const exit = page.getByRole("button", { name: "Scan again" });
  await expect(title).toBeFocused();
  await expect(title).toHaveAccessibleDescription(/first site.*books\.example\.org.*main domain.*example\.org.*@/i);
  await expect(page.locator(".site-name")).toHaveText("books.example.org");
  await expect(page.locator(".site-facts bdi")).toHaveText("example.org");
  await expect(page.locator(".site-label")).toContainText("after @");
  await expect(page.locator("#result-reason")).toContainText("before the @ sign");
  await expect(page.locator(".signal-list li").first()).toContainText("Text before @");
  await expect(page.locator("#login-warning")).toContainText(/username or password/u);
  for (const element of [page.locator("#recipient"), title, page.locator("#result-reason"), exit]) {
    await expect(element).toBeInViewport({ ratio: 1 });
  }
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await expect(page.locator(".result-actions button")).toHaveCount(1);
  await expect(page.locator("main")).not.toContainText("catalogue");
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  const source = page.locator(".result-card summary");
  await expect(source).toBeFocused();
  await page.keyboard.press("Enter");
  const original = page.locator("#field-value-original");
  await expect(original.locator("mark")).toHaveText("@");
  await expect(original.locator("strong")).toHaveText("books.example.org");
  await expect(original).toHaveText("https://catalogue.example.com@books.example.org/");
  await page.keyboard.press("Enter");
  await expect(original).toHaveCount(0);
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  await expect(exit).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#hero-title")).toBeFocused();
});

test("reading a long link starts at the top and does not commit a navigation", async ({ page, browserName }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await gotoControlled(page);
  await scan(page, corpus("long-address"));
  const trigger = page.getByRole("button", { name: COPY.continueToLink });
  await trigger.click();
  const dialog = page.getByRole("dialog");
  const title = dialog.getByRole("heading");
  const address = dialog.getByRole("region", { name: COPY.confirmFullUrlLabel });
  await expect(title).toBeFocused();
  await expect(address).toHaveAccessibleDescription("Scroll to read");
  await expect(title).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole("button", { name: COPY.cancel })).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate((element) => element.scrollTop)).toBe(0);
  expect(await address.evaluate((element) => element.scrollHeight)).toBeGreaterThan(1000);
  expect(await address.textContent()).toMatch(/^https:\/\/books\.example\.org\/bookpage/u);
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  await expect(address).toBeFocused();
  await page.keyboard.press("End");
  await expect.poll(() => address.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  await expect(dialog.getByRole("button", { name: COPY.cancel })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("a shortened address on an ordinary host requires seeing the complete target before opening", async ({ page }) => {
  const exactAddress = "https://pay.north-lot.pages.dev/pay?code=" + "a".repeat(2090) + "#PRIVATE-END";
  await page.setViewportSize({ width: 320, height: 568 });
  await gotoControlled(page);
  await scan(page, new URL("./fixtures/long-query.png", import.meta.url).pathname);
  await expect(page.getByRole("button", { name: "Open link" })).toHaveCount(0);
  await expect(page.locator(".site-name")).toHaveText("pay.north-lot.pages.dev");
  const review = page.getByRole("button", { name: "Review link…" });
  await expect(review).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".result-card")).toContainText("95 characters omitted");
  await expect(page.locator(".result-card")).not.toContainText("PRIVATE-END");
  await page.getByText("Show address preview", { exact: true }).click();
  await expect(page.locator("#field-value-original")).toHaveText(exactAddress.slice(0, 2048));
  await expect(page.getByRole("button", { name: "Copy original text" })).toHaveCount(0);
  await page.getByText("Hide address preview", { exact: true }).click();
  await review.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("region")).toHaveText(exactAddress);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(review).toBeFocused();
  await expect(page.locator("main")).not.toContainText("PRIVATE-END");
});

test("an ordinary HTTPS link shows its full address in a cancelable offline review", async ({ page, context }) => {
  const requested: string[] = [];
  context.on("request", (request) => {
    if (new URL(request.url()).origin === new URL(exact).origin) requested.push(request.url());
  });
  await gotoControlled(page);
  await context.setOffline(true);
  await scan(page, parking);
  const review = page.getByRole("button", { name: COPY.continueToLink });
  const open = page.getByRole("button", { name: COPY.openLink });
  await expect(page.locator("#result-title")).toHaveText(COPY.noReviewHeading);
  await expect(page.locator(".signal-review")).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText(/LOT-17|ticket=|CANARY-17|#receipt/u);
  await expect(open).toHaveCount(0);
  await expect(review).toHaveAccessibleDescription(COPY.reviewNotice);
  await review.click();
  const dialog = page.getByRole("dialog", { name: COPY.confirmHeading });
  await expect(dialog.getByRole("region", { name: COPY.confirmFullUrlLabel })).toHaveText(exact);
  await expect(dialog.getByText(COPY.launchNotice, { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: COPY.openLink })).toBeEnabled();
  await dialog.getByRole("button", { name: COPY.cancel }).click();
  await expect(dialog).toHaveCount(0);
  await expect(review).toBeFocused();
  await expect(open).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("CANARY-17");
  expect(requested).toEqual([]);
  expect(context.pages()).toHaveLength(1);
});

test("copying the exact code is distinct from copying a redacted summary", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (value: string) => { document.body.dataset.write = value; } },
    });
    HTMLAnchorElement.prototype.click = function (): void {
      document.body.dataset.intent = this.href;
    };
  });
  await gotoControlled(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await scan(page, parking);
  const summary = page.getByRole("button", { name: COPY.copyReportButton });
  const copy = page.getByRole("button", { name: "Copy original text", exact: true });
  await expect(page.locator(".site-name")).toHaveText("pay.north-lot.pages.dev");
  await expect(page.locator(".site-facts bdi")).toHaveText("north-lot.pages.dev");
  await expect(copy).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("CANARY-17");
  const open = page.getByRole("button", { name: "Open link" });
  const review = page.getByRole("button", { name: COPY.continueToLink });
  await expect(open).toHaveCount(0);
  await expect(review).toHaveAccessibleDescription(COPY.reviewNotice);
  await expect(summary).toHaveAccessibleDescription(/site name.*personal ID.*hides logins/i);
  // At the first point the full button is visible, the exception to
  // redaction should already be readable on a short screen.
  await summary.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await expect(page.locator("#copy-note")).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Copy displayed text for first site", exact: true })).toBeAttached();
  await expect(page.getByRole("button", { name: "Copy displayed text for main domain", exact: true })).toBeAttached();
  await page.getByText("Preview summary", { exact: true }).click();
  const preview = page.getByRole("region", { name: "Text to copy" });
  await expect(preview).toContainText("First site: pay[.]north-lot[.]pages[.]dev");
  const text = await preview.textContent();
  expect(text).not.toMatch(/https?:|pages\.dev|CANARY/u);
  expect(await page.locator("body").getAttribute("data-write")).toBeNull();
  await summary.click();
  const value = await page.locator("body").getAttribute("data-write");
  expect(value).toBe(text);
  expect(value).toContain("First site: pay[.]north-lot[.]pages[.]dev");
  expect(value).toContain("Main domain: north-lot[.]pages[.]dev");
  expect(value).not.toMatch(/LOT-17|ticket|CANARY-17|receipt/u);
  await page.getByText("Show original address", { exact: true }).click();
  await expect(page.locator("#field-value-original")).toHaveText(exact);
  await expect(open).toHaveCount(0);
  await expect(review).toHaveAccessibleDescription(COPY.reviewNotice);
  await copy.click();
  await expect(page.locator("body")).toHaveAttribute("data-write", exact);
  expect(await preview.textContent()).toBe(text);
  await summary.click();
  expect(await page.locator("body").getAttribute("data-write")).toBe(value);
  await expect(page.locator("body")).not.toHaveAttribute("data-intent");
  // Revealing or copying the original never grants permission to navigate.
  await review.press("Enter");
  const dialog = page.getByRole("dialog", { name: COPY.confirmHeading });
  await expect(dialog.getByRole("region", { name: COPY.confirmFullUrlLabel })).toHaveText(exact);
  await expect(page.locator("body")).not.toHaveAttribute("data-intent");
  await dialog.getByRole("button", { name: COPY.openLink }).click();
  await expect(page.locator("body")).toHaveAttribute("data-intent", exact);
});

test("an uncertain inner address has a warning but no guessed site or empty reveal button", async ({ page }) => {
  await gotoControlled(page);
  await scan(page, new URL("./fixtures/ambiguous-fragment.png", import.meta.url).pathname);
  await expect(page.locator(".site-name")).toHaveText("pay.north-lot.pages.dev");
  await expect(page.locator("#result-reason")).toHaveText(COPY.reviewReasons["embedded-address"]);
  await expect(page.getByRole("button", { name: COPY.revealEmbedded })).toHaveCount(0);
  await expect(page.locator("#embedded-hosts")).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText(/inner|demo@|private\.example/u);
  await page.getByText(COPY.previewSummary, { exact: true }).click();
  const preview = page.getByRole("region", { name: COPY.summaryPreviewLabel });
  await expect(preview).toContainText(COPY.signalGlossary["embedded-address"].title);
  await expect(preview).not.toContainText(/inner|demo@|private/u);
  await page.getByRole("button", { name: COPY.continueToLink }).click();
  await expect(page.getByRole("dialog").getByRole("region")).toHaveText(
    "https://pay.north-lot.pages.dev/#url=https://inner.example.org&email=demo@private.example.org",
  );
  await page.getByRole("button", { name: COPY.cancel }).click();
});

test("visible multilingual text keeps the exact browser target without a rewrite warning", async ({ page }) => {
  await gotoControlled(page);
  await scan(page, new URL("./fixtures/unicode-address.png", import.meta.url).pathname);
  await expect(page.locator("#result-title")).toHaveText(COPY.noReviewHeading);
  await expect(page.locator(".signal-review")).toHaveCount(0);
  await page.getByRole("button", { name: COPY.continueToLink }).click();
  await expect(page.getByRole("dialog").getByRole("region")).toHaveText(
    "https://pay.north-lot.pages.dev/caf%C3%A9?ville=Qu%C3%A9bec#%E4%BA%AC%E9%83%BD",
  );
  await page.getByRole("button", { name: COPY.cancel }).click();
});

test("an address in a fragment stays private and cannot replace the first site", async ({ page }) => {
  const outer = "https://pay.north-lot.pages.dev/#next=https%3A%2F%2Freader.example.org%2Fpass%3Fvisit%3DPRIVATE";
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => {
    HTMLAnchorElement.prototype.click = function () {
      document.body.dataset.intent = this.href;
    };
    window.open = (target) => {
      document.body.dataset.intent = String(target);
      return null;
    };
  });
  await gotoControlled(page);
  await scan(page, new URL("./fixtures/fragment.png", import.meta.url).pathname);
  await expect(page.locator(".site-name")).toHaveText("pay.north-lot.pages.dev");
  await expect(page.getByRole("button", { name: "Open link" })).toHaveCount(0);
  const review = page.getByRole("button", { name: "Review link…" });
  await expect(review).toBeInViewport({ ratio: 1 });
  const other = page.getByRole("button", { name: "Reveal site names" });
  await expect(other).toBeInViewport({ ratio: 1 });
  await expect(page.locator("main")).not.toContainText("reader.example.org");
  await other.click();
  await expect(page.locator("#embedded-hosts bdi")).toHaveText("reader.example.org");
  await page.getByText("Preview summary", { exact: true }).click();
  await expect(page.getByRole("region", { name: "Text to copy" })).not.toContainText(/reader|PRIVATE/u);
  await review.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("region")).toHaveText(outer);
  await page.keyboard.press("Escape");
  await expect(page.locator("body")).not.toHaveAttribute("data-intent");
  await review.click();
  await dialog.getByRole("button", { name: "Open link" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-intent", outer);
});

test("the scroll hint follows the actual text height at large and ordinary sizes", async ({ page }) => {
  await gotoControlled(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await scan(page, corpus("url-review"));
  await page.locator(".review-button").click();
  const box = page.getByRole("dialog").getByRole("region");
  const hint = page.getByText("Scroll to read", { exact: true });
  await expect(box).toBeVisible();
  await expect(hint).toHaveCount(0);
  await page.locator("html").evaluate((el) => { el.style.fontSize = "200%"; });
  await expect(hint).toBeVisible();
  await expect(box).toHaveAccessibleDescription("Scroll to read");
  await page.locator("html").evaluate((el) => { el.style.removeProperty("font-size"); });
  await expect(hint).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator(".review-button")).toBeFocused();
});

test("short landscape keeps the first site and both decisions together across the column change", async ({ page }) => {
  await gotoControlled(page);
  await scan(page, parking);
  for (const [width, height] of [[568, 320], [815, 390], [817, 390], [844, 390]] as const) {
    await page.setViewportSize({ width, height });
    const site = page.locator(".site-name");
    await expect(site).toHaveText("pay.north-lot.pages.dev");
    for (const item of [site, page.locator("#result-reason"), page.locator("#caution"),
      page.getByRole("button", { name: "Scan again" }), page.getByRole("button", { name: COPY.continueToLink })]) {
      await expect(item).toBeInViewport({ ratio: 1 });
    }
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
});

test("a keyboard preview shows the entire redacted text and closes on leaving the review", async ({ page }) => {
  await page.setViewportSize({ width: 280, height: 568 });
  await gotoControlled(page);
  await scan(page, corpus("multi-selection"));
  await page.getByRole("button", { name: /code 2.*wi-fi/i }).click();
  await page.getByRole("button", { name: "Reveal password" }).click();
  await expect(page.locator("main")).toContainText("correct horse battery staple");
  const toggle = page.locator(".summary-preview summary");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toBeFocused();
  const preview = page.getByRole("region", { name: "Text to copy" });
  await expect(preview).toContainText("Password: (hidden)");
  await expect(preview).not.toContainText("correct horse");
  await expect(preview).toContainText("Analyzer:");
  expect(await preview.evaluate((el) =>
    el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1,
  )).toBe(true);
  await page.keyboard.press("Space");
  await expect(preview).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(preview).toBeVisible();
  await page.getByRole("button", { name: "Privacy" }).click();
  await page.getByRole("button", { name: COPY.backToReview }).first().click();
  await expect(toggle).toHaveText("Preview summary");
  await expect(preview).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("correct horse");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(280);
});

test("a failed copy and a late response belong to the original review only", async ({ page }) => {
  await page.addInitScript(() => {
    let first = true;
    Object.defineProperty(navigator, "clipboard", {
      get() {
        if (first) {
          first = false;
          throw new DOMException("Blocked", "NotAllowedError");
        }
        return { writeText: () => new Promise<void>((resolve) => {
          window.addEventListener("finish-copy", () => resolve(), { once: true });
        }) };
      },
    });
  });
  await gotoControlled(page);
  await scan(page, parking);
  const summary = page.getByRole("button", { name: COPY.copyReportButton });
  await summary.click();
  await expect(page.locator(".copy-status")).toHaveText(COPY.copyFailed);
  await expect(page.locator('main [role="status"].visually-hidden')).toHaveText(COPY.copyFailed);
  await summary.click();
  await page.getByRole("button", { name: COPY.scanAnother }).click();
  await scan(page, corpus("tenant"));
  await page.evaluate(() => window.dispatchEvent(new Event("finish-copy")));
  await expect(page.locator(".site-name")).toHaveText("fictional-team.pages.dev");
  await expect(page.locator(".copy-status")).toHaveCount(0);
  await expect(page.locator('main [role="status"].visually-hidden')).toBeEmpty();
});

test("a slow password write cannot overtake a summary in the next scan", async ({ page }) => {
  await page.addInitScript(() => {
    let calls = 0;
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          document.body.dataset.writes = String(++calls);
          if (calls === 1) await new Promise<void>((resolve) => {
            window.addEventListener("finish-password", () => resolve(), { once: true });
          });
          document.body.dataset.sink = value;
        },
      },
    });
  });
  await gotoControlled(page);
  await scan(page, corpus("multi-selection"));
  await page.getByRole("button", { name: /code 2.*wi-fi/i }).click();
  await page.getByRole("button", { name: "Reveal password" }).click();
  await page.getByRole("button", { name: /Copy displayed text for password/i }).click();
  await page.getByRole("button", { name: "Scan again" }).click();
  await scan(page, parking);
  const summary = page.getByRole("button", { name: "Copy redacted summary" });
  const notice = page.locator(".copy-status");
  const live = page.locator('main [role="status"].visually-hidden');
  await summary.click();
  expect(await page.locator("body").getAttribute("data-writes")).toBe("1");
  await expect(notice).toContainText(/earlier copy/i);
  await expect(live).toContainText(/earlier copy/i);
  await page.evaluate(() => window.dispatchEvent(new Event("finish-password")));
  await expect(page.locator("body")).toHaveAttribute("data-sink", "correct horse battery staple");
  await expect(notice).toContainText(/copy again/i);
  await expect(live).toContainText(/copy again/i);
  await summary.click();
  await expect(notice).toHaveText("Redacted summary copied.");
  const sink = await page.locator("body").getAttribute("data-sink");
  expect(sink).toContain("pay[.]north-lot[.]pages[.]dev");
  expect(sink).not.toMatch(/correct horse|CANARY/u);
});

for (const [index, position, suffix, fixture] of [
  [0, "left", "/park?zone=A#north", "same-host"],
  // The dark code on the right comes from the second (white background)
  // pass, which emits its detections first. Selection must use spatial order.
  [1, "right", "/exit?zone=B#south", "same-host-alpha"],
] as const) {
  test(`same host, distinct addresses stay bound from ${position} choice to navigation`, async ({ page, context }) => {
    const target = "https://tickets.example.org" + suffix;
    const requested: { url: string; referrer: string | undefined }[] = [];
    // Exercise the browser's actual target=_blank navigation. Fulfil all
    // external requests inside this isolated test, including a wrong target.
    await context.route(/^https?:\/\/(?!127\.0\.0\.1:)/u, async (route) => {
      const request = route.request();
      if (request.isNavigationRequest()) {
        const url = new URL(request.url());
        url.hash = "";
        requested.push({ url: url.href, referrer: request.headers().referer });
      }
      await route.fulfill({ contentType: "text/html", body: "<title>Local destination</title>" });
    });
    await gotoControlled(page);
    await scan(page, new URL(`./fixtures/${fixture}.png`, import.meta.url).pathname);
    const buttons = page.locator("button.selection-option");
    await expect(buttons).toHaveCount(2);
    for (const i of [0, 1]) {
      await expect(buttons.nth(i)).toContainText(COPY.sameHostDifferentAddress);
      await expect(buttons.nth(i)).toContainText("tickets.example.org");
    }
    await expect(page.locator(".selection-layout")).not.toContainText(/zone=|#north|#south|\/park|\/exit/u);
    if (index === 0) await buttons.nth(index).press("Enter");
    else await page.locator(".selection-markers .marker-target").nth(index).click();
    const label = `Code ${index + 1} of 2 · ${position}`;
    await expect(page.locator("#result-kind")).toContainText(label);
    await expect(page.getByRole("button", { name: COPY.openLink })).toHaveCount(0);
    await page.getByText("Preview summary", { exact: true }).click();
    const preview = page.getByRole("region", { name: "Text to copy" });
    await expect(preview).toContainText(label);
    await expect(preview).not.toContainText(/zone=|#north|#south/u);
    const review = page.getByRole("button", { name: "Review link…" });
    const dialog = page.getByRole("dialog");
    await review.click();
    await expect(dialog).toContainText(label);
    await expect(dialog.getByRole("region")).toHaveText(target);
    if (index === 0) {
      await page.keyboard.press("Escape");
    } else {
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await expect(dialog).toHaveCount(0);
      await page.evaluate(() => {
        Reflect.deleteProperty(document, "visibilityState");
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await expect(page.locator("#result-kind")).toContainText(label);
    }
    await expect(dialog).toHaveCount(0);
    expect(requested).toEqual([]);
    // On a fast foreground transition a second tap at the trigger's exact
    // coordinates can still belong to the retired pointer sequence.
    await expect(review).toBeEnabled();
    if (index === 1) await review.press("Enter");
    else await review.click();
    await expect(dialog).toContainText(label);
    await expect(dialog.getByRole("region")).toHaveText(target);
    const [opened] = await Promise.all([
      context.waitForEvent("page"),
      dialog.getByRole("button", { name: COPY.openLink }).click(),
    ]);
    await expect(opened).toHaveTitle("Local destination");
    await expect(opened).toHaveURL(target);
    expect(await opened.evaluate(() => window.opener === null)).toBe(true);
    expect(requested).toEqual([{ url: target.split("#")[0], referrer: undefined }]);
    await opened.close();
  });
}

test("repeated private fields have distinct reveal and copy controls without disclosing either name", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => { document.body.dataset.copied = text; } },
    });
  });
  await gotoControlled(page);
  await scan(page, new URL("./fixtures/repeated-contact.png", import.meta.url).pathname);
  const result = page.locator(".view-result");
  const button = (name: string) => result.getByRole("button", { name, exact: true });
  await expect(result).not.toContainText(/Alice|Alicia/u);
  await expect(button("Reveal name (1 of 2)")).toBeVisible();
  await button("Reveal name (2 of 2)").click();
  await expect(result).toContainText("Alicia");
  await expect(result).not.toContainText("Alice");
  await expect(button(COPY.copyField("name (1 of 2)"))).toHaveCount(0);
  await button(COPY.copyField("name (2 of 2)")).click();
  await expect(page.locator("body")).toHaveAttribute("data-copied", "Alicia");
  await button(COPY.copyReportButton).click();
  await expect(page.locator("body")).toHaveAttribute("data-copied", /QRWarden/u);
  await expect(page.locator("body")).not.toHaveAttribute("data-copied", /Alice|Alicia/u);
  await button("Mask name (2 of 2)").click();
  await expect(result).not.toContainText(/Alice|Alicia/u);
});

test("a possible short link stays private and unopenable even after both reveals", async ({ page, context }) => {
  await gotoControlled(page);
  await context.setOffline(true);
  await scan(page, new URL("./fixtures/possible-short-link.png", import.meta.url).pathname);
  const result = page.locator(".result-layout");
  await expect(page.locator("#result-title")).toHaveText("Possible web address");
  await expect(page.locator("#result-title")).toHaveAccessibleDescription(/HTTP or HTTPS.*short links/u);
  await expect(result).not.toContainText(/bit\.ly|QRWARDEN-FIXTURE/u);
  await expect(result.locator("a, .review-button")).toHaveCount(0);
  await page.getByRole("button", { name: COPY.revealEmbedded }).click();
  await expect(page.locator("#embedded-hosts bdi")).toHaveText("bit.ly");
  await expect(result).not.toContainText("QRWARDEN-FIXTURE");
  await page.getByRole("button", { name: "Reveal text", exact: true }).click();
  await expect(page.locator("#field-value-text")).toHaveText("bit.ly/QRWARDEN-FIXTURE-PRIVATE");
  await page.getByText(COPY.previewSummary, { exact: true }).click();
  await expect(page.getByRole("region", { name: COPY.summaryPreviewLabel }))
    .not.toContainText(/bit(?:\.|\[\.\])ly|QRWARDEN-FIXTURE/u);
  await expect(result.locator("a, .review-button")).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.openLink })).toHaveCount(0);
});

test("a publishing host keeps its full name and explains who may supply the page", async ({ page, context }) => {
  await gotoControlled(page);
  await context.setOffline(true);
  await scan(page, new URL("./fixtures/shared-platform.png", import.meta.url).pathname);
  await expect(page.locator(".site-name")).toHaveText("sites.google.com");
  await expect(page.locator(".site-facts bdi")).toHaveText("google.com");
  await expect(page.locator("#result-title")).toHaveAccessibleDescription(/Different people can publish/u);
  await expect(page.locator("#caution")).toContainText("Find the official site or app another way.");
  const review = page.getByRole("button", { name: COPY.continueToLink });
  await review.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("region")).toHaveText("https://sites.google.com/view/qrwarden-fixture");
  await dialog.getByRole("button", { name: COPY.cancel }).click();
  await expect(review).toBeFocused();
});

test("tentative map searches and uncertain links in email stay private and inert", async ({ page }) => {
  await gotoControlled(page);
  await scan(page, new URL("./fixtures/map-search.png", import.meta.url).pathname);
  await expect(page.locator("#result-title")).toHaveText("Possible map search");
  await expect(page.locator("#result-reason")).toHaveText(COPY.inspectionNotes.geo);
  await expect(page.locator("main")).not.toContainText(/0,0|CANARY/u);
  await expect(page.getByRole("button", { name: COPY.continueToLink })).toHaveCount(0);
  await page.getByRole("button", { name: "Reveal possible map search" }).click();
  await expect(page.locator("#field-value-text")).toHaveText("geo:0,0?q=PRIVATE%20CANARY");
  await page.getByText(COPY.previewSummary, { exact: true }).click();
  await expect(page.getByRole("region", { name: COPY.summaryPreviewLabel })).not.toContainText(/0,0|CANARY/u);

  await page.getByRole("button", { name: COPY.scanAnother }).click();
  await scan(page, new URL("./fixtures/unnamed-site.png", import.meta.url).pathname);
  await expect(page.locator("#embedded-notice")).toHaveText(COPY.embeddedNotice);
  await expect(page.locator("#result-title")).toHaveAccessibleDescription(/may also contain a web address/u);
  await expect(page.getByRole("button", { name: COPY.revealEmbedded })).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.continueToLink })).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText(/demo@|private_site|PRIVATE/u);
});

test("ambiguous prefixes and embedded addresses stay out of actual redacted copies", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => { document.body.dataset.copied = text; } },
    });
  });
  await gotoControlled(page);
  for (const name of ["ambiguous-text", "reference", "ambiguous-uri", "known-app", "parameter-url"]) {
    await scan(page, new URL(`./fixtures/${name}.png`, import.meta.url).pathname);
    await expect(page.getByRole("button", { name: COPY.openLink })).toHaveCount(0);
    if (name === "parameter-url") {
      await expect(page.getByRole("button", { name: "Review link…" })).toBeVisible();
    } else {
      await expect(page.getByRole("button", { name: "Review link…" })).toHaveCount(0);
      await expect(page.locator(".view-result")).not.toContainText(/alice|smith|meeting|invoice|7614|JK321|secret/iu);
    }
    await page.getByText("Preview summary", { exact: true }).click();
    const preview = page.getByRole("region", { name: "Text to copy" });
    const text = await preview.textContent();
    expect(text).toContain(COPY.reportTitle);
    expect(text).not.toMatch(/alice|smith|meeting|invoice|7614|JK321|private-note|inner|secret/iu);
    if (name === "known-app") expect(text).toContain("URI scheme: tg");
    await page.getByRole("button", { name: COPY.copyReportButton }).click();
    await expect(page.locator("body")).toHaveAttribute("data-copied", text!);
    await page.getByRole("button", { name: COPY.scanAnother }).click();
  }
});

for (const [name, source] of [
  ["mail-fragment", "mailto:alice%23demo@example.org?subject=PRIVATE%23NOTE&X-Custom=secret#x&bcc=bogus@example.org"],
  ["wifi-extra", "WIFI:S:PRIVATE;T:WPA;X-Custom:secret;;"],
] as const) {
  test(`${name} discloses omitted fields and separates literal from redacted copy`, async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: async (text: string) => { document.body.dataset.copied = text; } },
      });
    });
    await gotoControlled(page);
    await scan(page, new URL(`./fixtures/${name}.png`, import.meta.url).pathname);
    const result = page.locator(".view-result");
    await expect(result).toContainText(COPY.omittedFromDisplay(1, 3));
    await expect(result).not.toContainText(/secret|bogus|X-Custom/iu);
    if (name === "mail-fragment") {
      await expect(result).not.toContainText(/alice|PRIVATE#NOTE/u);
      await page.getByRole("button", { name: "Reveal email recipient" }).click();
      await expect(result).toContainText("alice#demo@example.org");
      await expect(result).not.toContainText("PRIVATE#NOTE");
      await page.getByRole("button", { name: "Reveal email subject" }).click();
      await expect(result).toContainText("PRIVATE#NOTE");
    } else {
      await expect(result.locator("#field-value-ssid")).toHaveText("••••••••");
      await page.getByRole("button", { name: "Reveal network name (SSID)" }).click();
      await expect(result.locator("#field-value-ssid")).toHaveText("PRIVATE");
    }
    await page.getByRole("button", { name: /^Reveal original/iu }).click();
    await expect(page.locator("#field-value-original")).toHaveText(source);
    await page.getByRole("button", { name: COPY.copyOriginal, exact: true }).click();
    await expect(page.locator("body")).toHaveAttribute("data-copied", source);
    await page.getByText("Preview summary", { exact: true }).click();
    const summary = await page.getByRole("region", { name: "Text to copy" }).textContent();
    expect(summary).toContain(COPY.omittedFromDisplay(1, 3));
    expect(summary).not.toMatch(/alice|private|secret|bogus|bcc|X-Custom/iu);
    await page.getByRole("button", { name: COPY.copyReportButton }).click();
    await expect(page.locator("body")).toHaveAttribute("data-copied", summary!);
  });
}

for (const [name, fields] of [
  ["mail-private", [
    ["bcc", "email BCC", "hidden@example.org"],
    ["subject", "email subject", "PRIVATE-SUBJECT"],
    ["recipient", "email recipient", "demo@example.org"],
  ]],
  ["geo-private", [["coordinates", "coordinates", "12.345678,98.765432"]]],
] as const) {
  test(`${name} protects each field, the summary and the return to review`, async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: async (text: string) => { document.body.dataset.copied = text; } },
      });
    });
    await gotoControlled(page);
    await scan(page, new URL(`./fixtures/${name}.png`, import.meta.url).pathname);
    const result = page.locator(".view-result");
    const privateText = /hidden@example|PRIVATE-SUBJECT|demo@example|12\.345678|98\.765432/u;
    await expect(result).not.toContainText(privateText);
    await expect(result.getByText(COPY.revealWarning, { exact: true })).toHaveCount(1);
    await expect(result.getByRole("button", { name: COPY.continueToLink })).toHaveCount(0);
    for (const [id, label, value] of fields) {
      const reveal = result.getByRole("button", { name: `Reveal ${label}`, exact: true });
      const copy = result.getByRole("button", { name: COPY.copyField(label) });
      await expect(reveal).toHaveAccessibleDescription(COPY.revealWarning);
      await expect(result.locator(`#field-value-${id}`)).toHaveText("••••••••");
      await expect(copy).toHaveCount(0);
      await reveal.click();
      await expect(result.locator(`#field-value-${id}`)).toHaveText(value);
      await expect(copy).toBeEnabled();
    }
    await expect(result.locator("#field-value-original")).toHaveText("••••••••");
    await page.getByRole("button", { name: COPY.copyReportButton }).click();
    await expect(page.locator("body")).toHaveAttribute("data-copied", /\(hidden\)/u);
    await expect(page.locator("body")).not.toHaveAttribute("data-copied", privateText);
    await page.getByRole("button", { name: COPY.navPrivacy }).click();
    await page.getByRole("button", { name: COPY.backToReview }).first().click();
    await expect(result).toBeVisible();
    await expect(result).not.toContainText(privateText);
    for (const [id, label] of fields) {
      await expect(result.locator(`#field-value-${id}`)).toHaveText("••••••••");
      await expect(result.getByRole("button", { name: COPY.copyField(label) })).toHaveCount(0);
    }
  });
}

test("a damaged neighbor never supplies a second destination", async ({ page }) => {
  await gotoControlled(page);
  await scan(page, new URL("./fixtures/damaged-neighbor.png", import.meta.url).pathname);
  await expect(page.locator(".site-name")).toHaveText("large.example.org");
  await expect(page.locator(".view-result")).not.toContainText("small.example.org");
});

for (const kind of ["mixed-size", "mixed-alpha", "mixed-size-alpha"]) {
  test(`combines distinct detections across ${kind} reads without duplicating either code`, async ({ page }) => {
    await gotoControlled(page);
    await scan(page, new URL(`./fixtures/${kind}.png`, import.meta.url).pathname);
    const choices = page.locator("button.selection-option");
    await expect(choices).toHaveCount(2);
    await expect(choices.first()).toHaveAccessibleName(/code 1.*left.*large\.example\.org/iu);
    await expect(choices.last()).toHaveAccessibleName(/code 2.*right.*small\.example\.org/iu);
    await choices.last().click();
    await expect(page.locator(".site-name")).toHaveText("small.example.org");
    await expect(page.locator("#result-kind")).toContainText("Code 2 of 2 · right");
  });
}

test("a selected site has a numbered review before leaving, independent of tap timing", async ({ page }) => {
  await page.addInitScript(() => {
    HTMLAnchorElement.prototype.click = function () {
      document.body.dataset.requested = this.href;
    };
  });
  await page.setViewportSize({ width: 844, height: 390 });
  await gotoControlled(page);
  await scan(page, new URL("./fixtures/four-sites.png", import.meta.url).pathname);
  const choice = page.getByRole("button", { name: /Code 3.*qrdemo-2/i });
  await choice.press("Enter");
  await expect(page.locator(".site-name")).toHaveText("qrdemo-2.pages.dev");
  const open = page.getByRole("button", { name: "Open link" });
  const review = page.getByRole("button", { name: "Review link…" });
  await expect(open).toHaveCount(0);
  await expect(page.locator("#result-kind")).toContainText("Code 3 of 4");
  await expect(page.locator("#result-title")).toHaveAccessibleDescription(/Code 3 of 4.*qrdemo-2/i);
  await expect(page.locator("#result-reason")).toHaveText(COPY.sharedSuffixNote("pages.dev"));
  await expect(review).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "Privacy" }).click();
  await page.getByRole("button", { name: "Back to review" }).first().click();
  await expect(page.locator("#result-kind")).toContainText("Code 3 of 4");
  await review.press("Space");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleDescription(/Code 3 of 4.*qrdemo-2/i);
  await expect(dialog.getByRole("region")).toHaveText("https://qrdemo-2.pages.dev/parking");
  await page.keyboard.press("Escape");
  await expect(review).toBeFocused();
  expect(await page.locator("body").getAttribute("data-requested")).toBeNull();
  await review.press("Enter");
  await dialog.getByRole("button", { name: "Open link" }).press("Enter");
  await expect(page.locator("body")).toHaveAttribute("data-requested", "https://qrdemo-2.pages.dev/parking");

  await page.getByRole("button", { name: "Scan again" }).click();
  await scan(page, corpus("tenant"));
  await expect(page.locator("#result-kind")).not.toContainText("Code 3");
  await expect(open).toHaveCount(0);
  await expect(review).toBeVisible();
  await review.press("Enter");
  await expect(dialog).not.toContainText("Code 3");
  await expect(dialog.getByRole("region")).toHaveText("https://fictional-team.pages.dev/share?docs=HIDDEN");
  await page.keyboard.press("Escape");
  await expect(review).toBeFocused();
  await expect(page.locator("body")).toHaveAttribute("data-requested", "https://qrdemo-2.pages.dev/parking");
});

test("enlarged choices keep the number first and the site suffix together", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await gotoControlled(page);
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await scan(page, pair);

  for (const [i, site] of ["east.example.org", "west.example.org"].entries()) {
    const choice = page.locator("button.selection-option").nth(i);
    await expect(choice).toHaveAccessibleName(i === 0 ? /^Code 1 .* east\.example\.org$/i : /^Code 2 .* west\.example\.org$/i);
    const number = (await choice.locator(".number-badge").boundingBox())!;
    const kind = (await choice.locator(".kind-chip").boundingBox())!;
    const arrow = (await choice.locator(".choice-arrow").boundingBox())!;
    expect(number.x + number.width).toBeLessThan(kind.x);
    expect(kind.x + kind.width).toBeLessThan(arrow.x);

    const host = choice.locator(".selection-site");
    await expect(host).toHaveText(site);
    const suffixLines = await host.evaluate((element) => {
      const text = element.lastChild!;
      const suffix = document.createRange();
      suffix.setStart(text, text.textContent!.length - 3);
      suffix.setEnd(text, text.textContent!.length);
      return suffix.getClientRects().length;
    });
    expect(suffixLines).toBe(1);
  }

  await page.getByRole("button", { name: /^Code 2 /i }).press("Enter");
  await expect(page.locator(".site-name")).toHaveText("west.example.org");
});

test("numbered choices stay aligned across 1024px and retain the selected code", async ({ page }) => {
  await gotoControlled(page);
  for (const [width, index] of [[1023, 0], [1025, 1]] as const) {
    await page.setViewportSize({ width, height: 768 });
    await scan(page, corpus("multi-selection"));
    const diagram = page.locator(".selection-diagram");
    await expect(diagram).toBeInViewport({ ratio: 1 });
    const choices = page.locator("button.selection-option");
    await expect(choices.nth(0)).toHaveAccessibleName(/^Code 1 Web link left example\.com$/i);
    await expect(choices.nth(1)).toHaveAccessibleName(/^Code 2 Wi-Fi details right$/i);
    const bounds = (await diagram.boundingBox())!;
    for (const number of [0, 1]) {
      await expect(choices.nth(number)).toBeInViewport({ ratio: 1 });
      const badge = page.locator(".selection-map circle").nth(number);
      const text = page.locator(".selection-map text").nth(number);
      await expect(text).toHaveText(String(number + 1));
      const shape = (await badge.boundingBox())!;
      const label = (await text.boundingBox())!;
      const centerX = shape.x + shape.width / 2;
      expect(Math.abs(centerX - label.x - label.width / 2)).toBeLessThan(2);
      expect(Math.min(shape.width, shape.height)).toBeGreaterThanOrEqual(44 - .001);
      expect((centerX - bounds.x) / bounds.width).toBeCloseTo(number === 0 ? .21 : .75, 1);
    }
    await choices.nth(index).click();
    await expect(page.locator("#result-kind")).toContainText(`Code ${index + 1} of 2`);
    if (index === 0) await expect(page.locator(".site-name")).toHaveText("example.com");
    else await expect(page.locator("#field-value-password")).toHaveText("••••••••");
    await page.getByRole("button", { name: COPY.scanAnother }).click();
  }
});

test("codes with the same main domain can be distinguished by their full first sites", async ({ page }) => {
  await gotoControlled(page);
  await scan(page, pair);
  await expect(page.getByRole("button", { name: /Code 1.*east\.example\.org/ })).toBeVisible();
  await page.getByRole("button", { name: /Code 2.*west\.example\.org/ }).click();
  await expect(page.locator(".site-name")).toHaveText("west.example.org");
});
