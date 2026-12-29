import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { COPY } from "../../src/copy";
import { gotoControlled } from "./support";

const multi = new URL("../corpus/multi-selection.png", import.meta.url).pathname;

test("a paste during a view change cannot replace the new view", async ({ page }) => {
  await gotoControlled(page);
  const accepted = await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>("nav button")!.click();
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(["a"], "ignored.txt", { type: "text/plain" }));
    const paste = new Event("paste", { cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: clipboardData });
    window.dispatchEvent(paste);
    return paste.defaultPrevented;
  });
  expect(accepted).toBe(false);
  await expect(page.getByRole("heading", { name: COPY.privacyTitle })).toBeFocused();
});

test("a drop owns its scan before the next paste handler can run", async ({ page }) => {
  await gotoControlled(page);
  const accepted = await page.evaluate((bytes) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([new Uint8Array(bytes)], "choices.png", { type: "image/png" }));
    const drop = new Event("drop", { cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: dataTransfer });
    window.dispatchEvent(drop);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(["a"], "ignored.txt", { type: "text/plain" }));
    const paste = new Event("paste", { cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: clipboardData });
    window.dispatchEvent(paste);
    return [drop.defaultPrevented, paste.defaultPrevented];
  }, [...await readFile(multi)]);
  expect(accepted).toEqual([true, false]);
  await expect(page.getByRole("heading", { name: COPY.chooseCodeHeading })).toBeVisible();
});

test("leaving a review remasks secrets without losing the review", async ({ page }) => {
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles(multi);
  await page.getByRole("button", { name: /code 2.*wi-fi/i }).click();
  const password = page.locator("#field-value-password");
  await page.getByRole("button", { name: "Reveal password" }).click();
  await expect(password).not.toHaveText("••••••••");
  await page.getByRole("button", { name: COPY.navPrivacy }).click();
  await page.getByRole("button", { name: COPY.backToReview }).first().click();
  await expect(password).toHaveText("••••••••");
  await expect(page.getByRole("button", { name: COPY.copyField("password") })).toHaveCount(0);
});

test("an outstanding file picker wins over paste, then cancel releases home", async ({ page }) => {
  await gotoControlled(page);
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator(".source-image").click(),
  ]);
  const paste = () => page.evaluate(() => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(["x"], "file.txt", { type: "text/plain" }));
    const event = new Event("paste", { cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: clipboardData });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(await paste()).toBe(false);
  // Playwright does not send the native HTML cancel event when a captured
  // chooser is abandoned. Deliver it explicitly on the same input.
  await chooser.element().dispatchEvent("cancel");
  expect(await paste()).toBe(true);
  await expect(page.getByRole("heading", { name: "Unsupported image type." })).toBeVisible();
  const [retry] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Choose an image" }).click(),
  ]);
  await retry.setFiles(multi);
  await expect(page.getByRole("heading", { name: "Choose a code." })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  const [again] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator(".source-image").click(),
  ]);
  await again.setFiles(multi);
  await expect(page.getByRole("heading", { name: "Choose a code." })).toBeVisible();
});

test("a tardy file change cannot claim a later visit to the scanner", async ({ page }) => {
  await gotoControlled(page);
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator(".source-image").click(),
  ]);
  await page.getByRole("button", { name: "Privacy" }).click();
  await page.getByRole("button", { name: "Back to scanner" }).first().click();
  await expect(page.locator(".view-home")).toBeVisible();
  const connected = await chooser.element().evaluate((input) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["stale"], "ignored.txt", { type: "text/plain" }));
    if (!(input instanceof HTMLInputElement)) throw new Error("Expected file input");
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return input.isConnected;
  });
  expect(connected).toBe(false);
  await expect(page.locator(".view-home")).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles(multi);
  await expect(page.getByRole("heading", { name: "Choose a code." })).toBeVisible();
});

test("only files highlight the scanner and dropping never navigates", async ({ page }) => {
  await gotoControlled(page);
  const drag = (kind: "text" | "file" | "drop" | "leave") => page.evaluate((operation) => {
    const transfer = new DataTransfer();
    if (operation === "text") transfer.setData("text/plain", "plain text");
    else transfer.items.add(new File(["data"], "photo.txt", { type: "text/plain" }));
    const type = operation === "drop" ? "drop" : operation === "leave" ? "dragleave" : "dragover";
    const event = new Event(type, { cancelable: true });
    Object.defineProperties(event, { dataTransfer: { value: transfer }, relatedTarget: { value: null } });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }, kind);
  const target = page.locator(".sources.drag-active");
  expect(await drag("text")).toBe(true);
  await expect(target).toHaveCount(0);
  expect(await drag("file")).toBe(true);
  await expect(target).toBeVisible();
  await drag("leave");
  await expect(target).toHaveCount(0);
  await drag("file");
  expect(await drag("drop")).toBe(true);
  await expect(page.getByRole("heading", { name: "Unsupported image type." })).toBeVisible();
  await page.getByRole("button", { name: "Try another code" }).click();
  await expect(page.locator(".sources")).toBeVisible();
  await expect(target).toHaveCount(0);
});

