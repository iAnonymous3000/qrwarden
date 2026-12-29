import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

import { COPY } from "../../src/copy";
import { THEME_STORAGE_KEY } from "../../src/render/theme";
import { gotoControlled, watchSelectionTransfers } from "./support";
import { serveInstallation } from "./serveInstallation";

const fixture = new URL("../corpus/url-review.png", import.meta.url).pathname;
const canaryFixture = new URL("../corpus/canary-url.png", import.meta.url).pathname;
const multiFixture = new URL("../corpus/multi-selection.png", import.meta.url).pathname;
const permissionsRegistry = JSON.parse(
  await readFile(
    new URL("../../release/permissions-policy.json", import.meta.url),
    "utf8",
  ),
) as {
  readonly directives: readonly {
    readonly name: string;
    readonly allow: "self" | "none";
  }[];
};
const releaseConstants = JSON.parse(
  await readFile(new URL("../../release/constants.json", import.meta.url), "utf8"),
) as {
  readonly github: { readonly owner: string; readonly repository: string };
  readonly production: { readonly dnsReleaseKeyOwner: string };
  readonly signing: {
    readonly minisignPublicKey: string;
    readonly sha256Fingerprint: string;
  };
};
const expectedSourceRepository =
  `https://github.com/${releaseConstants.github.owner}/${releaseConstants.github.repository}`;
const revision = process.env.QRWARDEN_COMMIT ?? "0".repeat(40);
const expectedSource = revision === "0".repeat(40)
  ? expectedSourceRepository
  : `${expectedSourceRepository}/tree/${revision}`;
const expectedPermissionsPolicy = permissionsRegistry.directives
  .map(({ name, allow }) => `${name}=(${allow === "self" ? "self" : ""})`)
  .join(", ");

async function expectThemeColor(page: Page, expected: string): Promise<void> {
  await expect
    .poll(() =>
      page
        .locator('meta[name="theme-color"]')
        .evaluateAll((elements) => elements.map((element) => element.getAttribute("content"))),
    )
    .toEqual([expected, expected]);
}

async function submitShareTargetFile(
  page: Page,
  baseURL: string,
  file: {
    readonly base64: string;
    readonly name: string;
    readonly type: string;
  },
  sender = baseURL,
): Promise<void> {
  // The scanner cannot submit forms and a blank document has an opaque origin.
  // This covers the receiving app, not the platform's native share menu.
  await page.goto(new URL("/notices.txt", sender).href);
  await page.evaluate(
    async ({ action, base64, name, type }) => {
      if (new URL(action).origin !== location.origin) {
        const policy = document.createElement("meta");
        policy.name = "referrer";
        policy.content = "origin";
        document.head.append(policy);
      }
      const binary = atob(base64);
      const data = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) {
        data[index] = binary.charCodeAt(index);
      }
      const sharedFile = new File([data], name, { type });
      const form = document.createElement("form");
      form.method = "POST";
      form.action = action;
      form.enctype = "multipart/form-data";
      const input = document.createElement("input");
      input.type = "file";
      input.name = "image";
      const transfer = new DataTransfer();
      transfer.items.add(sharedFile);
      input.files = transfer.files;
      form.append(input);
      document.body.append(form);
      form.submit();
    },
    {
      action: new URL("/share-target", baseURL).href,
      ...file,
    },
  );
}

test("matches the system theme color before JavaScript starts", async ({
  baseURL,
  browser,
}) => {
  for (const appearance of [
    { color: "#fffdf8", scheme: "light" },
    { color: "#191715", scheme: "dark" },
  ] as const) {
    const context = await browser.newContext({
      ...(baseURL === undefined ? {} : { baseURL }),
      colorScheme: appearance.scheme,
      javaScriptEnabled: false,
    });
    try {
      const page = await context.newPage();
      await page.goto("/");
      await expect(page.locator('meta[name="theme-color"]')).toHaveCount(2);
      await expect(
        page.locator(
          `meta[name="theme-color"][media="(prefers-color-scheme: ${appearance.scheme})"]`,
        ),
      ).toHaveAttribute("content", appearance.color);
    } finally {
      await context.close();
    }
  }
});

test("follows the system theme and persists an explicit choice", async ({
  context,
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await gotoControlled(page);

  const root = page.locator("html");
  const toggle = page.getByRole("button", { name: "Dark mode" });
  await expect(root).toHaveAttribute("data-theme", "light");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expectThemeColor(page, "#fffdf8");

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expectThemeColor(page, "#191715");

  await toggle.focus();
  await page.keyboard.press("Space");
  await expect(root).toHaveAttribute("data-theme", "light");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expectThemeColor(page, "#fffdf8");
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), THEME_STORAGE_KEY))
    .toBe("light");

  await page.emulateMedia({ colorScheme: "light" });
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root).toHaveAttribute("data-theme", "light");

  await page.close();
  const reopened = await context.newPage();
  await reopened.goto("/");
  await expect(reopened.locator("html")).toHaveAttribute("data-theme", "light");
  await expectThemeColor(reopened, "#fffdf8");
  await expect(reopened.getByRole("button", { name: "Dark mode" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );

  await reopened.emulateMedia({ colorScheme: "dark" });
  await reopened.getByRole("button", { name: "About" }).click();
  const systemThemeButton = reopened.getByRole("button", { name: "Use device setting" });
  await expect(systemThemeButton).toBeEnabled();
  await systemThemeButton.click();
  await expect
    .poll(() => reopened.evaluate((key) => localStorage.getItem(key), THEME_STORAGE_KEY))
    .toBeNull();
  await expect(reopened.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(reopened.getByRole("button", { name: "Using device setting" })).toBeDisabled();

  await reopened.emulateMedia({ colorScheme: "light" });
  await expect(reopened.locator("html")).toHaveAttribute("data-theme", "light");
  await expectThemeColor(reopened, "#fffdf8");
});

test("keeps theme controls usable when preference storage is blocked", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get: () => {
        throw new DOMException("Storage blocked", "SecurityError");
      },
    });
  });
  await page.goto("/");

  const root = page.locator("html");
  const toggle = page.getByRole("button", { name: "Dark mode" });
  await expect(root).toHaveAttribute("data-theme", /^(?:dark|light)$/u);
  const initialTheme = await root.getAttribute("data-theme");
  expect(initialTheme === "dark" || initialTheme === "light").toBe(true);
  await toggle.click();
  await expect(root).toHaveAttribute(
    "data-theme",
    initialTheme === "dark" ? "light" : "dark",
  );
  await expect(
    page.getByRole("heading", { name: COPY.primaryMessage }),
  ).toBeVisible();
});

test("keeps the skip link and view focus handoff keyboard-visible", async ({
  browserName,
  page,
}) => {
  await gotoControlled(page);
  await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
  const skipLink = page.getByRole("link", { name: "Skip to content" });
  await expect(skipLink).toBeFocused();
  await expect(skipLink).toBeVisible();
  expect(await skipLink.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);

  await page.keyboard.press("Enter");
  await expect(page.locator("main")).toBeFocused();
  await page.getByRole("button", { name: "Privacy" }).click();
  await expect(page.getByRole("heading", { name: "What stays on your device" })).toBeFocused();
  await expect(page).toHaveTitle(`Privacy · ${COPY.brand}`);
});

test("moves keyboard focus to a recovery heading after an intake error", async ({
  page,
}) => {
  await gotoControlled(page);

  await page.locator('input[type="file"]').setInputFiles({
    buffer: Buffer.from("not an image"),
    mimeType: "text/plain",
    name: "not-an-image.txt",
  });

  const heading = page.getByRole("heading", { name: COPY.unsupportedImageHeading });
  await expect(heading).toBeVisible();
  await expect(heading).toBeFocused();
});

test("keeps the desktop headline balanced", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoControlled(page);

  const lineCount = await page.getByRole("heading", { name: COPY.primaryMessage }).evaluate(
    (heading) => {
      const range = document.createRange();
      range.selectNodeContents(heading);
      return Array.from(range.getClientRects()).filter((rect) => rect.width > 1).length;
    },
  );
  expect(lineCount).toBeLessThanOrEqual(2);
});

test("preserves home controls in forced colors", async ({ browserName, page }) => {
  test.skip(browserName !== "chromium", "Forced-colors emulation is a Chromium contract.");
  await page.emulateMedia({ forcedColors: "active" });
  await gotoControlled(page);

  const sourceIcons = page.locator(".source-icon svg");
  await expect(sourceIcons).toHaveCount(2);
  await expect(sourceIcons.first()).toBeVisible();
  const scanAction = page.getByRole("button", { name: "Scan with camera" });
  expect(await scanAction.evaluate((element) => {
    const style = getComputedStyle(element);
    return Number.parseFloat(style.borderTopWidth);
  })).toBeGreaterThan(0);
  await scanAction.focus();
  expect(await scanAction.evaluate((element) => {
    const style = getComputedStyle(element);
    return Number.parseFloat(style.outlineWidth);
  })).toBeGreaterThanOrEqual(3);
});

