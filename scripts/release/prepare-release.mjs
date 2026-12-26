import { lstat, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { extractVersionChangelog } from "./generate-version-changelog.mjs";
import { assertReleaseVersion } from "./release-contract.mjs";
import {
  DEVELOPMENT_KEY_FILE, KEY_FILE, PENDING_KEY, releaseKeyOwner, signingFromPublicKey, validateReleaseConstants,
} from "./release-identity.mjs";
import { wranglerFiles } from "./render-wrangler-configs.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const usage = "npm run release:prepare -- [--domain HOST] [--maintainers FILE.json] [--public-key FILE.pub] [--date YYYY-MM-DD] [--write]";

export function datedChangelog(text, version, date) {
  assertReleaseVersion(version);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Use YYYY-MM-DD for the approved release date");
  const title = "## [" + version + "] - ";
  const pending = title + "Unreleased";
  const dated = title + date;
  const next = text.split("\n").map((line) => line === pending ? dated : line).join("\n");
  const section = extractVersionChangelog(next, version);
  if (!section.startsWith(dated + "\n")) throw new Error("Refusing to change an existing release date");
  return next;
}

async function readTarget(filename) {
  try {
    if (!(await lstat(filename)).isFile()) throw new Error("Expected a regular file at " + filename);
    return await readFile(filename, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function readRoster(filename) {
  const text = await readFile(filename, "utf8");
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Provide a JSON array of public maintainer names and emails");
  }
}

// Only plan the supplied groups. The owner may choose a hostname, assemble the
// public roster and arrange the offline ceremony on different days.
export async function prepareRelease(directory, options) {
  const read = (file) => readFile(path.join(directory, file), "utf8");
  const constants = JSON.parse(await read("release/constants.json"));
  const planned = new Map();
  const currentProduction = constants.production;
  const originalOutputs = new Map();

  if (options.domain !== undefined) {
    constants.production = {
      canonicalDomain: options.domain,
      dnsReleaseKeyOwner: releaseKeyOwner(options.domain),
    };
  }
  if (options.maintainers !== undefined) {
    constants.maintainers = await readRoster(options.maintainers);
  }
  if (options["public-key"] !== undefined) {
    const file = options["public-key"];
    if (!file.endsWith(".pub")) throw new Error("Only a public .pub file can be imported");
    const text = (await readFile(file, "utf8")).replaceAll("\r\n", "\n");
    const signing = signingFromPublicKey(text);
    if (constants.signing?.minisignPublicKey !== PENDING_KEY &&
        signingFromPublicKey(constants.signing?.minisignPublicKey).sha256Fingerprint !== signing.sha256Fingerprint) {
      throw new Error("Refusing to replace a configured key. Rotation requires a separate review.");
    }
    originalOutputs.set(KEY_FILE, constants.signing.minisignPublicKey === PENDING_KEY
      ? DEVELOPMENT_KEY_FILE
      : signingFromPublicKey(constants.signing.minisignPublicKey).minisignPublicKey);
    constants.signing = signing;
    planned.set(KEY_FILE, signing.minisignPublicKey);
  }
  const errors = validateReleaseConstants(constants, {
    development: true,
    pendingRoster: options.maintainers === undefined,
  });
  if (errors.length) throw new Error(errors.join("\n"));
  if (options.domain !== undefined) {
    const baseline = JSON.parse(await read("release/cloudflare-baseline.json"));
    if (currentProduction?.canonicalDomain && !currentProduction.canonicalDomain.startsWith("<")) {
      for (const [file, contents] of wranglerFiles({ ...constants, production: currentProduction }, baseline)) {
        originalOutputs.set(file, contents);
      }
    }
    for (const [file, contents] of wranglerFiles(constants, baseline)) planned.set(file, contents);
  }
  if (options.date !== undefined) {
    const version = JSON.parse(await read("package.json")).version;
    planned.set("CHANGELOG.md", datedChangelog(await read("CHANGELOG.md"), version, options.date));
  }
  if (options.domain !== undefined || options.maintainers !== undefined || options["public-key"] !== undefined) {
    planned.set("release/constants.json", JSON.stringify(constants, null, 2) + "\n");
  }

  const changes = new Map();
  for (const [file, next] of planned) {
    const target = path.join(directory, file);
    if (!(await lstat(path.dirname(target))).isDirectory()) throw new Error("Expected a directory for " + file);
    const previous = await readTarget(target);
    if (next === previous) continue;
    if ((file === KEY_FILE || file.startsWith("wrangler.")) &&
        previous !== null && previous !== originalOutputs.get(file)) {
      throw new Error("Review local changes before replacing " + file);
    }
    changes.set(file, next);
  }
  if (options.write && changes.size) {
    // Finish validation and stage all bytes before replacing any reviewed file.
    const staging = await mkdtemp(path.join(directory, ".release-prepare-"));
    try {
      for (const [file, next] of changes) {
        await writeFile(path.join(staging, path.basename(file)), next, { flag: "wx" });
      }
      for (const file of changes.keys()) {
        await rename(path.join(staging, path.basename(file)), path.join(directory, file));
      }
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  return { files: [...changes.keys()], constants };
}

async function main() {
  const { values, tokens } = parseArgs({
    options: {
      domain: { type: "string" }, maintainers: { type: "string" }, "public-key": { type: "string" },
      date: { type: "string" }, write: { type: "boolean" }, help: { type: "boolean" },
    },
    tokens: true,
  });
  if (values.help) {
    process.stdout.write(usage + "\nThe default is a read-only preview. Use only approved public inputs.\n");
    return;
  }
  if (!tokens.some((token) => token.kind === "option" && token.name !== "write") ||
      new Set(tokens.map((t) => t.name)).size !== tokens.length) throw new Error(usage);
  const { files, constants } = await prepareRelease(root, values);
  process.stdout.write(values.write ? "Updated local files\n" : "Preview only. No files changed.\n");
  process.stdout.write(files.length ? files.map((file) => "  " + file + "\n").join("") : "  Already current\n");
  if (values.maintainers) process.stdout.write("Public maintainers  " + constants.maintainers.length + "\n");
  if (values.date) process.stdout.write("Changelog date  " + values.date + "\n");
  if (values.domain || values["public-key"]) {
    const { dnsReleaseKeyOwner } = constants.production;
    const { sha256Fingerprint } = constants.signing;
    if (values["public-key"]) process.stdout.write("Public key SHA-256  " + sha256Fingerprint + "\n");
    if (values.domain) process.stdout.write("DNS owner  " + dnsReleaseKeyOwner + "\n");
    if (!dnsReleaseKeyOwner.startsWith("<") && !sha256Fingerprint.startsWith("<")) {
      process.stdout.write("Proposed DNS record (no DNS change made)\n" + dnsReleaseKeyOwner + " TXT " + sha256Fingerprint + "\n");
    }
  }
  process.stdout.write("No signing or deployment. Run npm run release:status for outstanding checks.\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write("release preparation: " + error.message + "\n");
    process.exitCode = 1;
  });
}
