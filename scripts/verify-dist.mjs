import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { hasDevelopmentIdentity } from "../src/app/deployment.ts";
import { publicUrl } from "./release/generate-dist-files-manifest.mjs";
import { runtimeNotices } from "./release/generate-license-report.mjs";
import {
  assertExactCspForPath,
  documentPolicyMeta,
  expectedHeadersForPath,
  PAGES_ORIGIN,
  parseHeaderRules,
  REPORTING_HEADER_NAMES,
} from "./release/header-rules.mjs";

const dist = path.resolve("dist");
const contract = JSON.parse(
  await readFile(path.resolve("release/artifact-contract.json"), "utf8"),
);
const rules = contract.entries
  .filter((entry) => entry.kind === "dist" || entry.kind === "dist-control")
  .map((entry) => ({ ...entry, pattern: new RegExp(entry.sourcePattern) }));
const files = [];

async function walk(directory, prefix = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((left, right) =>
    Buffer.from(left.name).compare(Buffer.from(right.name)),
  );
  for (const entry of entries) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(absolute, relative);
    else if (entry.isFile()) files.push(relative);
    else throw new Error(`non-regular dist entry: ${relative}`);
  }
}
await walk(dist);

for (const file of files) {
  const matches = rules.filter((rule) => rule.pattern.test(file));
  if (matches.length !== 1) {
    throw new Error(
      `${file} maps to ${matches.length} artifact-contract classes (expected exactly one)`,
    );
  }
}
for (const required of rules) {
  if (!files.some((file) => required.pattern.test(file))) {
    throw new Error(`missing required dist class: ${required.id}`);
  }
}
if (files.filter((file) => file.endsWith(".html")).sort().join(",") !== "404.html,index.html") {
  throw new Error("production dist must contain exactly index.html and 404.html as HTML files");
}
for (const fixed of [
  "index.html",
  "decoder-worker.js",
  "sw.js",
  "app.webmanifest",
  "_headers",
]) {
  if (!(await stat(path.join(dist, fixed)).catch(() => null))?.isFile()) {
    throw new Error(`missing fixed dist file: ${fixed}`);
  }
}

const html = await readFile(path.join(dist, "index.html"), "utf8");
if (!html.includes(`<head>\n    ${documentPolicyMeta(contract.cspClasses)}`)) {
  throw new Error("generated document must start its head with the fallback CSP");
}
// This page also appears at arbitrary paths, where a host might provide
// no document headers. Pin the reviewed, script-free bytes, including its
// deny-all meta policy and lone root link. Re-review on any copy change.
const notFound = await readFile(path.join(dist, "404.html"));
if (createHash("sha256").update(notFound).digest("hex") !==
    "9bad4b23dcd4b42b40d931edb2fddf3afade6a3189e2474e1f4045464d10d968") {
  throw new Error("404.html differs from the reviewed inert error document");
}
// Each reviewed shell varies only by the two Vite fingerprints. Match their tags against
// actual emitted files and pin everything else, including the insertion
// point. This avoids having to recognize every HTML spelling of a script,
// inline handler, style or speculative resource hint.
const modules = files.filter((file) => /^assets\/app-[A-Za-z0-9_-]{8}\.js$/u.test(file));
const styles = files.filter((file) => /^assets\/app-[A-Za-z0-9_-]{8}\.css$/u.test(file));
if (modules.length !== 1 || styles.length !== 1) {
  throw new Error("expected exactly one application module and stylesheet");
}
const entryTags = [
  `<script type="module" crossorigin src="/${modules[0]}"></script>`,
  `<link rel="stylesheet" crossorigin href="/${styles[0]}">`,
].join("\n    ");
const shell = html.split(entryTags);

const headers = await readFile(path.join(dist, "_headers"), "utf8");
const parsedHeaderRules = parseHeaderRules(headers);
if (expectedHeadersForPath(parsedHeaderRules, "/", PAGES_ORIGIN).get("x-robots-tag") !== "noindex") {
  throw new Error("the unsigned Pages host must retain its noindex rule");
}
for (const { pattern, headers: entries } of parsedHeaderRules) {
  if (entries.some(([name, value]) =>
    name === "content-type" || (name === "cache-control" && value !== contract.cacheClasses.revalidate)
  ) && (pattern.includes("*") || !files.includes(pattern.slice(1)))) {
    throw new Error(`asset-specific headers must name an emitted file: ${pattern}`);
  }
}
const catchAllRules = parsedHeaderRules.filter((rule) => rule.pattern === "/*");
if (catchAllRules.length !== 1) {
  throw new Error("production headers must contain exactly one catch-all rule");
}
for (const name of REPORTING_HEADER_NAMES) {
  if (!catchAllRules[0].detachments.includes(name)) {
    throw new Error(`catch-all rule must detach reporting header: ${name}`);
  }
}
// A whole-file substring test accepted these headers anywhere in _headers,
// including scoped to a path that no request reaches, which would leave every
// real route unprotected while the check still passed. Require them on the
// catch-all rule, which is what actually covers every route.
const catchAllHeaderNames = new Map(catchAllRules[0].headers);
const sourceRoot = path.resolve(import.meta.dirname, "..");
const { version } = JSON.parse(await readFile(path.join(sourceRoot, "package.json"), "utf8"));
const marker = catchAllHeaderNames.get("x-qrwarden-release");
const revision = marker?.split("+")[1];
if (!/^[0-9a-f]{40}$/u.test(revision ?? "") || marker !== `v${version}+${revision}` ||
    (process.env.QRWARDEN_COMMIT && process.env.QRWARDEN_COMMIT !== revision)) {
  throw new Error("common release marker differs from the application version or build revision");
}
const { signing, production } = JSON.parse(await readFile(path.join(sourceRoot, "release/constants.json"), "utf8"));
const shellDigest = hasDevelopmentIdentity(marker, signing.minisignPublicKey, production.dnsReleaseKeyOwner)
  ? "e1cc1a8ac36f854eb0fb6e93b7566e31fbf497f1a854e099b4419bc63fff6fe8"
  : "0f0cd2a765636982788d8a40bcac18b4cbfe215ddb247fa641215b1e6df215ec";