test("scans an image locally and requires two-step review", async ({ page }) => {
  const destinationRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).port === "8080") {
      destinationRequests.push(request.url());
    }
  });

  await gotoControlled(page);
  await expect(
    page.getByRole("heading", {
      name: COPY.primaryMessage,
    }),
  ).toBeVisible();
  await expect(page.getByText("Scans stay in this browser.")).toBeVisible();
  await expect(page.getByText(COPY.pasteHint, { exact: true })).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles(fixture);
  await expect(
    page.getByRole("heading", { name: "Review before opening." }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    page.getByRole("heading", { name: "Review before opening." }),
  ).toBeFocused();
  await expect(page.locator(".address-summary bdi")).toHaveText(
    `http://127.0.0.1:8080/${COPY.reportPathSegmentsHidden(1)}?${COPY.reportQueryHidden}#${COPY.reportFragmentHidden}`,
  );
  await expect(page.getByText("Needs review", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("127.0.0.1", { exact: true }).first()).toBeVisible();
  const queryField = page.locator(".field-row").filter({ hasText: "Query names" });
  await expect(queryField).toBeVisible();
  await queryField.getByText("Show query names", { exact: true }).click();
  await expect(queryField.getByText("token", { exact: true })).toBeVisible();
  await expect(queryField.getByText("Hide query names", { exact: true })).toBeVisible();
  await expect(queryField.getByText("Show query names", { exact: true })).toBeHidden();
  await expect(page.getByText("hidden", { exact: true })).toHaveCount(0);
  await expect(page.locator('a[href*="127.0.0.1:8080"]')).toHaveCount(0);
  expect(destinationRequests).toEqual([]);

  const continueButton = page.getByRole("button", { name: COPY.continueToLink });
  const resultButtons = await page.getByRole("button").allTextContents();
  const continueIndex = resultButtons.indexOf(COPY.continueToLink);
  const scanAnotherIndex = resultButtons.indexOf(COPY.scanAnother);
  expect(continueIndex).toBeGreaterThanOrEqual(0);
  expect(scanAnotherIndex).toBeGreaterThanOrEqual(0);
  expect(scanAnotherIndex).toBeLessThan(continueIndex);
  await continueButton.click();
  const dialog = page.getByRole("dialog", { name: "Open this link?" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("http://127.0.0.1:8080");
  await expect(dialog).toContainText(COPY.confirmFullUrlLabel);
  await expect(dialog.locator(".confirm-full-url bdi")).toHaveText(
    "http://127.0.0.1:8080/review?token=hidden#part",
  );
  expect(
    await dialog.evaluate((element) => ({
      focusInside: element.contains(document.activeElement),
      modal: element.matches(":modal"),
      open: (element as HTMLDialogElement).open,
    })),
  ).toEqual({ focusInside: true, modal: true, open: true });
  expect(
    await page.evaluate(() => {
      document.querySelector<HTMLButtonElement>(".brand-button")?.focus();
      return document.querySelector("dialog")?.contains(document.activeElement) ?? false;
    }),
  ).toBe(true);
  await expect(dialog.getByRole("button", { name: COPY.openLink })).toHaveClass(
    /secondary-button/u,
  );
  await expect(dialog.getByRole("button", { name: COPY.cancel })).toHaveClass(
    /primary-button/u,
  );
  await expect(page.locator('a[href*="127.0.0.1:8080"]')).toHaveCount(0);
  expect(destinationRequests).toEqual([]);

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(continueButton).toBeFocused();

  await continueButton.click();
  await page.getByRole("button", { name: "Cancel" }).last().click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(continueButton).toBeFocused();
});

test("asks before abandoning a multi-code choice for an information page", async ({ page }) => {
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles(multiFixture);
  const choices = page.locator("button.selection-option");
  await expect(choices).toHaveCount(2);
  await page.getByRole("button", { name: COPY.navPrivacy, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: COPY.leaveScanHeading });
  await expect(dialog).toHaveAccessibleDescription(COPY.leaveScanBody);
  await expect(dialog.getByRole("button", { name: COPY.stayHere })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.navPrivacy, exact: true })).toBeFocused();
  await expect(choices).toHaveCount(2);
  await page.getByRole("button", { name: COPY.navAbout, exact: true }).click();
  await dialog.getByRole("button", { name: COPY.goToAbout }).click();
  await expect(page.getByRole("heading", { name: COPY.aboutTitle })).toBeFocused();
  await page.getByRole("button", { name: COPY.backToScanner }).first().click();
  await expect(page.locator(".source-image")).toBeVisible();
  await expect(choices).toHaveCount(0);
});

test("returns from information pages to the active review", async ({ page }) => {
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles(fixture);
  const reviewHeading = page.getByRole("heading", { name: COPY.reviewHeading });
  await expect(reviewHeading).toBeVisible({ timeout: 15_000 });

  await page.getByRole("button", { name: COPY.navPrivacy }).click();
  await expect(
    page.getByRole("heading", { name: COPY.privacyTitle }),
  ).toBeVisible();
  await page.getByRole("button", { name: COPY.backToReview }).first().click();
  await expect(reviewHeading).toBeVisible();
  await expect(
    page.getByRole("button", { name: COPY.continueToLink }),
  ).toBeEnabled();

  await page.getByRole("button", { name: COPY.navAbout }).click();
  await expect(
    page.getByRole("heading", { name: COPY.aboutTitle }),
  ).toBeVisible();
  await page.getByRole("button", { name: COPY.backToReview }).first().click();
  await expect(reviewHeading).toBeVisible();
});

test("drops a result on a non-persisted pagehide", async ({ page }) => {
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles(fixture);
  await expect(
    page.getByRole("heading", { name: "Review before opening." }),
  ).toBeVisible({ timeout: 15_000 });

  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
  });
  await expect(
    page.getByRole("heading", { name: "Review before opening." }),
  ).toBeVisible();

  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: false }));
  });
  await expect(
    page.getByRole("heading", { name: COPY.primaryMessage }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Review before opening." }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.continueToLink })).toHaveCount(0);
});

test("scopes offline readiness to this browser tab and distinguishes an installed window", async ({ page }) => {
  await gotoControlled(page);
  const ready = page.locator(".offline-ready");
  await expect(ready).toBeVisible();
  await expect(ready).toHaveText("Ready offline in this tab.");
  await page.getByRole("button", { name: "About" }).click();
  await expect(page.locator(".install-card")).toContainText(/private browsing.*new tab/iu);

  // Standalone windows can use the same user agent as the browser.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "standalone", { value: true });
  });
  await page.goto("/");
  await expect(ready).toHaveText("Ready offline.", { timeout: 20_000 });
  await page.getByRole("button", { name: "About" }).click();
  await expect(page.locator(".install-card")).toContainText("Already installed");
  await expect(page.locator(".install-card")).not.toContainText("tab");
});

test("preserves a reviewed result across an unchanged-release re-gate", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText(COPY.readyOfflineHeading, { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await page.locator('input[type="file"]').setInputFiles(fixture);
  const continueButton = page.getByRole("button", { name: COPY.continueToLink });
  await expect(continueButton).toBeVisible({ timeout: 15_000 });
  await continueButton.click();
  await expect(page.getByRole("dialog", { name: "Open this link?" })).toBeVisible();

  await page.evaluate(() => {
    navigator.serviceWorker.dispatchEvent(new Event("controllerchange"));
  });
  await expect(page.getByRole("dialog", { name: "Open this link?" })).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: "Review before opening." }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Review before opening." }),
  ).toBeFocused();
  await expect(continueButton).toBeEnabled({ timeout: 20_000 });
});

test("accepts a photo returned during the foreground release check exactly once", async ({ page }) => {
  await gotoControlled(page);
  const photo = await readFile(fixture);
  await page.evaluate((bytes) => {
    const picker = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (picker === null) throw new Error("Missing photo picker");
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(bytes)], "photo.png", { type: "image/png" }));
    document.dispatchEvent(new Event("visibilitychange"));
    picker.files = transfer.files;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    if (picker.files.length !== 0) throw new Error("Photo picker was not cleared");
  }, Array.from(photo));
  await expect(page.getByRole("button", { name: COPY.continueToLink })).toBeEnabled();
  await page.getByRole("button", { name: COPY.scanAnother }).first().click();
  await expect(page.locator('input[type="file"]')).toBeEnabled();
});

test("drops an in-flight image decode when the update gate locks", async ({ page }) => {
  await gotoControlled(page);
  // A fast decoder can finish between the two reading-state assertions.
  // Hold its real reply until cancellation, then deliver it late.
  const reply = await page.evaluateHandle(() => {
    let hold!: (deliver: () => void) => void;
    const pending = new Promise<() => void>((resolve) => { hold = resolve; });
    const OriginalWorker = window.Worker;
    window.Worker = class extends OriginalWorker {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        const intercept = (event: MessageEvent): void => {
          if (event.data?.type !== "result") return;
          event.stopImmediatePropagation();
          this.removeEventListener("message", intercept);
          window.Worker = OriginalWorker;
          hold(() => { this.dispatchEvent(new MessageEvent("message", { data: event.data })); });
        };
        this.addEventListener("message", intercept);
      }
    };
    return { pending };
  });
  await page.locator('input[type="file"]').setInputFiles(multiFixture);
  const reading = page.getByRole("heading", { name: COPY.readingHeading });
  await expect(reading).toBeVisible();
  await expect(reading.locator("..")).toHaveAttribute("aria-busy", "true");

  await reply.evaluate(async ({ pending }) => {
    await pending;
    navigator.serviceWorker.dispatchEvent(new Event("controllerchange"));
  });

  await expect(page.getByRole("heading", { name: COPY.primaryMessage })).toBeVisible();
  await reply.evaluate(async ({ pending }) => {
    (await pending)();
    await new Promise(requestAnimationFrame);
  });
  await reply.dispose();
  await expect(page.getByRole("heading", { name: COPY.primaryMessage })).toBeVisible();
  await expect(page.getByRole("heading", { name: COPY.chooseCodeHeading })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: COPY.reviewHeading })).toHaveCount(0);
});