test("a dismissed leave dialog cannot abandon a choice or dismiss a later question", async ({ page }) => {
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles(multi);
  const choices = page.locator(".selection-option");
  await expect(choices).toHaveCount(2);
  const about = page.getByRole("button", { name: COPY.navAbout, exact: true });
  const dialog = page.getByRole("dialog", { name: COPY.leaveScanHeading });
  await about.click();
  await expect(dialog).toBeVisible();
  const retired = await dialog.evaluateHandle((element) => ({
    leave: element.querySelector<HTMLButtonElement>(".primary-button")!,
    stay: element.querySelector<HTMLButtonElement>(".secondary-button")!,
  }));
  await dialog.getByRole("button", { name: COPY.stayHere }).click();
  await expect(about).toBeFocused();
  await retired.evaluate(({ leave }) => leave.click());
  await expect(choices).toHaveCount(2);
  await about.press("Enter");
  await expect(dialog).toBeVisible();
  await retired.evaluate(({ stay, leave }) => { stay.click(); leave.click(); });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(about).toBeFocused();
  await expect(choices).toHaveCount(2);
  await retired.dispose();
});

test("retired controls cannot reveal or discard the next review", async ({ page }) => {
  await gotoControlled(page);
  const scan = async () => {
    await page.locator('input[type="file"]').setInputFiles(multi);
    await page.getByRole("button", { name: /code 2.*wi-fi/i }).click();
    await expect(page.locator("#field-value-password")).toHaveText("••••••••");
  };
  await scan();
  const retired = await page.evaluateHandle(() => ({
    reveal: document.querySelector<HTMLButtonElement>('[aria-controls="field-value-password"]')!,
    exit: document.querySelector<HTMLButtonElement>(".result-actions button")!,
  }));
  await page.getByRole("button", { name: "Scan again" }).click();
  await scan();
  // Exercise old handlers directly, as if an event were delivered late.
  // An identical field id is not evidence that it is the same scan.
  await retired.evaluate(({ reveal }) => reveal.click());
  await expect(page.getByRole("button", { name: "Reveal password" })).toBeVisible();
  await retired.evaluate(({ exit }) => exit.click());
  await expect(page.locator("#field-value-password")).toHaveText("••••••••");
  await retired.dispose();
});

test("a backgrounded page stays masked even if a reveal event arrives late", async ({ page }) => {
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles(multi);
  await page.getByRole("button", { name: /code 2.*wi-fi/i }).click();
  await page.getByRole("button", { name: "Reveal password" }).click();
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const password = page.locator("#field-value-password");
  await expect(password).toHaveText("••••••••");
  await page.getByRole("button", { name: "Reveal password" }).evaluate((el) => (el as HTMLButtonElement).click());
  await page.waitForFunction(() => document.readyState === "complete");
  await expect(password).toHaveText("••••••••");
});

test("a rejected retry returns keyboard focus to the new problem", async ({ page }) => {
  await gotoControlled(page);
  const picker = page.locator('input[type="file"]');
  await expect(picker).toHaveAccessibleName("Choose an image");
  await expect(picker).toHaveAccessibleDescription(/photo or screenshot.*JPEG, PNG or WebP/u);
  await picker.setInputFiles(new URL("../corpus/no-code.png", import.meta.url).pathname);
  await expect(page.getByRole("heading", { name: "No QR code found." })).toBeFocused();
  const choose = page.getByRole("button", { name: "Choose an image" });
  const [retry] = await Promise.all([page.waitForEvent("filechooser"), choose.press("Enter")]);
  await retry.setFiles({ name: "unsupported.txt", mimeType: "text/plain", buffer: Buffer.from("abc") });
  await expect(page.getByRole("heading", { name: "Unsupported image type." })).toBeFocused();
  const [next] = await Promise.all([page.waitForEvent("filechooser"), choose.press("Enter")]);
  await next.setFiles(multi);
  await expect(page.getByRole("heading", { name: "Choose a code." })).toBeFocused();
});

