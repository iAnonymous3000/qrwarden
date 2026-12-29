import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { publicUrl } from "./generate-dist-files-manifest.mjs";

import {
  collectRegularFiles,
  isReleaseCommand,
  optionsFromArgs,
  renderHashManifest,
  sha256,
} from "./release-contract.mjs";
import {
  assertExactCspForPath,
  expectedHeadersForPath,
  normalizeHeaderValue,
  parseHeaderRules,
  REPORTING_HEADER_NAMES,
} from "./header-rules.mjs";

const RELEASE_ID = /^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\+[0-9a-f]{40}$/u;
const VERSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const WORKER_NAME = /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
// Wrangler version previews use the first eight hex digits of the version
// UUID. Alias, production, and unrelated Worker hosts never receive Access.
const VERSION_PREVIEW = /^https:\/\/[0-9a-f]{8}-qrwarden\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/u;
const MAX_FAILURE_BODY_BYTES = 64 * 1024;

function assertHeaderToken(value, label) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > 4096 ||
    [...value].some((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint < 0x21 || codePoint > 0x7e;
    })
  ) {
    throw new Error(`${label} must be a bounded visible-ASCII value`);
  }
  return value;
}

export function assertOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Cloudflare origin must be an absolute URL");
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error("Cloudflare origin must be one bare HTTPS origin");
  }
  return url.origin;
}

export function assertExpectedRelease(value) {
  if (!RELEASE_ID.test(value) || value.endsWith(`+${"0".repeat(40)}`)) {
    throw new Error("expected release must be v<SemVer>+<nonzero 40-hex commit>");
  }
  return value;
}

export function buildRequestHeaders({
  origin,
  accessPreviewOrigin,
  workerName,
  versionId,
  accessClientId,
  accessClientSecret,
} = {}) {
  if ((workerName === undefined) !== (versionId === undefined)) {
    throw new Error("worker name and version ID must be supplied together");
  }
  if ((accessClientId === undefined) !== (accessClientSecret === undefined)) {
    throw new Error("both Cloudflare Access service-token values are required");
  }
  const headers = new Headers({
    "Accept-Encoding": "identity",
    "Cache-Control": "no-cache",
    Pragma: "no-cache",
  });
  if (workerName !== undefined && versionId !== undefined) {
    if (!WORKER_NAME.test(workerName)) throw new Error("invalid Cloudflare Worker name");
    if (!VERSION_ID.test(versionId)) throw new Error("invalid Cloudflare Worker version ID");
    headers.set(
      "Cloudflare-Workers-Version-Overrides",
      `${workerName}="${versionId.toLowerCase()}"`,
    );
  }
  if (accessClientId !== undefined && accessClientSecret !== undefined) {
    const id = assertHeaderToken(accessClientId, "Access client ID");
    const secret = assertHeaderToken(accessClientSecret, "Access client secret");
    if (typeof origin !== "string" || origin !== accessPreviewOrigin ||
        !VERSION_PREVIEW.test(origin) || origin !== assertOrigin(origin) || workerName !== undefined) {
      throw new Error("Cloudflare Access requires the independently pinned QRWarden version preview origin without an override");
    }
    headers.set("CF-Access-Client-Id", id);
    headers.set("CF-Access-Client-Secret", secret);
  }
  return headers;
}

function exactPath(rule) {
  const prefix = "exact:";
  if (typeof rule.canonicalUrlRule !== "string" || !rule.canonicalUrlRule.startsWith(prefix)) {
    throw new Error(`artifact entry ${rule.id} must use an exact URL rule`);
  }
  return rule.canonicalUrlRule.slice(prefix.length);
}

function mapRules(contract) {
  return contract.entries
    .filter((entry) => entry.kind === "dist" || entry.kind === "dist-control")
    .map((entry) => ({ ...entry, pattern: new RegExp(entry.sourcePattern, "u") }));
}

function requireEntry(contract, id) {
  const entry = contract.entries.find((candidate) => candidate.id === id);
  if (entry === undefined) throw new Error(`artifact contract is missing ${id}`);
  return entry;
}