test("drops an in-flight camera start when the update gate locks", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        enumerateDevices: () => Promise.resolve([]),
        getUserMedia: () => new Promise<MediaStream>(() => undefined),
      },
    });
  });
  await gotoControlled(page);
  await page.getByRole("button", { name: "Scan with camera" }).click();
  await expect(page.getByRole("heading", { name: COPY.cameraHeading })).toBeVisible();
  await expect(page.locator(".scanner-panel")).toHaveAttribute("aria-busy", "true");

  await page.evaluate(() => {
    navigator.serviceWorker.dispatchEvent(new Event("controllerchange"));
  });

  await expect(page.getByRole("heading", { name: COPY.primaryMessage })).toBeVisible();
  await expect(page.getByRole("heading", { name: COPY.cameraHeading })).toHaveCount(0);
});

test("prevents dropped images from navigating away outside the scanner", async ({ page }) => {
  await gotoControlled(page);
  await page.getByRole("button", { name: "Privacy" }).click();
  await expect(page.getByRole("heading", { name: COPY.privacyTitle })).toBeVisible();

  const prevented = await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["image"], "example.png", { type: "image/png" }));
    const event = new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(prevented).toBe(true);
  await expect(page.getByRole("heading", { name: COPY.privacyTitle })).toBeVisible();
});

test("keeps information views in-memory and exposes privacy limits", async ({
  page,
  browserName,
}) => {
  await gotoControlled(page);
  const testing = revision === "0".repeat(40) ||
    releaseConstants.signing.minisignPublicKey.startsWith("<SET_") ||
    releaseConstants.production.dnsReleaseKeyOwner.startsWith("<SET_");
  if (testing) {
    await expect(page.getByText(COPY.developmentBuild)).toBeVisible();
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
  } else {
    await expect(page.locator("#build-notice")).toHaveCount(0);
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
  }
  await page.getByRole("button", { name: "Privacy" }).click();
  await expect(page.getByRole("button", { name: "Privacy" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByRole("button", { name: "About" })).not.toHaveAttribute(
    "aria-current",
  );
  await expect(page.getByRole("heading", { name: "What stays on your device" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "What stays on your device" })).toBeFocused();
  await expect(page.getByText("No destination lookup")).toBeVisible();
  await expect(page.getByRole("heading", { name: "App hosting traffic" })).toBeVisible();
  await expect(page.getByText(/hosting provider.*IP address/u)).toBeVisible();
  await expect(
    page.getByText(/qrwarden\.pages\.dev.*failed request to Cloudflare.*requested URL.*all eligible failures and no successful requests/u),
  ).toBeVisible();
  await page.getByRole("button", { name: "About" }).click();
  await expect(page.getByRole("button", { name: "Privacy" })).not.toHaveAttribute(
    "aria-current",
  );
  await expect(page.getByRole("button", { name: "About" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    page.getByRole("heading", { name: "How QRWarden works" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "How QRWarden works" }),
  ).toBeFocused();
  await expect(page).toHaveTitle(`About · ${COPY.brand}`);
  if (testing) await expect(page.getByText(COPY.developmentBuild)).toBeVisible();
  await expect(page.getByText(COPY.developmentInstall)).toHaveCount(testing ? 1 : 0);
  await expect(page.getByText(COPY.releaseVerification)).toBeVisible();
  await expect(page.getByText(COPY.aboutFormats, { exact: true })).toBeVisible();
  await expect(page.getByText(COPY.aboutPayments, { exact: true })).toBeVisible();
  await expect(page.getByText(COPY.aboutLanguage, { exact: true })).toBeVisible();
  await expect(page.getByText("QR Code is a registered trademark of DENSO WAVE INCORPORATED.", { exact: true }))
    .toBeVisible();
  await page.getByText("Technical and release details", { exact: true }).click();
  await expect(page.getByText("AGPL-3.0-or-later").first()).toBeVisible();
  await expect(page.getByText("MPL-2.0 · CC0-1.0 · Unicode-3.0", { exact: true })).toBeVisible();
  const expectedInstallCopy =
    browserName === "chromium"
      ? COPY.installTested
      : browserName === "webkit"
        ? COPY.installMac
        : COPY.installFirefoxWindows;
  await expect(page.getByText(expectedInstallCopy, { exact: true })).toBeVisible();
  await expect(page.locator(".source-repository bdi")).toHaveText(expectedSource);
  await expect(page.locator(".source-repository a")).toHaveAttribute("href", "/notices.txt");
  const data = JSON.parse(await readFile(new URL("../../release/data-status.json", import.meta.url), "utf8"));
  for (const [label, date] of [
    [COPY.aboutIanaSnapshotLabel, data.ianaSpecialPurpose.captured],
    [COPY.aboutSpecialUseSnapshotLabel, data.ianaSpecialUseDomains.captured],
    [COPY.aboutShortenerReviewLabel, data.linkShorteners.reviewed],
  ] as const) {
    const detail = page.locator(".about-grid > div")
      .filter({ has: page.getByText(label, { exact: true }) })
      .locator("dd");
    await expect(detail).toBeVisible();
    await expect(detail).toHaveText(date);
  }
  // The hostname and the public key can be approved independently.
  // Check each label against the reviewed input, including the full key file.
  const { production, signing } = releaseConstants;
  const fields = [
    [COPY.aboutFingerprintLabel, signing.sha256Fingerprint, "<SET_MINISIGN_KEY_FINGERPRINT>"],
    [COPY.aboutPublicKeyLabel, signing.minisignPublicKey, "<SET_MINISIGN_PUBLIC_KEY>"],
    [COPY.aboutDnsAnchorLabel, production.dnsReleaseKeyOwner, "<SET_DNS_RELEASE_KEY_OWNER>"],
  ] as const;
  for (const [label, value, pending] of fields) {
    const detail = page.locator(".about-grid > div")
      .filter({ has: page.getByText(label, { exact: true }) })
      .locator("dd");
    await expect(detail).toBeVisible();
    await expect(detail).toHaveJSProperty("textContent", value === pending ? COPY.notConfiguredValue : value);
  }
  await expect(page.locator("body")).not.toContainText("<SET_");

  await page.getByRole("button", { name: COPY.glossaryLink }).click();
  await expect(
    page.getByRole("heading", { name: COPY.glossaryTitle }),
  ).toBeVisible();
  await expect(page).toHaveTitle(`${COPY.titleGlossary} · ${COPY.brand}`);
  await page.getByRole("button", { name: COPY.backToAbout }).first().click();
  await expect(
    page.getByRole("heading", { name: "How QRWarden works" }),
  ).toBeVisible();
});

test("guides denied camera users and offers image recovery directly", async ({ page }) => {
  // A denied permission disposes the still-initializing decoder client; that
  // must never surface as an uncaught error or unhandled rejection.
  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        enumerateDevices: () => Promise.resolve([]),
        getUserMedia: () => Promise.reject(
          new DOMException("Camera denied", "NotAllowedError"),
        ),
      },
    });
  });

  await gotoControlled(page);
  await page.getByRole("button", { name: "Scan with camera" }).click();
  await expect(
    page.getByRole("heading", { name: COPY.cameraAccessHeading }),
  ).toBeVisible();
  await expect(
    page.getByText("Settings → Privacy & Security → Camera", { exact: false }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: COPY.retryCamera })).toBeEnabled();

  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: COPY.chooseImage }).click();
  await (await chooser).setFiles(fixture);
  await expect(
    page.getByRole("heading", { name: "Review before opening." }),
  ).toBeVisible({ timeout: 15_000 });
  expect(pageErrors).toEqual([]);
});

test("offers a real camera restart after background suspension", async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "The deterministic canvas-backed camera fixture is a Chromium contract.",
  );
  await page.addInitScript(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 480;
    const context = canvas.getContext("2d");
    context?.fillRect(0, 0, canvas.width, canvas.height);
    const state = { calls: 0, canvas };
    Object.assign(window, { __qrwardenFakeCamera: state });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        enumerateDevices: () => Promise.resolve([]),
        getUserMedia: () => {
          state.calls += 1;
          return Promise.resolve(canvas.captureStream(1));
        },
      },
    });
  });

  await gotoControlled(page);
  await page.getByRole("button", { name: "Scan with camera" }).click();
  await expect(page.getByRole("heading", { name: "Show one QR code" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Show one QR code" })).toBeFocused();
  await expect(page.locator(".camera-search-status")).toHaveText(
    new RegExp(`${COPY.startingCamera}|${COPY.lookingForCode}`, "u"),
  );
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { __qrwardenFakeCamera: { calls: number } })
      .__qrwardenFakeCamera.calls,
  )).toBe(1);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByRole("heading", { name: COPY.cameraPausedHeading })).toBeVisible();

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const resume = page.getByRole("button", { name: COPY.resumeScanning });
  await expect(resume).toBeEnabled();
  await resume.click();
  await expect(page.getByRole("heading", { name: "Show one QR code" })).toBeVisible();
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { __qrwardenFakeCamera: { calls: number } })
      .__qrwardenFakeCamera.calls,
  )).toBe(2);
});