if (shell.length !== 2 || createHash("sha256").update(shell.join("\0")).digest("hex") !== shellDigest) {
  throw new Error("index.html differs from the reviewed application document");
}
const notices = await readFile(path.join(dist, "notices.txt"));
if (!notices.equals(Buffer.from(await runtimeNotices(sourceRoot, revision)))) {
  throw new Error("runtime notices differ from the locked licenses, source revision or reviewed data");
}
for (const expected of [
  "Referrer-Policy: no-referrer",
  "X-Content-Type-Options: nosniff",
  "X-Frame-Options: DENY",
  "X-DNS-Prefetch-Control: off",
  "Strict-Transport-Security: max-age=31536000; includeSubDomains; preload",
  "Cross-Origin-Opener-Policy: same-origin",
  "Cross-Origin-Resource-Policy: same-origin",
]) {
  const separator = expected.indexOf(":");
  const name = expected.slice(0, separator);
  const value = expected.slice(separator + 2);
  if (catchAllHeaderNames.get(name.toLowerCase()) !== value) {
    throw new Error(`catch-all rule must set common production header: ${expected}`);
  }
}
for (const file of files) {
  const rule = rules.find((candidate) => candidate.pattern.test(file));
  if (rule === undefined) throw new Error(`${file} lacks an artifact-contract class`);
  const pathname = publicUrl(file, rule.canonicalUrlRule);
  if (pathname === null) continue;
  const effective = expectedHeadersForPath(parsedHeaderRules, pathname);
  if (effective.get("cache-control") !== contract.cacheClasses[rule.cacheClass]) {
    throw new Error(`cache policy does not match the contract for ${pathname}`);
  }
  if ((file.endsWith(".js") || file === "notices.txt") && effective.get("content-type") !== rule.mediaType) {
    throw new Error(`media type does not match the contract for ${pathname}`);
  }
  assertExactCspForPath({
    headers: effective,
    pathname,
    cspClasses: contract.cspClasses,
    cspClass: rule.cspClass,
  });
}
for (const pathname of ["/index.html", "/404.html"]) {
  assertExactCspForPath({
    headers: expectedHeadersForPath(parsedHeaderRules, pathname),
    pathname,
    cspClasses: contract.cspClasses,
    cspClass: "document",
  });
}

const sw = await readFile(path.join(dist, "sw.js"), "utf8");
if (
  sw.includes("self.__WB_MANIFEST") ||
  sw.includes("__QRWARDEN_SIZE_MANIFEST__")
) {
  throw new Error("service-worker manifest injection did not complete");
}
// The finalizer injects canonical JSON *after* minification. Check both whole
// arrays, including order and cardinality. Searching for individual digests
// would accept two entries with their revisions or integrity values swapped.
const precache = [];
for (const file of files) {
  const rule = rules.find((candidate) => candidate.pattern.test(file));
  if (rule?.precache !== true) continue;
  const url = publicUrl(file, rule.canonicalUrlRule);
  if (url === null || typeof rule.mediaType !== "string") {
    throw new Error(`incomplete precache mapping for ${file}`);
  }
  const bytes = await readFile(path.join(dist, file));
  const revision = createHash("sha256").update(bytes).digest("hex");
  const integrity = `sha384-${createHash("sha384").update(bytes).digest("base64")}`;
  precache.push({ url, revision, integrity, size: bytes.byteLength, mediaType: rule.mediaType });
}
precache.sort((left, right) => Buffer.from(left.url).compare(Buffer.from(right.url)));
if (precache.length === 0 || new Set(precache.map(({ url }) => url)).size !== precache.length) {
  throw new Error("precache must contain unique routes");
}
const manifests = {
  integrity: precache.map(({ url, revision, integrity }) => ({ url, revision, integrity })),
  size: precache.map(({ url, size, mediaType }) => ({ url, size, mediaType })),
};
for (const [name, entries] of Object.entries(manifests)) {
  if (sw.split(JSON.stringify(entries)).length !== 2) {
    throw new Error(`service-worker precache ${name} manifest differs from dist`);
  }
}

process.stdout.write(`verified closed dist contract for ${files.length} files\n`);