for (const gesture of ["paste", "drop"] as const) {
  test(`retry by ${gesture} wherever another image can be chosen`, async ({ page }) => {
    await gotoControlled(page);
    const send = (bytes: number[]) => page.evaluate(({ bytes, gesture }) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], "retry.png", { type: "image/png" }));
      const event = new Event(gesture, { cancelable: true });
      Object.defineProperty(event, gesture === "paste" ? "clipboardData" : "dataTransfer", { value: data });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    }, { bytes, gesture });

    const empty = await readFile(new URL("../corpus/no-code.png", import.meta.url));
    const next = await readFile(new URL("../corpus/before-at.png", import.meta.url));
    expect(await send([...empty])).toBe(true);
    await expect(page.getByRole("heading", { name: COPY.noQrHeading })).toBeFocused();
    await expect(page.getByRole("button", { name: COPY.chooseImage })).toBeEnabled();
    expect(await send([...next])).toBe(true);
    await expect(page.locator(".site-name")).toHaveText("books.example.org");

    // A new file does not displace a review. Still prevent drop navigation.
    expect(await send([...empty])).toBe(gesture === "drop");
    await expect(page.locator(".site-name")).toHaveText("books.example.org");
  });
}

test("a waking worker rechecks the same release without taking away the code choices", async ({ page }) => {
  await gotoControlled(page);
  await page.locator('input[type="file"]').setInputFiles(multi);
  const second = page.getByRole("button", { name: /code 2.*wi-fi/i });
  await expect(second).toBeEnabled();
  const locked = await page.evaluate(async () => {
    const source = navigator.serviceWorker.controller;
    if (!source) throw new Error("Missing worker");
    const release = await new Promise<string>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (event: MessageEvent<{ releaseId: string }>) => {
        channel.port1.close();
        resolve(event.data.releaseId);
      };
      source.postMessage({ type: "QUERY_WORKER_STATE" }, [channel.port2]);
    });
    // Simulate the notification, then exercise the real release check twice.
    const data = { type: "CACHE_VERIFICATION_COMPLETE", release };
    for (let i = 0; i < 2; i++) {
      navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { source, data }));
    }
    await Promise.resolve();
    return document.querySelector(".selection-option:disabled") !== null;
  });
  expect(locked).toBe(true);
  await expect(second).toBeEnabled();
  await second.click();
  await expect(page.locator("#field-value-password")).toHaveText("••••••••");
});

test("a foreground file choice wins over a delayed share and keeps the share pending", async ({ page }) => {
  await gotoControlled(page);
  await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator(".source-image").click(),
  ]);
  const file = async (name: string) => Array.from(
    await readFile(new URL(`../corpus/${name}.png`, import.meta.url)),
  );
  await page.evaluate(async ([shared, chosen]) => {
    const source = navigator.serviceWorker.controller;
    if (!source) throw new Error("Missing worker");
    const release = await new Promise<string>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (event: MessageEvent<{ releaseId: string }>) => {
        channel.port1.close();
        resolve(event.data.releaseId);
      };
      source.postMessage({ type: "QUERY_WORKER_STATE" }, [channel.port2]);
    });
    const photo = (bytes: number[]) => new File(
      [Uint8Array.from(bytes)], "photo.png", { type: "image/png" },
    );
    // A delayed delivery to an older installation while the OS picker owns
    // input. Simulate foregrounding before the native change is delivered.
    navigator.serviceWorker.dispatchEvent(new MessageEvent("message", {
      source, data: { type: "SHARED_IMAGE", file: photo(shared), release },
    }));
    await Promise.resolve();
    document.dispatchEvent(new Event("visibilitychange"));
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const transfer = new DataTransfer();
    transfer.items.add(photo(chosen));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, [await file("tenant"), await file("before-at")] as const);
  await expect(page.locator(".site-name")).toHaveText("books.example.org");
  await expect(page.getByRole("button", { name: "Open link" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.continueToLink })).toHaveCount(0);
  await page.getByRole("button", { name: "Scan again" }).click();
  await expect(page.getByRole("heading", { name: COPY.sharePromptHeading })).toBeFocused();
  await page.getByRole("button", { name: COPY.shareAccept }).click();
  await expect(page.locator(".site-name")).toHaveText("fictional-team.pages.dev");
  await expect(page.getByRole("button", { name: COPY.openLink })).toHaveCount(0);
  await expect(page.getByRole("button", { name: COPY.continueToLink })).toBeEnabled();
  await page.getByRole("button", { name: "Scan again" }).click();
  await expect(page.locator(".source-image")).toBeVisible();
});
