import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { COPY } from "../../src/copy";
import { gotoControlled } from "./support";

// Synthetic inputs and regeneration settings are documented in fixtures/structured.
const cases = [
  ["dpp", "Device setup (DPP)", "dpp-payload",
    "DPP:C:81/1,115/36;M:020000000001;I:Demo;K:MDkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDIgACPtAmo4DIr+CJgzQRGFcyFeUI6k6LhBDOFvLpb/TkVKI=;;"],
  ["vcard", "Contact", "original",
    "BEGIN:VCARD\r\nVERSION:2.1\r\nN:Example;Avery;;;\r\nEND:VCARD\r\n"],
  ["phone", "Possible phone number", "text", "tel:202-555-0123"],
  ["sms", "Possible message", "text", "sms:202-555-0123?body=CANARY"],
  ["map", "Possible map search", "text", "geo:37.7,-122.4?q=CANARY%20Place&z=10"],
  ["padded", "Possible sign-in code setup", "text", "otpauth://totp/Demo?secret=MZXW6%3D%3D%3D"],
  ["export", "Possible authenticator export", "text",
    "otpauth-migration://offline?data=CiYKFDAxMjM0NTY3ODlhYmNkZWZnaGlqEgREZW1vGgJRQSABKAEwAhABGAEgACgB"],
] as const;
const privateValues = /020000000001|MDkwEw|Avery|202-555|CANARY|37\.7|MZXW6|CiYKFD/u;

test("structured QR images preserve masked, inspect-only contents across encoders", async ({ page }) => {
  await gotoControlled(page);
  const picker = page.locator('input[type="file"]');
  const result = page.locator(".result-layout");
  for (const encoder of ["segno", "bwip"]) {
    for (const [name, title, id, source] of cases) {
      await test.step(`${encoder} ${name}`, async () => {
        const image = new URL(`./fixtures/structured/${encoder}-${name}.png`, import.meta.url);
        await expect(picker).toBeEnabled();
        await picker.setInputFiles(fileURLToPath(image));
        await expect(result.locator("#result-title")).toHaveText(title, { timeout: 15_000 });
        await expect(result).not.toContainText(privateValues);
        const value = result.locator(`#field-value-${id}`);
        await expect(value).toHaveText("••••••••");
        await result.locator(`button[aria-controls="field-value-${id}"]`).click();
        await expect(value).toHaveText(source.replaceAll("\r\n", "[U+000D][U+000A]"));
        await expect(result.locator("a[href], .result-actions button")).toHaveText([COPY.scanAnother]);
        await result.getByText(COPY.previewSummary, { exact: true }).click();
        const summary = result.getByRole("region", { name: COPY.summaryPreviewLabel });
        await expect(summary).toContainText(title);
        await expect(summary).not.toContainText(privateValues);
        await result.getByRole("button", { name: COPY.scanAnother }).click();
      });
    }
  }
});
