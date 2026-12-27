import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, expect, test } from "@playwright/test";

import { COPY } from "../../src/copy";
import { gotoControlled } from "./support";

const fixture = new URL("../corpus/canary-url.png", import.meta.url).pathname;
const canary = "canary.invalid";
const control = "qrwarden-control.invalid";
const scanAlias = "qrwarden-scan.localhost";
const controlAlias = "qrwarden-positive.localhost";

// NetLog records the rewritten host at the resolver boundary. Distinct
// loopback names preserve attribution, unlike mapping both to 127.0.0.1.
const rules = [
  `MAP ${canary} ${scanAlias}`,
  `MAP *.${canary} ${scanAlias}`,
  `MAP ${control} ${controlAlias}`,
  "EXCLUDE 127.0.0.1",
  "EXCLUDE localhost",
  "MAP * ~NOTFOUND",
].join(", ");

interface NetLog {
  readonly constants?: { readonly logEventTypes?: { readonly HOST_RESOLVER_MANAGER_REQUEST?: number } };
  readonly events?: readonly { readonly type: number; readonly params?: { readonly host?: unknown } }[];
}

function resolverEvidence(contents: string) {
  let log: NetLog;
  try {
    log = JSON.parse(contents) as NetLog;
  } catch {
    throw new Error("Chromium did not produce a complete NetLog");
  }
  const requestType = log.constants?.logEventTypes?.HOST_RESOLVER_MANAGER_REQUEST;
  if (!Number.isInteger(requestType) || !Array.isArray(log.events)) {
    throw new Error("Chromium NetLog has no recognizable resolver events");
  }
  let observedControl = false;
  let observedDestination = false;
  for (const event of log.events) {
    // A text search would match the test's own command line in the log.
    if (event.type !== requestType || typeof event.params?.host !== "string") continue;
    const value = event.params.host;
    const host = URL.parse(value.includes("://") ? value : `http://${value}`)?.hostname.replace(/\.$/u, "");
    if (host === controlAlias) observedControl = true;
    if (host === scanAlias || host === canary || host?.endsWith(`.${canary}`)) observedDestination = true;
  }
  return { observedControl, observedDestination };
}

test("does not ask Chromium's resolver for a decoded destination before Open", async ({
  browserName, baseURL,
}) => {
  test.skip(browserName !== "chromium", "The resolver check uses Chromium NetLog.");
  if (!baseURL || !/^http:\/\/127\.0\.0\.1:\d+$/u.test(baseURL)) {
    throw new Error("Resolver test requires the loopback QRWarden server");
  }

  // Use a fresh browser so NetLog never sees an existing profile or a
  // sibling test. Keep the default redaction and discard the log on failure too.
  const scratch = await mkdtemp(path.join(tmpdir(), "qrwarden-egress-"));
  const trace = path.join(scratch, "netlog.json");
  try {
    const browser = await chromium.launch({
      args: [
        "--disable-background-networking",
        "--no-proxy-server",
        `--host-resolver-rules=${rules}`,
        `--log-net-log=${trace}`,
      ],
    });
    try {
      const context = await browser.newContext({ baseURL, serviceWorkers: "allow" });
      const page = await context.newPage();
      await gotoControlled(page);
      await page.locator('input[type="file"]').setInputFiles(fixture);
      await expect(page.locator(".site-name")).toHaveText(canary, { timeout: 15_000 });
      await page.getByRole("button", { name: COPY.continueToLink }).click();
      const dialog = page.getByRole("dialog", { name: COPY.confirmHeading });
      await expect(dialog.getByRole("region", { name: COPY.confirmFullUrlLabel }))
        .toHaveText(`https://${canary}/qrwarden-no-fetch?token=should-stay-local`);

      // Keep the review open while a separate, uncached loopback request
      // traverses the same resolver. No route interception or mocked requests.
      const proof = await context.newPage();
      const url = new URL("/.well-known/security.txt", baseURL);
      url.hostname = control;
      const response = await proof.goto(url.href, { timeout: 10_000 });
      expect(response?.status()).toBe(200);
      expect((await response?.serverAddr())?.ipAddress).toBe("127.0.0.1");
      await context.close();
    } finally {
      // Chromium flushes the log on orderly process shutdown.
      await browser.close();
    }
    const evidence = resolverEvidence(await readFile(trace, "utf8"));
    expect(evidence.observedControl, "Missing positive resolver event").toBe(true);
    expect(evidence.observedDestination, "Decoded destination reached the resolver").toBe(false);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