async function supplyCameraChoices(page: Page, afterSwitch: "both" | "one" | "failed" | "unlabeled" = "both") {
  await page.addInitScript((result) => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 480;
    const context = canvas.getContext("2d");
    context?.fillRect(0, 0, canvas.width, canvas.height);
    const calls: string[] = [];
    let releaseConstraint: (() => void) | null = null;
    const devices: MediaDeviceInfo[] = [
      {
        deviceId: "front",
        groupId: "phone",
        kind: "videoinput",
        label: result === "unlabeled" ? "" : "Front camera",
        toJSON: () => ({}),
      },
      {
        deviceId: "rear",
        groupId: "phone",
        kind: "videoinput",
        label: result === "unlabeled" ? "" : "Rear camera",
        toJSON: () => ({}),
      },
    ];
    const streamFor = (deviceId: string): MediaStream => {
      const stream = canvas.captureStream(1);
      const track = stream.getVideoTracks()[0];
      if (track === undefined) throw new Error("Missing fixture video track");
      const getSettings = track.getSettings.bind(track);
      let zoom = 1;
      let torch = false;
      Object.defineProperty(track, "getSettings", {
        configurable: true,
        value: () => ({ ...getSettings(), deviceId, torch, zoom }),
      });
      Object.defineProperty(track, "getCapabilities", {
        configurable: true,
        value: () => ({ torch: true, zoom: { min: 1, max: 3, step: 1 } }),
      });
      Object.defineProperty(track, "applyConstraints", {
        configurable: true,
        value: (constraints: MediaTrackConstraints) => new Promise<void>((resolve) => {
          const advanced = constraints.advanced?.[0] as
            | (MediaTrackConstraintSet & { torch?: boolean; zoom?: number })
            | undefined;
          releaseConstraint = () => {
            if (typeof advanced?.zoom === "number") zoom = advanced.zoom;
            if (typeof advanced?.torch === "boolean") torch = advanced.torch;
            releaseConstraint = null;
            resolve();
          };
        }),
      });
      window.setTimeout(() => {
        context?.fillRect(0, 0, 1, 1);
        const requestFrame = (track as MediaStreamTrack & { requestFrame?: () => void })
          .requestFrame;
        requestFrame?.call(track);
      }, 0);
      return stream;
    };
    Object.assign(window, {
      __qrwardenCameraChoices: {
        calls,
        releaseConstraint: () => releaseConstraint?.(),
      },
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        enumerateDevices: async () => {
          if (calls.length < 2 || result === "both") return devices;
          await new Promise<void>((resolve) => {
            window.addEventListener("finish-enumeration", () => resolve(), { once: true });
          });
          if (result === "failed") throw new DOMException("Unavailable", "NotReadableError");
          if (result === "unlabeled") return devices;
          return devices.filter((device) => device.deviceId === calls.at(-1));
        },
        getUserMedia: (constraints: MediaStreamConstraints) => {
          let deviceId = result === "unlabeled" ? "front" : "rear";
          const video = constraints.video;
          if (typeof video === "object" && video !== null) {
            const requested = video.deviceId;
            if (
              typeof requested === "object" &&
              requested !== null &&
              !Array.isArray(requested)
            ) {
              const exact = requested.exact;
              if (typeof exact === "string") deviceId = exact;
            }
          }
          calls.push(deviceId);
          return Promise.resolve(streamFor(deviceId));
        },
      },
    });
  }, afterSwitch);
}

test("shows and switches from the camera that is actually active", async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "The deterministic canvas-backed camera fixture is a Chromium contract.",
  );
  await supplyCameraChoices(page);
  await gotoControlled(page);
  await page.getByRole("button", { name: "Scan with camera" }).click();
  const camera = page.getByRole("combobox", { name: "Camera", exact: true });
  await expect(camera).toBeEnabled();
  await expect(camera).toHaveCSS("font-size", "16px");
  await expect(camera).toHaveValue("rear");
  await expect(camera.locator("option:checked")).toHaveText("Rear camera");

  const zoom = page.getByRole("slider", { name: "Zoom" });
  const torch = page.getByRole("button", { name: "Flashlight" });
  await expect(page.locator(".camera-notice-region")).toHaveCount(1);
  await expect(page.locator(".camera-notice-region")).toBeEmpty();
  await expect(page.locator(".camera-control-label output")).toHaveAttribute(
    "aria-hidden",
    "true",
  );
  // An in-flight camera task must never disable the control that started it.
  // Disabling a focused element removes it from the tab order and blurs it,
  // which strands a keyboard or screen reader user mid-adjustment. The
  // controls stay enabled and keep focus; the pending work is announced on the
  // group and overlapping gestures are rejected without reaching the camera.
  await zoom.focus();
  await zoom.evaluate((input: HTMLInputElement) => {
    input.value = "2";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await expect(page.locator(".camera-controls")).toHaveAttribute("aria-busy", "true");
  await expect(camera).toBeEnabled();
  await expect(zoom).toBeEnabled();
  await expect(torch).toBeEnabled();
  await expect(zoom).toBeFocused();

  // A gesture arriving while the camera is still applying the previous one is
  // dropped rather than queued, and must not reach getUserMedia.
  await camera.selectOption("front");
  expect(await page.evaluate(() =>
    (window as unknown as { __qrwardenCameraChoices: { calls: string[] } })
      .__qrwardenCameraChoices.calls,
  )).toEqual(["rear"]);
  await expect(camera).toHaveValue("rear");

  await page.evaluate(() =>
    (window as unknown as {
      __qrwardenCameraChoices: { releaseConstraint: () => void };
    }).__qrwardenCameraChoices.releaseConstraint(),
  );
  await expect(page.locator(".camera-controls")).toHaveAttribute("aria-busy", "false");
  await expect(camera).toBeEnabled();
  await expect(zoom).toBeEnabled();
  await expect(torch).toBeEnabled();

  await camera.focus();
  await camera.selectOption("front");

  await expect(camera).toBeEnabled();
  await expect(camera).toHaveValue("front");
  await expect(camera).toBeFocused();
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as { __qrwardenCameraChoices: { calls: string[] } })
      .__qrwardenCameraChoices.calls,
  )).toEqual(["rear", "front"]);
});

test("keeps the second unlabeled camera numbered consistently while refreshing the picker", async ({
  page, browserName,
}) => {
  test.skip(browserName !== "chromium", "Uses the deterministic canvas-backed camera fixture.");
  await supplyCameraChoices(page, "unlabeled");
  await gotoControlled(page);
  await page.getByRole("button", { name: COPY.sourceCameraTitle }).press("Enter");
  const camera = page.getByRole("combobox", { name: COPY.cameraSelectLabel });
  const selected = camera.locator("option:checked");
  await expect(selected).toHaveAccessibleName("Camera 1");
  await camera.focus();
  await camera.selectOption({ label: "Camera 2" });
  await expect(camera).toHaveAttribute("aria-busy", "true");
  await expect(camera.locator("option")).toHaveCount(1);
  await expect(selected).toHaveAccessibleName("Camera 2");
  await page.evaluate(() => window.dispatchEvent(new Event("finish-enumeration")));
  await expect(camera.locator("option")).toHaveCount(2);
  await expect(selected).toHaveAccessibleName("Camera 2");
  await expect(camera).toHaveValue("rear");
  await expect(camera).toBeFocused();
  await page.getByRole("button", { name: COPY.cancel }).press("Enter");
});

for (const result of ["one", "failed"] as const) {
  test(`keeps keyboard focus when the camera picker disappears after switching (${result})`, async ({
    page, browserName,
  }) => {
    test.skip(browserName !== "chromium", "Uses the deterministic canvas-backed camera fixture.");
    await supplyCameraChoices(page, result);
    await gotoControlled(page);
    await page.getByRole("button", { name: COPY.sourceCameraTitle }).press("Enter");
    const camera = page.getByRole("combobox", { name: COPY.cameraSelectLabel });
    await camera.focus();
    await camera.selectOption("front");
    await expect(camera).toHaveAttribute("aria-busy", "true");
    await expect(camera).toHaveValue("front");
    await expect(camera).toBeFocused();
    const zoom = page.getByRole("slider", { name: COPY.zoomLabel });
    if (result === "one") await zoom.focus();
    await page.evaluate(() => window.dispatchEvent(new Event("finish-enumeration")));
    await expect(camera).toHaveCount(0);
    const heading = page.getByRole("heading", { name: COPY.cameraHeading });
    await expect(result === "one" ? zoom : heading).toBeFocused();
    await page.getByRole("button", { name: COPY.cancel }).press("Enter");
  });
}

