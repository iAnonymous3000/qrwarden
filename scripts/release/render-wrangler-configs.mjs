import { readFile, writeFile } from "node:fs/promises";
import process from "node:process";
import { isReleaseCommand } from "./release-contract.mjs";

import { validateReleaseConstants } from "./release-identity.mjs";

const PLACEHOLDER = /(?:<[^>]+>|CHANGE_ME|SET_[A-Z0-9_]+)/;

function requireLiteral(value, label) {
  if (typeof value !== "string" || value.length === 0 || PLACEHOLDER.test(value)) {
    throw new TypeError(`${label} must be a committed external literal`);
  }
  return value;
}

export function wranglerConfig(
  constants,
  baseline,
  previewUrls,
  attachDomain = true,
  includeAssets = true,
) {
  const domain = requireLiteral(
    constants.production?.canonicalDomain,
    "production.canonicalDomain",
  );
  const accountId = requireLiteral(constants.cloudflare?.accountId, "cloudflare.accountId");
  const workerName = requireLiteral(constants.product?.workerName, "product.workerName");
  const compatibilityDate = requireLiteral(
    baseline.compatibilityDate,
    "cloudflare-baseline.compatibilityDate",
  );

  return {
    $schema: "./node_modules/wrangler/config-schema.json",
    name: workerName,
    account_id: accountId,
    compatibility_date: compatibilityDate,
    compatibility_flags: [],
    workers_dev: false,
    preview_urls: previewUrls,
    ...(attachDomain ? { routes: [{ pattern: domain, custom_domain: true }] } : {}),
    ...(includeAssets
      ? {
          assets: {
            directory: "./dist",
            html_handling: "auto-trailing-slash",
            not_found_handling: "none",
            run_worker_first: false,
          },
        }
      : {}),
  };
}

export function renderWranglerConfig(
  constants,
  baseline,
  previewUrls,
  attachDomain = true,
  includeAssets = true,
) {
  return `${JSON.stringify(
    wranglerConfig(constants, baseline, previewUrls, attachDomain, includeAssets),
    null,
    2,
  )}\n`;
}

export function wranglerFiles(constants, baseline) {
  return new Map([
    ["wrangler.jsonc", renderWranglerConfig(constants, baseline, false)],
    // A first upload requires an existing Worker. Its initial deployment
    // must have neither a public route nor version URLs.
    ["wrangler.bootstrap.jsonc", renderWranglerConfig(constants, baseline, false, false)],
    ["wrangler.release.jsonc", renderWranglerConfig(constants, baseline, true)],
    ["wrangler.preview.jsonc", renderWranglerConfig(constants, baseline, true, false)],
    ["wrangler.triggers.production.jsonc", renderWranglerConfig(constants, baseline, false, true, false)],
    ["wrangler.triggers.release.jsonc", renderWranglerConfig(constants, baseline, true, true, false)],
    ["wrangler.triggers.preview.jsonc", renderWranglerConfig(constants, baseline, true, false, false)],
    ["wrangler.triggers.closed.jsonc", renderWranglerConfig(constants, baseline, false, false, false)],
  ]);
}

async function main() {
  const mode = process.argv[2];
  if (mode !== "--check" && mode !== "--write") {
    throw new TypeError("Usage: render-wrangler-configs.mjs --check|--write");
  }
  const constants = JSON.parse(
    await readFile(new URL("../../release/constants.json", import.meta.url), "utf8"),
  );
  const errors = validateReleaseConstants(constants, { development: true });
  if (errors.length) throw new TypeError(errors.join("\n"));
  const baseline = JSON.parse(
    await readFile(new URL("../../release/cloudflare-baseline.json", import.meta.url), "utf8"),
  );
  for (const [file, expected] of wranglerFiles(constants, baseline)) {
    const target = new URL("../../" + file, import.meta.url);
    if (mode === "--write") {
      await writeFile(target, expected);
      continue;
    }
    let actual;
    try {
      actual = await readFile(target, "utf8");
    } catch {
      throw new TypeError(`${target.pathname} is missing; render and commit it`);
    }
    if (actual !== expected) {
      throw new TypeError(`${target.pathname} does not match release constants`);
    }
  }
}

if (isReleaseCommand(import.meta)) await main();
