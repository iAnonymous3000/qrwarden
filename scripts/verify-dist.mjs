import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

import { publicUrl } from "./release/generate-dist-files-manifest.mjs";
import {
  assertExactCspForPath,
  documentPolicyMeta,
  expectedHeadersForPath,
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
// Only the two Vite fingerprints vary. Match their complete tags against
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
if (shell.length !== 2 || createHash("sha256").update(shell.join("\0")).digest("hex") !==
    "0f0cd2a765636982788d8a40bcac18b4cbfe215ddb247fa641215b1e6df215ec") {
  throw new Error("index.html differs from the reviewed application document");
}

const headers = await readFile(path.join(dist, "_headers"), "utf8");
const parsedHeaderRules = parseHeaderRules(headers);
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
  if (file.endsWith(".js") && effective.get("content-type") !== rule.mediaType) {
    throw new Error(`JavaScript media type does not match the contract for ${pathname}`);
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
// Testing the worker for a "sha384-" substring proved nothing: the worker's
// own source builds that prefix in a template literal, so the check passed
// whether or not a single precache entry carried integrity metadata. Recompute
// the digests here and require the exact strings, which fails closed if an
// entry is dropped, stale, or injected without integrity.
for (const file of files) {
  const rule = rules.find((candidate) => candidate.pattern.test(file));
  if (rule?.precache !== true) continue;
  const bytes = await readFile(path.join(dist, file));
  const url = file === "index.html" ? "/" : `/${file}`;
  const revision = createHash("sha256").update(bytes).digest("hex");
  const integrity = `sha384-${createHash("sha384").update(bytes).digest("base64")}`;
  // Matched without quotes: the manifest is minified output, so pinning the
  // bundler's quote style would turn a future toolchain bump into a confusing
  // "manifest omits /" build failure. The revision and integrity checks below
  // carry the actual security weight and are encoding-independent.
  if (!sw.includes(url)) {
    throw new Error(`service-worker precache manifest omits ${url}`);
  }
  if (!sw.includes(revision)) {
    throw new Error(`service-worker precache revision missing for ${url}`);
  }
  if (!sw.includes(integrity)) {
    throw new Error(`service-worker precache integrity missing for ${url}`);
  }
}

process.stdout.write(`verified closed dist contract for ${files.length} files\n`);