test("keeps the decoded canary out of requests, resource hints and navigation during inspection", async ({
  page, context, browserName, baseURL,
}) => {
  if (!baseURL) throw new Error("Expected the local QRWarden test server");
  const origin = new URL(baseURL).origin;
  const marker = /(?:canary(?:\.|%2e)invalid|qrwarden-no-fetch|should-stay-local)/iu;
  const unexpected: string[] = [];
  const policies: string[] = [];
  let workerRequests = 0;
  // Page listeners miss service-worker requests and early popup traffic.
  // Observe the context without routing or modifying its requests.
  context.on("request", (request) => {
    const worker = request.serviceWorker() !== null;
    if (worker) workerRequests += 1;
    if (new URL(request.url()).origin !== origin ||
        !["GET", "HEAD"].includes(request.method()) ||
        marker.test(request.url()) || marker.test(JSON.stringify(request.headers())) ||
        marker.test(request.postData() ?? "")) {
      unexpected.push(`${worker ? "service-worker" : "context"}:${request.resourceType()}`);
    }
  });
  context.on("response", (response) => {
    if (response.url() === origin + "/" && response.request().resourceType() === "document") {
      policies.push(response.headers()["x-dns-prefetch-control"] ?? "missing");
    }
  });
  context.on("page", () => unexpected.push("new page"));
  page.on("websocket", () => unexpected.push("WebSocket"));

  await gotoControlled(page);
  await expect(page.getByText(COPY.readyOfflineHeading, { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  expect(policies).toContain("off");
  // Only Chromium identifies requests made by the installing service worker.
  if (browserName === "chromium") expect(workerRequests).toBeGreaterThan(0);
  page.on("framenavigated", () => unexpected.push("frame navigation"));
  await page.evaluate((markerSource) => {
    const violations: string[] = [];
    const liveAttributes = [
      "href", "xlink:href", "src", "action", "formaction", "poster", "data", "srcset",
      "style", "srcdoc", "imagesrcset", "ping", "attributionsrc", "background",
      "manifest", "content", "http-equiv", "rel",
    ];
    const payload = new RegExp(markerSource, "iu");
    window.addEventListener("securitypolicyviolation", (event) => {
      if (event.effectiveDirective === "connect-src" || payload.test(event.blockedURI)) {
        violations.push(`blocked-attempt:${event.effectiveDirective}`);
      }
    });
    const inspectElement = (element: Element): void => {
      for (const name of liveAttributes) {
        const value = element.getAttribute(name);
        if (value !== null && payload.test(value)) {
          violations.push(`payload-attribute:${element.tagName}:${name}`);
        }
      }
      // This includes speculative link hints, CSS imports and speculation
      // rules even when the browser suppresses the actual network operation.
      const tag = element.localName;
      if (["form", "iframe", "img", "image", "link", "object", "script", "source",
        "style", "embed", "base", "audio", "video", "track"].includes(tag) ||
        (tag === "meta" && element.getAttribute("http-equiv")?.toLowerCase() === "refresh")) {
        violations.push(`node:${tag}`);
      } else if (tag === "a" || tag === "area") {
        const href = element.getAttribute("href");
        if (href !== null && !href.startsWith("#")) {
          violations.push(`node:${tag}`);
        }
      }
    };
    const inspect = (node: Node): void => {
      if (!(node instanceof Element)) return;
      inspectElement(node);
      for (const descendant of node.querySelectorAll("*")) inspectElement(descendant);
    };
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") {
          const name = record.attributeName ?? "";
          if (liveAttributes.includes(name) && record.target instanceof Element) {
            // A value set and removed in the same task can survive only
            // in oldValue by the time this observer runs.
            if (payload.test(record.oldValue ?? "")) violations.push(`transient:${name}`);
            inspectElement(record.target);
          }
        }
        for (const node of record.addedNodes) inspect(node);
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeOldValue: true,
      childList: true,
      subtree: true,
    });
    Object.assign(window, { __qrwardenMutationViolations: violations });
  }, marker.source);
  await page.locator('input[type="file"]').setInputFiles(canaryFixture);
  await expect(page.getByText("canary.invalid", { exact: true }).first()).toBeVisible({
    timeout: 15_000,
  });
  await page.getByText(COPY.showField(COPY.originalAddress), { exact: true }).click();
  await expect(page.locator("#field-value-original")).toContainText("should-stay-local");
  await page.getByText(COPY.previewSummary, { exact: true }).click();
  const preview = page.getByRole("region", { name: COPY.summaryPreviewLabel });
  await expect(preview).toContainText("canary[.]invalid");
  await expect(preview).not.toContainText("should-stay-local");
  await page.getByRole("button", { name: COPY.continueToLink }).click();
  const dialog = page.getByRole("dialog", { name: COPY.confirmHeading });
  await expect(dialog.getByRole("region")).toContainText("should-stay-local");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator('a[href*="canary.invalid"]')).toHaveCount(0);
  const violations = await page.evaluate(async () => {
    // Let the final render, mutation deliveries and queued policy events
    // settle at a frame boundary without a fixed sleep.
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return (window as unknown as { __qrwardenMutationViolations: readonly string[] })
      .__qrwardenMutationViolations;
  });
  expect(violations).toEqual([]);
  expect(unexpected).toEqual([]);
  expect(page.url()).toBe(origin + "/");
});

test("enforces Trusted Types string sinks in Chromium", async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "Trusted Types enforcement is currently a Chromium browser contract.",
  );
  const response = await page.goto("/");
  expect(response?.headers()["content-security-policy"]).toContain(
    "require-trusted-types-for 'script'",
  );

  const assertion = await page.evaluate(() => {
    if ((window as Window & { trustedTypes?: unknown }).trustedTypes === undefined) {
      return { outcome: "unsupported", supported: false } as const;
    }
    const target = document.createElement("div");
    try {
      target.innerHTML = "<b>forbidden string sink</b>";
      return { outcome: "allowed", supported: true } as const;
    } catch {
      return { outcome: "blocked", supported: true } as const;
    }
  });
  expect(assertion).toEqual({ outcome: "blocked", supported: true });
});

test("labels code positions and discards the map and choices when hidden", async ({
  page,
}) => {
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles(multiFixture);
  await expect(page.getByRole("heading", { name: "Choose a code" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(
    page.getByRole("button", { name: /^Code 1 Web link left example\.com$/i }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^Code 2 Wi-Fi details right$/i }),
  ).toBeVisible();

  const map = page.locator(".selection-map");
  await expect(map.locator("polygon")).toHaveCount(2);
  await expect(map.locator(".marker-target")).toHaveCount(2);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await expect(
    page.getByRole("heading", {
      name: COPY.primaryMessage,
    }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Choose a code" })).toHaveCount(0);
  await expect(map).toHaveCount(0);
  await expect(page.locator(".selection-list")).toHaveCount(0);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator('input[type="file"]')).toBeEnabled();
  await expect(page.getByText(COPY.choiceClearedBody)).toBeVisible();
  await expect(page.getByRole("heading", { name: COPY.primaryMessage }))
    .toHaveAccessibleDescription(COPY.choiceClearedBody);
});

test("uses field-specific controls for sensitive multi-code contents", async ({ page }) => {
  await gotoControlled(page);
  const picker = page.locator('input[type="file"]');
  await expect(picker).toHaveAccessibleDescription(/25 MB.*16,777,216 pixels total.*8,192 pixels per side.*crop/iu);
  await expect(page.locator("#image-types")).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles(multiFixture);
  const wifiChoice = page.getByRole("button", {
    name: /^Code 2 Wi-Fi details right$/i,
  });
  await expect(wifiChoice).toBeVisible({ timeout: 15_000 });
  await wifiChoice.click();

  await expect(
    page.getByRole("heading", { name: COPY.kindLabels.wifi }),
  ).toBeFocused();
  await expect(page.locator(".result-status")).toHaveClass(/status-unavailable/u);
  const passwordRow = page.locator(".field-row").filter({ hasText: "Password" });
  const revealPassword = passwordRow.getByRole("button", { name: "Reveal password" });
  await expect(page.getByText(COPY.missedCodes)).toBeVisible();
  await expect(page.getByText(COPY.revealWarning)).toHaveCount(1);
  await expect(revealPassword).toHaveAccessibleDescription(COPY.revealWarning);
  await expect(revealPassword).toHaveAttribute("aria-expanded", "false");
  const controlledValue = await revealPassword.getAttribute("aria-controls");
  expect(controlledValue).toBeTruthy();
  await expect(passwordRow.locator(`#${controlledValue ?? "missing"}`)).toHaveText("••••••••");
  await expect(passwordRow.getByRole("button", { name: COPY.copyField("password") })).toHaveCount(0);

  await revealPassword.click();
  await expect(passwordRow.getByRole("button", { name: "Mask password" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(passwordRow.getByRole("button", { name: COPY.copyField("password") })).toBeVisible();
  await expect(passwordRow.locator("details")).toHaveCount(0);

  await passwordRow.getByRole("button", { name: "Mask password" }).click();
  await expect(passwordRow.getByRole("button", { name: "Reveal password" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(passwordRow.getByRole("button", { name: COPY.copyField("password") })).toHaveCount(0);
});

test("shows the domain above actions and identifies text before @", async ({ page }) => {
  await gotoControlled(page);
  const picker = page.locator('input[type="file"]');
  await picker.setInputFiles(new URL("../corpus/tenant.png", import.meta.url).pathname);
  await expect(page.locator("#result-title")).toHaveText(COPY.noReviewHeading);
  await expect(page.getByText(COPY.missedCodes)).toBeVisible();
  await expect(page.locator(".site-name")).toHaveText("fictional-team.pages.dev");
  await expect(page.locator(".destination-origin")).toHaveText("https://fictional-team.pages.dev");
  await expect(page.locator(".destination-card")).toContainText(COPY.redirectCaution);
  await expect(page.getByRole("button", { name: COPY.openLink })).toHaveCount(0);
  const review = page.getByRole("button", { name: COPY.continueToLink });
  await expect(review).toHaveAccessibleDescription(COPY.reviewNotice);
  const address = await page.locator(".destination-card").boundingBox();
  const action = await review.boundingBox();
  expect(address!.y + address!.height).toBeLessThanOrEqual(action!.y);
  await review.press("Enter");
  const dialog = page.getByRole("dialog", { name: COPY.confirmHeading });
  await expect(dialog.getByRole("region")).toHaveText("https://fictional-team.pages.dev/share?docs=HIDDEN");
  await expect(dialog.getByRole("button", { name: COPY.openLink })).toHaveClass(/secondary-button/u);
  await page.keyboard.press("Escape");
  await expect(review).toBeFocused();
  await page.getByRole("button", { name: COPY.scanAnother }).click();
  await picker.setInputFiles(new URL("../corpus/before-at.png", import.meta.url).pathname);
  await expect(page.getByText(COPY.userInfoBody)).toBeVisible();
  await expect(page.locator(".site-name")).toHaveText("books.example.org");
  await expect(page.locator(".site-facts bdi")).toHaveText("example.org");
  await expect(page.locator(".destination-origin")).toHaveText("https://books.example.org");
  await expect(page.locator(".destination-card")).not.toContainText("catalogue");
  await expect(page.locator(".destination-card")).toContainText(COPY.redirectCaution);
  await expect(page.getByRole("button", { name: COPY.openLink })).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.continueToLink })).toHaveCount(0);
});

test("reveals only the embedded host, omits it from the summary and masks it again", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => { document.body.dataset.copied = text; } },
    });
  });
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles(
    new URL("../corpus/contact-link.png", import.meta.url).pathname,
  );
  await page.setViewportSize({ width: 320, height: 568 });
  const reveal = page.getByRole("button", { name: COPY.revealEmbedded });
  await expect(reveal).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#result-title")).toHaveAccessibleDescription(/web address/i);
  const hosts = page.locator("#embedded-hosts bdi");
  await expect(hosts).toHaveCount(0);
  await reveal.click();
  await expect(hosts).toHaveText("www.example.org");
  await expect(page.locator("main a, #embedded-hosts button")).toHaveCount(0);
  await page.getByRole("button", { name: COPY.copyReportButton }).click();
  const copied = await page.locator("body").getAttribute("data-copied");
  expect(copied).toContain("Web address inside the code");
  expect(copied).not.toMatch(/example.org|DEMO|books/);
  await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event("controllerchange")));
  await expect(reveal).toBeEnabled();
  await expect(hosts).toHaveCount(0);
});