export async function loadLiveProbes({
  distDirectory,
  contractFile,
  expectedRelease,
  expectedManifestSha256,
  origin = undefined,
}) {
  const release = assertExpectedRelease(expectedRelease);
  const dist = path.resolve(distDirectory);
  const contract = JSON.parse(await readFile(path.resolve(contractFile), "utf8"));
  const files = await collectRegularFiles(dist);
  const rules = mapRules(contract);
  const probes = [];

  for (const rule of rules) {
    if (!files.some((file) => rule.pattern.test(file.relative))) {
      throw new Error(`dist is missing live artifact class ${rule.id}`);
    }
  }

  // Compare the pin against the same snapshot we use for every probe,
  // including the control file and web manifest. Never re-read the tree
  // after comparing it with the operator's independent release record.
  const contents = new Map();
  for (const file of files) {
    const matches = rules.filter((rule) => rule.pattern.test(file.relative));
    if (matches.length !== 1) {
      throw new Error(`${file.relative} maps to ${matches.length} live artifact classes`);
    }
    contents.set(file.relative, { rule: matches[0], bytes: await readFile(file.absolute) });
  }
  if (expectedManifestSha256 !== undefined) {
    const manifest = renderHashManifest(
      [...contents].map(([name, { bytes }]) => ({ name, digest: sha256(bytes) })), "dist",
    );
    if (sha256(manifest) !== expectedManifestSha256) {
      throw new Error("local distribution differs from the pinned release manifest");
    }
  }
  if (!contents.has("_headers") || !contents.has("app.webmanifest")) {
    throw new Error("live verification requires _headers and app.webmanifest");
  }
  const headerRules = parseHeaderRules(contents.get("_headers").bytes.toString("utf8"));
  for (const [relative, { rule, bytes }] of contents) {
    if (rule.kind === "dist-control") continue;
    const pathname = publicUrl(relative, rule.canonicalUrlRule);
    if (pathname === null) throw new Error(`missing public route for ${relative}`);
    const headers = expectedHeadersForPath(headerRules, pathname, origin);
    if (rule.releaseMarker === true && headers.get("x-qrwarden-release") !== release) {
      throw new Error(`release marker for ${pathname} differs from ${release}`);
    }
    const expectedCache = contract.cacheClasses?.[rule.cacheClass];
    if (expectedCache !== null && headers.get("cache-control") !== expectedCache) {
      throw new Error(`cache contract for ${pathname} is not represented in _headers`);
    }
    assertExactCspForPath({
      headers,
      pathname,
      cspClasses: contract.cspClasses,
      cspClass: rule.cspClass,
    });
    probes.push({
      id: rule.id,
      pathname,
      expectedStatus: rule.expectedStatus,
      expectedMediaType: rule.mediaType,
      expectedHeaders: headers,
      forbiddenHeaders: rule.cspClass === "none" ? ["content-security-policy"] : [],
      expectedBody: bytes,
    });
  }

  const manifest = JSON.parse(contents.get("app.webmanifest").bytes.toString("utf8"));
  const releaseVersion = release.slice(1, release.indexOf("+"));
  if (manifest.version !== releaseVersion) {
    throw new Error("web manifest version differs from the expected live release");
  }

  const indexRedirect = requireEntry(contract, "index-redirect");
  for (const [pathname, location] of [
    [exactPath(indexRedirect), indexRedirect.location],
    ["/404.html", exactPath(requireEntry(contract, "not-found"))],
  ]) {
    for (const search of ["", "?qrwarden_probe=1"]) {
      probes.push({
        id: pathname === "/404.html" ? "not-found-redirect" : indexRedirect.id,
        pathname: pathname + search,
        expectedStatus: indexRedirect.expectedStatus,
        expectedLocation: location + search,
      });
    }
  }

  const platformHeaders = requireEntry(contract, "platform-headers");
  probes.push({
    id: platformHeaders.id,
    pathname: "/_headers",
    expectedStatus: platformHeaders.expectedStatus,
  });

  const sourceMaps = requireEntry(contract, "source-maps");
  const mappedAssets = files.filter(
    (file) => file.relative.startsWith("assets/") && /\.(?:css|js)$/u.test(file.relative),
  );
  if (mappedAssets.length === 0) throw new Error("dist has no hashed assets for source-map probes");
  for (const asset of mappedAssets) {
    probes.push({
      id: sourceMaps.id,
      pathname: `/${asset.relative}.map`,
      expectedStatus: sourceMaps.expectedStatus,
    });
  }
  probes.push({
    id: sourceMaps.id,
    pathname: "/assets/qrwarden-live-probe-missing.map",
    expectedStatus: sourceMaps.expectedStatus,
  });
  for (const pathname of [
    "/.well-known/qrwarden-live-probe-missing",
    "/qrwarden-live-probe-missing",
    "/qrwarden-live-probe-missing/nested",
    "/assets/qrwarden-live-probe-missing.js",
    "/assets/qrwarden-live-probe-missing.css",
    "/assets/qrwarden-live-probe-missing.wasm",
  ]) {
    probes.push({ id: "unknown-path", pathname, expectedStatus: contract.unmatchedPublicStatus });
  }

  return probes;
}

