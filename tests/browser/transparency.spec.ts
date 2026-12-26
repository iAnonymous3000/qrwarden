import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

import { gotoControlled } from "./support";

// Identical content and mask. Only the foreground differs. Recreate with
// qrencode -s 7 -l L -m 4 --foreground=000000ff --background=ffffff00 \
//   -o transparent-dark.png 'https://example.com/'
// Use ffffffff for the light symbol.
for (const ink of ["dark", "light"]) {
  test(`reads a transparent PNG with ${ink} modules`, async ({ page }) => {
    const image = new URL(`../corpus/transparent-${ink}.png`, import.meta.url);
    await gotoControlled(page);
    await page.locator('input[type="file"]').setInputFiles(fileURLToPath(image));
    await expect(page.locator(".destination-origin")).toHaveText("https://example.com", {
      timeout: 15_000,
    });
    await expect(page.locator("#field-value-registrable-domain")).toHaveText("example.com");
  });
}