test("distinguishes QR Kanji from unmarked bytes and keeps an alternative masked", async ({ page }) => {
  await gotoControlled(page);
  const picker = page.locator('input[type="file"]');
  const alternative = page.locator("#field-value-possible-shift-jis");
  await picker.setInputFiles(new URL("../corpus/tokyo-kanji.png", import.meta.url).pathname);
  await page.getByText("Show text", { exact: true }).click();
  await expect(page.locator("details[open] bdi.field-value")).toHaveText("東京");
  await expect(alternative).toHaveCount(0);
  await page.getByRole("button", { name: COPY.scanAnother }).click();
  await picker.setInputFiles(new URL("../corpus/tokyo-byte.png", import.meta.url).pathname);
  const reveal = page.getByRole("button", { name: /^Reveal possible Japanese text/iu });
  await expect(reveal).toBeVisible();
  await expect(page.locator("main")).not.toContainText("東京");
  await reveal.click();
  await expect(alternative).toHaveText("東京");
  await expect(page.getByRole("button", { name: COPY.openLink })).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.continueToLink })).toHaveCount(0);
  await page.getByRole("button", { name: /^Mask possible Japanese text/iu }).click();
  await expect(page.locator("main")).not.toContainText("東京");
});

test("withholds copy on a partial address and shows the missing character count", async ({ page }) => {
  await gotoControlled(page);
  const longAddress = new URL("../corpus/long-address.png", import.meta.url).pathname;
  await page.locator('input[type="file"]').setInputFiles(longAddress);
  const row = page.locator(".field-row").filter({ hasText: "Original QR content" });
  await expect(row.getByText(COPY.partialField(132))).toBeVisible();
  await expect(row.getByRole("button", { name: /copy/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.copyReportButton })).toBeEnabled();
});

test("confirms copies beside the clicked button and re-announces repeats", async ({
  page,
}) => {
  // Deterministic clipboard sink: the broker's liveness guards are unit
  // tested; this flow exercises the on-screen confirmation and the
  // always-mounted announcement region.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.resolve() },
    });
  });
  await gotoControlled(page);

  const liveRegion = page.locator('main p.visually-hidden[role="status"]');
  await expect(liveRegion).toBeAttached();

  await page.locator('input[type="file"]').setInputFiles(fixture);
  await expect(
    page.getByRole("heading", { name: "Review before opening." }),
  ).toBeVisible({ timeout: 15_000 });

  const hostRow = page.locator(".field-row").filter({ hasText: "First site" });
  const copyHost = hostRow.getByRole("button", { name: COPY.copyField("first site") });
  await copyHost.click();
  await expect(hostRow.locator(".copy-feedback")).toHaveText(COPY.copied);
  await expect(liveRegion).toHaveText(COPY.copied);

  // A repeat copy of the same value must still mutate the live region's
  // subtree so assistive technology re-announces the identical message.
  await page.evaluate(() => {
    const region = document.querySelector('main p.visually-hidden[role="status"]');
    if (region === null) throw new Error("live region missing");
    const counter = { mutations: 0 };
    (window as Window & { __copyMutations?: { mutations: number } }).__copyMutations =
      counter;
    new MutationObserver(() => {
      counter.mutations += 1;
    }).observe(region, { childList: true, subtree: true, characterData: true });
  });
  await copyHost.click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as Window & { __copyMutations?: { mutations: number } })
            .__copyMutations?.mutations ?? 0,
      ),
    )
    .toBeGreaterThan(0);
  await expect(hostRow.locator(".copy-feedback")).toHaveText(COPY.copied);

  const portRow = page.locator(".field-row").filter({ hasText: "Port" });
  await portRow.getByRole("button", { name: COPY.copyField("port") }).click();
  await expect(portRow.locator(".copy-feedback")).toHaveText(COPY.copied);
  await expect(hostRow.locator(".copy-feedback")).toHaveCount(0);

  await page.getByRole("button", { name: COPY.copyReportButton }).click();
  await expect(page.locator(".copy-status")).toHaveText(COPY.summaryCopied);
  await expect(portRow.locator(".copy-feedback")).toHaveCount(0);
});

test("the chooser never receives or draws a photograph, even for one frame", async ({ page }) => {
  await watchSelectionTransfers(page);
  await gotoControlled(page);
  await page.evaluate(() => {
    const pixels = "canvas, video, img, image, picture, object, embed";
    new MutationObserver((changes) => {
      for (const change of changes) {
        for (const node of change.addedNodes) {
          if (node instanceof Element && (node.matches(pixels) || node.querySelector(pixels))) {
            document.body.dataset.raster = "yes";
          }
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.locator('input[type=file]').setInputFiles(multiFixture);
  const diagram = page.locator(".selection-diagram");
  await expect(diagram).toBeVisible();
  await expect(diagram).toHaveAttribute("viewBox", "0 0 678 343");
  await expect(page.locator("body")).toHaveAttribute("data-selections", "1");
  await expect(page.locator("body")).not.toHaveAttribute("data-unexpected-transfer", "yes");
  await expect(page.locator("body")).not.toHaveAttribute("data-raster", "yes");
  const outline = diagram.locator("polygon").first();
  await outline.hover({ position: { x: 12, y: 12 } });
  await expect(page.getByRole("button", { name: /^Code 1 / })).toHaveAttribute("data-highlighted", "true");
  await outline.click({ position: { x: 12, y: 12 } });
  await expect(page.locator(".site-name")).toHaveText("example.com");
  await expect(page.getByRole("button", { name: "Review link…" })).toBeVisible();
});

test("a screenshot of two private choices cannot be scanned back into their secrets", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoControlled(page);
  const input = page.locator("input[type=file]");
  await input.setInputFiles(new URL("./fixtures/two-private.png", import.meta.url).pathname);
  await expect(page.getByRole("button", { name: /Code 1.*Wi-Fi details.*left/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /Code 2.*Sign-in code setup.*right/i })).toBeVisible();
  const chooser = page.locator(".selection-layout");
  expect(await chooser.evaluate((el) => el.outerHTML)).not.toMatch(/DEMO-KEY|NorthTest|AAAAAAAAAAAAAAAA|otpauth:/);
  const screenshot = await page.screenshot({ fullPage: true });
  await page.getByRole("button", { name: "Cancel" }).click();
  await input.setInputFiles({ name: "chooser.png", mimeType: "image/png", buffer: screenshot });
  await expect(page.getByRole("heading", { name: "No QR code found." })).toBeFocused();
  await expect(chooser).toHaveCount(0);
});

test("renders a locked shell and bounds a pending service-worker lookup", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(Object.getPrototypeOf(navigator.serviceWorker), "getRegistration", {
      configurable: true,
      value: () => new Promise<ServiceWorkerRegistration | undefined>(() => undefined),
    });
  });

  await page.goto("/");

  await expect(
    page.getByRole("heading", { name: COPY.primaryMessage }),
  ).toBeVisible();
  await expect(page.getByText(COPY.preparingOfflineHeading, { exact: true })).toBeVisible();
  await expect(page.locator(".update-feedback-region[role='status']")).toHaveCount(1);
  await expect(page.locator(".version-lock-region[role='status']")).toHaveCount(1);
  await expect(page.locator(".version-lock-banner")).toContainText(
    COPY.checkingVersionHeading,
  );
  await expect(page.getByRole("button", { name: "Scan with camera" })).toBeDisabled();
  await expect(page.locator('input[type="file"]')).toBeDisabled();
  await expect(
    page.getByText(COPY.offlineIncompleteHeading, { exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Scan with camera" })).toBeEnabled();
  await expect(page.locator('input[type="file"]')).toBeEnabled();
  await expect(page.locator(".version-lock-region[role='status']")).toHaveCount(1);
  await expect(page.locator(".version-lock-banner")).toHaveCount(0);
});

test("keeps scanner controls usable when service-worker storage is blocked", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Object.getPrototypeOf(navigator.serviceWorker), "getRegistration", {
      configurable: true,
      value: () => Promise.reject(new DOMException("Storage blocked", "SecurityError")),
    });
  });

  await page.goto("/");

  await expect(page.getByText("Offline setup incomplete.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Scan with camera" })).toBeEnabled();
  await expect(page.locator('input[type="file"]')).toBeEnabled();
});