async function readBoundedBody(response, limit, pathname) {
  if (response.body === null) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`${pathname} response body exceeds ${limit} bytes`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

function permitsCaching(value) {
  if (value === null) return false;
  const directives = value.toLowerCase().split(",").map((part) => part.trim().replace(/\s*=\s*(?:"0"|0)$/u, "=0"));
  const revalidate = ["no-cache", "no-store", "max-age=0"];
  const allowed = [...revalidate, "public", "private", "must-revalidate", "s-maxage=0"];
  return !directives.some((part) => revalidate.includes(part)) || directives.some((part) => !allowed.includes(part));
}

function invalidMissingHeaders(probe, headers) {
  // Workers uses not_found_handling = none. Only Pages supplies a known
  // 404 document, whose exact body and media type are verified below.
  const type = headers.get("content-type");
  if (headers.has("expires") && headers.get("expires") !== "0") return true;
  if (probe.expectedBody === undefined) {
    if (type !== null && !/^text\/plain(?:;\s*charset=utf-8)?$/iu.test(type)) return true;
    if (headers.has("content-length") && headers.get("content-length") !== "0") return true;
  } else if (!headers.get("cache-control")?.split(",").some((part) => part.trim().toLowerCase() === "no-store")) {
    return true;
  }
  return ["location", "refresh", "link", "sourcemap", "x-sourcemap", "service-worker-allowed", "content-disposition"]
    .some((name) => headers.has(name)) ||
    ["cache-control", "cdn-cache-control", "cloudflare-cdn-cache-control"]
      .some((name) => permitsCaching(headers.get(name)));
}

// The marker is remote input. Never echo arbitrary header contents into CI logs.
export function describeReleaseMarker(value) {
  const valid = typeof value === "string" && /^v(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}\+[a-f0-9]{40}$/u.test(value);
  return { valid, observed: valid ? value : value === null ? "missing" : "unrecognized" };
}

export class ReleaseMarkerMismatch extends Error {
  constructor(pathname, actual, expected) {
    const { valid, observed } = describeReleaseMarker(actual);
    super(`${pathname} returned an unexpected x-qrwarden-release header (observed ${observed}, expected ${expected})`);
    this.validMarker = valid;
  }
}

export async function verifyProbeResponse({ probe, response }) {
  if (response.status !== probe.expectedStatus) {
    throw new Error(`${probe.pathname} returned ${response.status}, expected ${probe.expectedStatus}`);
  }
  if (response.status === 404 && invalidMissingHeaders(probe, response.headers)) {
    throw new Error(`${probe.pathname} returned asset headers on a missing resource`);
  }
  if (probe.expectedLocation !== undefined) {
    const location = response.headers.get("location");
    if (location !== probe.expectedLocation) {
      throw new Error(`${probe.pathname} returned an unexpected redirect location`);
    }
  }
  if (probe.expectedMediaType !== undefined && probe.expectedMediaType !== null) {
    const mediaType = response.headers.get("content-type");
    if (normalizeHeaderValue(mediaType ?? "") !== normalizeHeaderValue(probe.expectedMediaType)) {
      throw new Error(`${probe.pathname} returned an unexpected Content-Type`);
    }
  }
  let markerMismatch;
  for (const [name, expected] of probe.expectedHeaders ?? []) {
    const actual = response.headers.get(name);
    if (normalizeHeaderValue(actual ?? "") !== expected) {
      // Distinguish isolated marker drift only after checking every other
      // property, including the exact body. Signed verification rejects both.
      if (name === "x-qrwarden-release") {
        markerMismatch = new ReleaseMarkerMismatch(probe.pathname, actual, expected);
        continue;
      }
      throw new Error(`${probe.pathname} returned an unexpected ${name} header`);
    }
  }
  for (const name of probe.forbiddenHeaders ?? []) {
    if (response.headers.has(name)) {
      throw new Error(`${probe.pathname} returned forbidden ${name}`);
    }
  }
  for (const name of REPORTING_HEADER_NAMES) {
    if (response.headers.has(name)) {
      throw new Error(
        `${probe.pathname} returned reporting header ${name}; the generated Pages detach rule did not remove it — disable Network Error Logging for the serving zone or use a hostname where that setting is controllable; verification fails closed until live responses stop advertising reporting endpoints`,
      );
    }
  }
  if (probe.expectedBody !== undefined) {
    const actual = await readBoundedBody(response, probe.expectedBody.byteLength + 1, probe.pathname);
    if (actual.byteLength !== probe.expectedBody.byteLength || sha256(actual) !== sha256(probe.expectedBody)) {
      throw new Error(`${probe.pathname} body differs from the verified dist bytes`);
    }
  } else if (response.status === 404) {
    await readBoundedBody(response, 0, probe.pathname);
  } else {
    await readBoundedBody(response, MAX_FAILURE_BODY_BYTES, probe.pathname);
  }
  if (markerMismatch) throw markerMismatch;
}

export async function verifyCloudflareLive({
  origin,
  accessPreviewOrigin,
  distDirectory,
  contractFile,
  expectedRelease,
  expectedManifestSha256,
  workerName,
  versionId,
  accessClientId,
  accessClientSecret,
  timeoutMs = 15_000,
  fetchImplementation = fetch,
}) {
  const normalizedOrigin = assertOrigin(origin);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 60_000) {
    throw new Error("timeout must be an integer from 1000 through 60000 milliseconds");
  }
  const probes = await loadLiveProbes({ distDirectory, contractFile, expectedRelease, expectedManifestSha256 });
  const headers = buildRequestHeaders({
    origin,
    accessPreviewOrigin,
    workerName,
    versionId,
    accessClientId,
    accessClientSecret,
  });
  // Preflight the entire route set. A malformed contract must not turn a
  // protocol-relative path into a different origin for the shared headers.
  const requests = probes.map((probe) => {
    const url = new URL(probe.pathname, normalizedOrigin);
    if (url.origin !== normalizedOrigin || url.href !== normalizedOrigin + probe.pathname) {
      throw new Error("live probe must be a canonical path on the verified origin");
    }
    return { probe, url };
  });
  for (const { probe, url } of requests) {
    let response;
    try {
      response = await fetchImplementation(url, {
        method: "GET",
        redirect: "manual",
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new Error(`${probe.pathname} request failed`);
    }
    await verifyProbeResponse({ probe, response });
  }
  return probes.length;
}

async function main() {
  const options = optionsFromArgs(
    process.argv.slice(2),
    new Set([
      "--origin",
      "--dist",
      "--expected-release",
      "--worker-name",
      "--version-id",
      "--timeout-ms",
    ]),
  );
  if (options["--origin"] === undefined || options["--expected-release"] === undefined) {
    throw new Error(
      "usage: verify-cloudflare-live.mjs --origin <https-origin> --expected-release <id> [--dist <directory>] [--worker-name <name> --version-id <uuid>] [--timeout-ms <ms>]",
    );
  }
  const count = await verifyCloudflareLive({
    origin: options["--origin"],
    distDirectory: options["--dist"] ?? "dist",
    contractFile: "release/artifact-contract.json",
    expectedRelease: options["--expected-release"],
    workerName: options["--worker-name"],
    versionId: options["--version-id"],
    accessClientId: process.env.CF_ACCESS_CLIENT_ID,
    accessClientSecret: process.env.CF_ACCESS_CLIENT_SECRET,
    accessPreviewOrigin: process.env.QRWARDEN_ACCESS_PREVIEW_ORIGIN,
    timeoutMs: options["--timeout-ms"] === undefined
      ? 15_000
      : Number(options["--timeout-ms"]),
  });
  process.stdout.write(
    `verified ${count} live Cloudflare responses at ${assertOrigin(options["--origin"])}\n`,
  );
}

if (isReleaseCommand(import.meta)) await main();