test("locks scanning and offers recovery when decoder worker construction is blocked", async ({
  context,
  page,
}) => {
  test.setTimeout(90_000);
  // Establish a controlled release before blocking Worker construction. A
  // first-install page is allowed to degrade to online-only mode while its
  // worker activates, which would test that fallback rather than the decoder
  // smoke gate this case is meant to exercise.
  await gotoControlled(page);
  const blockedPage = await context.newPage();
  await blockedPage.addInitScript(() => {
    Object.defineProperty(globalThis, "Worker", {
      configurable: true,
      value: function BlockedWorker(): never {
        throw new DOMException("Worker blocked", "SecurityError");
      },
    });
  });

  await blockedPage.goto("/");

  await expect(
    blockedPage.getByText(COPY.updateFailedHeading, { exact: true }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    blockedPage.getByRole("button", { name: "Scan with camera" }),
  ).toBeDisabled();
  await expect(blockedPage.locator('input[type="file"]')).toBeDisabled();
  await expect(
    blockedPage.getByRole("button", { name: COPY.reloadApp }),
  ).toBeVisible();
});

test("offers reload when a controlled release cannot be verified", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.serviceWorker, "controller", {
      configurable: true,
      value: {},
    });
    Object.defineProperty(Object.getPrototypeOf(navigator.serviceWorker), "getRegistration", {
      configurable: true,
      value: () => Promise.reject(new DOMException("Storage blocked", "SecurityError")),
    });
  });

  await page.goto("/");

  await expect(page.getByText(COPY.updateFailedHeading, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: COPY.reloadApp })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Scan with camera" })).toBeDisabled();
});

test("reports a blocked decoder worker instead of hanging", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Object.getPrototypeOf(navigator.serviceWorker), "getRegistration", {
      configurable: true,
      value: () => Promise.reject(new DOMException("Storage blocked", "SecurityError")),
    });
    Object.defineProperty(globalThis, "Worker", {
      configurable: true,
      value: function BlockedWorker(): never {
        throw new DOMException("Worker blocked", "SecurityError");
      },
    });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Scan with camera" }).click();

  await expect(
    page.getByRole("heading", { name: COPY.readerStoppedHeading }),
  ).toBeVisible();
});

test("serves the closed production response contract", async ({ page, request }) => {
  const root = await page.goto("/");
  expect(root?.status()).toBe(200);
  const headers = root?.headers() ?? {};
  expect(headers["content-security-policy"]).toContain("default-src 'none'");
  expect(headers["content-security-policy"]).toContain(
    "require-trusted-types-for 'script'",
  );
  expect(headers["permissions-policy"]).toBe(expectedPermissionsPolicy);
  const { version } = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
  expect(headers["x-qrwarden-release"]).toBe(`v${version}+${revision}`);

  const canonical = await request.get("/index.html", { maxRedirects: 0 });
  expect(canonical.status()).toBe(307);
  expect(canonical.headers().location).toBe("/");
  const queried = await request.get("/index.html?test=1", { maxRedirects: 0 });
  expect(queried.status()).toBe(307);
  expect(queried.headers().location).toBe("/?test=1");
  const fallback = await request.get("/404");
  expect(fallback.status()).toBe(200);
  expect(await fallback.text()).toContain("Page not found");
  expect(await fallback.text()).not.toContain("<script");
  for (const path of ["/not-in-contract", "/_headers", "/%5Fheaders", "/assets/gone-12345678.js"]) {
    const missing = await request.get(path);
    expect(missing.status()).toBe(404);
    expect(missing.headers()["cache-control"]).not.toContain("immutable");
    expect(missing.headers()["content-type"]).toContain("text/html");
    expect(await missing.text()).toEqual(await fallback.text());
  }
});

test("reaches a controlled offline-ready shell", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText(COPY.readyOfflineHeading, { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(
      () =>
        page
          .evaluate(() => navigator.serviceWorker.controller !== null)
          .catch(() => false),
      { timeout: 20_000 },
    )
    .toBe(true);
});

test("cold-launches the verified query-string shell while offline", async ({
  page,
  context,
  browserName,
  baseURL,
}) => {
  test.skip(
    browserName === "webkit",
    "Playwright WebKit cannot reliably emulate an offline navigation; physical Safari remains the release gate.",
  );
  await page.goto("/");
  await expect(page.getByText(COPY.readyOfflineHeading, { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(
      () =>
        page
          .evaluate(() => navigator.serviceWorker.controller !== null)
          .catch(() => false),
      { timeout: 20_000 },
    )
    .toBe(true);
  await page.close();
  await context.setOffline(true);
  const offlinePage = await context.newPage();
  if (baseURL === undefined) throw new TypeError("Browser base URL is required");
  const offlineUrl = new URL("/?utm_source=offline-regression", baseURL);
  await offlinePage.goto(offlineUrl.href);
  expect(new URL(offlinePage.url()).searchParams.get("utm_source")).toBe(
    "offline-regression",
  );
  await expect(
    offlinePage.getByRole("heading", {
      name: COPY.primaryMessage,
    }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    offlinePage.getByText(COPY.readyOfflineHeading, { exact: true }),
  ).toBeVisible();
});

test("the installed manifest offers local intake without an OS upload target", async ({ page }) => {
  await gotoControlled(page);
  // The document CSP intentionally forbids fetch. Check both the verified
  // offline copy in this fresh context and the production server response.
  const path = "/app.webmanifest";
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", path);
  const installed: unknown = await page.evaluate(async (href) => {
    const entry = await caches.match(href, { ignoreSearch: true });
    if (!entry?.ok) throw new Error("Missing installation manifest");
    return entry.json();
  }, path);
  const served = await page.request.get(path);
  expect(served.ok()).toBe(true);
  expect(installed).toEqual(await served.json());
  expect(installed).toMatchObject({ id: "/qrwarden", start_url: "/" });
  expect(installed).not.toHaveProperty("share_target");
  const artwork = await page.evaluate(async () => {
    const icon = new Image();
    icon.src = "/icons/maskable-512.png";
    await icon.decode();
    const canvas = document.createElement("canvas");
    canvas.width = icon.naturalWidth;
    canvas.height = icon.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(icon, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let transparent = 0;
    let outside = 0;
    let foreground = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] !== 255) transparent++;
      if (pixels[i] === 255 && pixels[i + 1] === 253 && pixels[i + 2] === 248) continue;
      foreground++;
      const x = (i / 4) % canvas.width;
      const y = Math.floor(i / 4 / canvas.width);
      if (Math.hypot(x + 0.5 - 256, y + 0.5 - 256) > 512 * 0.4) outside++;
    }
    return { width: canvas.width, height: canvas.height, foreground, transparent, outside };
  });
  expect(artwork).toMatchObject({ width: 512, height: 512, transparent: 0, outside: 0 });
  expect(artwork.foreground).toBeGreaterThan(10_000);
  await expect(page.locator('input[type=file]')).toHaveAttribute("accept", "image/jpeg,image/png,image/webp");
});

async function acceptExpectedShare(page: Page): Promise<void> {
  const prompt = page.getByRole("heading", { name: COPY.sharePromptHeading });
  await expect(prompt).toBeFocused({ timeout: 20_000 });
  await expect(prompt).toHaveAccessibleDescription(COPY.sharePromptBody);
  await expect(page.locator(".view-reading, .view-result")).toHaveCount(0);
  const accept = page.getByRole("button", { name: COPY.shareAccept });
  await accept.evaluate((button: HTMLButtonElement) => button.click());
  await expect(prompt).toBeVisible();
  await accept.click();
}

test("delivers an older installation’s intercepted share locally after confirmation", async ({
  baseURL,
  browserName,
  page,
}) => {
  test.skip(
    browserName === "webkit",
    "Web Share Target is a Chromium-family feature; WebKit exposes no share-target entry point and its service workers do not surface navigation POST bodies. The worker drops the request fail-safe there.",
  );
  if (baseURL === undefined) throw new TypeError("Browser base URL is required");
  await page.goto("/");
  await expect(page.getByText(COPY.readyOfflineHeading, { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);
  const bytes = await readFile(fixture);
  await submitShareTargetFile(page, baseURL, {
    base64: bytes.toString("base64"),
    name: "shared.png",
    type: "image/png",
  });

  await acceptExpectedShare(page);
  await expect(
    page.getByRole("heading", { name: COPY.reviewHeading }),
  ).toBeVisible({ timeout: 20_000 });
  const deliveredUrl = new URL(page.url());
  expect(deliveredUrl.pathname).toBe("/");
  expect(deliveredUrl.searchParams.has("share-pending")).toBe(false);
});

test("a form posted by another origin never starts a scan", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("Missing base URL");
  const sender = await serveInstallation(baseURL);
  try {
    await gotoControlled(page);
    expect(sender.origin).not.toBe(new URL(baseURL).origin);
    await submitShareTargetFile(page, baseURL, {
      name: "unexpected-private-name.png", type: "image/png", base64: (await readFile(fixture)).toString("base64"),
    }, sender.origin);
    await expect(page.getByRole("heading", { name: COPY.imageUnreadableHeading })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".view-reading, .view-result, .view-share")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("unexpected-private-name.png");
    await expect(page.locator("body")).not.toContainText("books.example.org");
  } finally {
    await sender.stop();
  }
});

test("discards an unexpected share without decoding it or showing its filename", async ({ page, browserName, baseURL }) => {
  test.skip(browserName === "webkit", "WebKit does not surface share navigation bodies.");
  if (!baseURL) throw new Error("Missing base URL");
  await gotoControlled(page);
  await submitShareTargetFile(page, baseURL, {
    base64: (await readFile(fixture)).toString("base64"), name: "private-share-name.png", type: "image/png",
  });
  await expect(page.getByRole("heading", { name: COPY.sharePromptHeading })).toBeVisible();
  await expect(page.locator("body")).not.toContainText("private-share-name");
  await page.getByRole("button", { name: COPY.shareDiscard }).click();
  await expect(page.getByRole("heading", { name: COPY.primaryMessage })).toBeFocused();
  await expect(page.locator(".view-reading, .view-result")).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".source-camera")).toBeEnabled();
  await expect(page.locator(".view-share, .view-reading, .view-result")).toHaveCount(0);
});

test("keeps a shared image buffered across a synchronous release re-gate", async ({
  page,
}) => {
  await gotoControlled(page);
  const bytes = await readFile(fixture);

  await page.evaluate(async (base64) => {
    const controller = navigator.serviceWorker.controller;
    if (controller === null) throw new Error("Missing controlled service worker");
    const release = await new Promise<string>((resolve, reject) => {
      const channel = new MessageChannel();
      const timeout = window.setTimeout(() => {
        channel.port1.close();
        reject(new Error("Worker-state query timed out"));
      }, 2_000);
      channel.port1.onmessage = (event: MessageEvent<unknown>) => {
        const data = event.data as { readonly releaseId?: unknown };
        window.clearTimeout(timeout);
        channel.port1.close();
        if (typeof data.releaseId !== "string") {
          reject(new Error("Worker-state response omitted the release"));
          return;
        }
        resolve(data.releaseId);
      };
      controller.postMessage({ type: "QUERY_WORKER_STATE" }, [channel.port2]);
    });

    const binary = atob(base64);
    const data = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      data[index] = binary.charCodeAt(index);
    }
    const shell = document.querySelector<HTMLElement>(".app-shell");
    if (shell === null) throw new Error("Missing app shell");
    const transitions = { reading: 0 };
    let wasReading = shell.classList.contains("view-reading");
    new MutationObserver(() => {
      const reading = shell.classList.contains("view-reading");
      if (reading && !wasReading) transitions.reading += 1;
      wasReading = reading;
    }).observe(shell, { attributes: true, attributeFilter: ["class"] });
    Object.assign(window, { __qrwardenShareTransitions: transitions });

    // Keep the file queued even if Preact flushes a pending startup effect
    // while rendering this delivery. Restore visibility after the render
    // microtask and re-check the release before the share effect runs.
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    try {
      navigator.serviceWorker.dispatchEvent(new MessageEvent("message", {
        data: {
          type: "SHARED_IMAGE",
          release,
          file: new File([data], "regate-race.png", { type: "image/png" }),
        },
      }));
      await Promise.resolve();
    } finally {
      Reflect.deleteProperty(document, "visibilityState");
    }
    if (
      document.visibilityState !== "visible" ||
      transitions.reading !== 0 ||
      !shell.classList.contains("view-home")
    ) {
      throw new Error("The share must still be queued when the release check starts");
    }
    navigator.serviceWorker.dispatchEvent(new Event("controllerchange"));
  }, bytes.toString("base64"));

  await acceptExpectedShare(page);
  await expect(
    page.getByRole("heading", { name: COPY.reviewHeading }),
  ).toBeVisible({ timeout: 20_000 });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __qrwardenShareTransitions: { readonly reading: number };
            }
          ).__qrwardenShareTransitions.reading,
      ),
    )
    .toBe(1);
});

test("defers a shared image received while hidden until visibility returns", async ({
  baseURL,
  browserName,
  page,
}) => {
  test.skip(
    browserName !== "chromium",
    "The hidden share-target delivery contract is exercised in Chromium, where Web Share Target is supported.",
  );
  if (baseURL === undefined) throw new TypeError("Browser base URL is required");
  await page.addInitScript(() => {
    if (!new URL(window.location.href).searchParams.has("share-pending")) return;
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    Object.assign(window, { __qrwardenSharedImageMessages: 0 });
    navigator.serviceWorker.addEventListener("message", (event) => {
      const data = event.data as { readonly type?: string };
      if (data?.type === "SHARED_IMAGE") {
        const state = window as unknown as {
          __qrwardenSharedImageMessages: number;
        };
        state.__qrwardenSharedImageMessages += 1;
      }
    });
  });
  await page.goto("/");
  await expect(page.getByText(COPY.readyOfflineHeading, { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);

  const bytes = await readFile(fixture);
  await submitShareTargetFile(page, baseURL, {
    base64: bytes.toString("base64"),
    name: "shared-hidden.png",
    type: "image/png",
  });

  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __qrwardenSharedImageMessages?: number;
            }
          ).__qrwardenSharedImageMessages ?? 0,
      ).catch(() => 0),
    )
    .toBe(1);
  await expect(
    page.getByRole("heading", { name: COPY.primaryMessage }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: COPY.reviewHeading }),
  ).toHaveCount(0);

  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await acceptExpectedShare(page);
  await expect(
    page.getByRole("heading", { name: COPY.reviewHeading }),
  ).toBeVisible({ timeout: 20_000 });
});

test("shows dedicated recovery copy for a rejected unsupported share", async ({
  baseURL,
  browserName,
  page,
}) => {
  test.skip(
    browserName !== "chromium",
    "The real unsupported-type share-target path is a Chromium Web Share Target contract.",
  );
  if (baseURL === undefined) throw new TypeError("Browser base URL is required");
  await page.goto("/");
  await expect(page.getByText(COPY.readyOfflineHeading, { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
    .toBe(true);

  await submitShareTargetFile(page, baseURL, {
    base64: btoa("not an image"),
    name: "shared.txt",
    type: "text/plain",
  });

  await expect(
    page.getByRole("heading", { name: COPY.unsupportedImageHeading }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    page.getByText(COPY.shareUnsupportedTypeBody, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: COPY.backToScanner }),
  ).toBeVisible();
  const [retry] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: COPY.chooseImage }).click(),
  ]);
  await retry.setFiles(new URL("../corpus/tenant.png", import.meta.url).pathname);
  await expect(page.locator(".site-name")).toHaveText("fictional-team.pages.dev");
});

test("shows dedicated recovery copy for a busy share admission", async ({
  page,
}) => {
  await page.goto("/?share-rejected=busy");

  await expect(
    page.getByRole("heading", { name: COPY.shareBusyHeading }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(COPY.shareBusyBody, { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: COPY.backToScanner }),
  ).toBeVisible();
  expect(new URL(page.url()).searchParams.has("share-rejected")).toBe(false);
  // The message appears before the first controller can claim the page.
  // That claim briefly disables the button, even between Playwright's
  // actionability check and the click. The ready strip is hidden on errors.
  await expect(page.locator(".offline-ready")).toBeAttached({ timeout: 25_000 });
  const [retry] = await Promise.all([
    page.waitForEvent("filechooser", { timeout: 10_000 }),
    page.getByRole("button", { name: COPY.chooseImage }).click(),
  ]);
  await retry.setFiles(new URL("../corpus/tenant.png", import.meta.url).pathname);
  await expect(page.locator(".site-name")).toHaveText("fictional-team.pages.dev");
});
