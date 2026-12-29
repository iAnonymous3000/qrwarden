import { createHash } from "node:crypto";
import {
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { gzipSync } from "node:zlib";

import { hasDevelopmentIdentity } from "../src/app/deployment.ts";
import { publicUrl } from "./release/generate-dist-files-manifest.mjs";
import { runtimeNotices } from "./release/generate-license-report.mjs";
import { READER_WASM_SHA256 } from "./release/reader-inventory.mjs";
import { checkKeyFile } from "./release/release-identity.mjs";
import { documentPolicyMeta, expectedCspForClass, PAGES_ORIGIN } from "./release/header-rules.mjs";

const DIST = path.resolve("dist");
const commit = process.env.QRWARDEN_COMMIT ?? "0".repeat(40);
const MAX_COMPRESSED_PRECACHE_BYTES = 2 * 1024 * 1024;
const sourceWasm = path.resolve(
  "node_modules/zxing-wasm/dist/reader/zxing_reader.wasm",
);

const releaseConstants = JSON.parse(
  await readFile(path.resolve("release/constants.json"), "utf8"),
);
const { version } = JSON.parse(await readFile(path.resolve("package.json"), "utf8"));
const releaseId = `v${version}+${commit}`;
// Vite copies this public file verbatim. A build must expose any drift in
// the reviewed input instead of silently replacing its bytes in dist.
checkKeyFile(
  releaseConstants.signing,
  await readFile(path.join(DIST, ".well-known", "qrwarden-release-key.pub"), "utf8"),
  { development: true },
);

function digest(algorithm, bytes, encoding = "hex") {
  return createHash(algorithm).update(bytes).digest(encoding);
}

async function walkFiles(directory, prefix = "") {
  const files = [];
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((left, right) => Buffer.from(left.name).compare(Buffer.from(right.name)));
  for (const entry of entries) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walkFiles(absolute, relative)));
    else if (entry.isFile()) files.push(relative);
    else throw new Error(`non-regular dist entry: ${relative}`);
  }
  return files;
}

const sourceWasmBytes = await readFile(sourceWasm);
if (digest("sha256", sourceWasmBytes) !== READER_WASM_SHA256) {
  throw new Error("locked zxing-wasm reader artifact hash mismatch");
}
const artifactContract = JSON.parse(
  await readFile(path.resolve("release/artifact-contract.json"), "utf8"),
);
const distRules = artifactContract.entries
  .filter((entry) => entry.kind === "dist")
  .map((entry) => ({ ...entry, pattern: new RegExp(entry.sourcePattern) }));

// Insert after Vite (so development HMR is unaffected) and before the
// service worker computes its integrity metadata over the shipped bytes.
const indexFile = path.join(DIST, "index.html");
const html = await readFile(indexFile, "utf8");
const indexing = hasDevelopmentIdentity(
  releaseId, releaseConstants.signing.minisignPublicKey, releaseConstants.production.dnsReleaseKeyOwner,
) ? '\n    <meta name="robots" content="noindex">' : "";
await writeFile(indexFile, html.replace("<head>", () =>
  `<head>\n    ${documentPolicyMeta(artifactContract.cspClasses)}${indexing}`,
));

const builtServiceWorker = path.join(DIST, "sw.js");
await writeFile(path.join(DIST, "notices.txt"), await runtimeNotices(process.cwd(), commit), { flag: "wx" });
// Only the closed artifact contract chooses precache inputs. The build
// already walks every file and computes all metadata locally, so it needs
// neither a second glob allowlist nor a general-purpose bundler injector.
const manifest = [];
let compressedPrecacheBytes = 0;
let size = 0;
for (const relative of await walkFiles(DIST)) {
  const matches = distRules.filter((rule) => rule.pattern.test(relative));
  if (matches.length !== 1) throw new Error(`invalid dist contract mapping for ${relative}`);
  const [rule] = matches;
  if (!rule.precache) continue;
  const url = publicUrl(relative, rule.canonicalUrlRule);
  if (url === null || typeof rule.mediaType !== "string") {
    throw new Error(`invalid precache contract mapping for ${relative}`);
  }
  const bytes = await readFile(path.join(DIST, relative));
  if (bytes.byteLength > MAX_COMPRESSED_PRECACHE_BYTES) {
    throw new Error(`individual precache file exceeds 2 MiB: ${relative}`);
  }
  size += bytes.byteLength;
  compressedPrecacheBytes += gzipSync(bytes, { level: 9 }).byteLength;
  manifest.push({
    url,
    revision: digest("sha256", bytes),
    integrity: `sha384-${digest("sha384", bytes, "base64")}`,
    size: bytes.byteLength,
    mediaType: rule.mediaType,
  });
}
if (compressedPrecacheBytes > MAX_COMPRESSED_PRECACHE_BYTES) {
  throw new Error(`compressed precache exceeds 2 MiB (${compressedPrecacheBytes} bytes)`);
}
manifest.sort((a, b) => Buffer.from(a.url).compare(Buffer.from(b.url)));
if (manifest.length === 0 || new Set(manifest.map(({ url }) => url)).size !== manifest.length) {
  throw new Error("precache manifest must contain unique routes");
}

const worker = await readFile(builtServiceWorker, "utf8");
const sizeManifest = manifest.map(({ url, size, mediaType }) => ({ url, size, mediaType }));
const workbox = manifest.map(({ url, revision, integrity }) => ({ url, revision, integrity }));
function injectOnce(source, token, entries) {
  if (source.split(token).length !== 2) {
    throw new Error(`expected one service-worker placeholder for ${token}`);
  }
  return source.replace(token, () => JSON.stringify(entries));
}
const injected = injectOnce(worker, "self.__WB_MANIFEST", workbox);
await writeFile(builtServiceWorker, injectOnce(injected, "__QRWARDEN_SIZE_MANIFEST__", sizeManifest));

const permissionRegistry = JSON.parse(
  await readFile(path.resolve("release/permissions-policy.json"), "utf8"),
);
const permissions = permissionRegistry.directives
  .map(({ name, allow }) => `${name}=(${allow === "self" ? "self" : ""})`)
  .join(", ");
function requiredCsp(cspClass) {
  const policy = expectedCspForClass(artifactContract.cspClasses, cspClass);
  if (policy === null) throw new Error(`CSP class ${cspClass} must define a policy`);
  return policy;
}

const documentCsp = requiredCsp("document");
const decoderWorkerCsp = requiredCsp("decoder-worker");
const serviceWorkerCsp = requiredCsp("service-worker");
// Pages applies path rules to error responses too. Only published files
// may inherit an asset MIME override or long-lived cache policy.
const assetHeaders = sizeManifest
  .filter(({ url }) => url.startsWith("/assets/"))
  .map(({ url, mediaType }) => [
    url,
    `  Cache-Control: ${artifactContract.cacheClasses.immutable}`,
    ...(url.endsWith(".js") ? [`  Content-Type: ${mediaType}`] : []),
  ].join("\n"))
  .join("\n\n");
const documentHeaders = ["/", "/index.html", "/404", "/404.html"]
  .map((url) => `${url}\n  Content-Security-Policy: ${documentCsp}\n  Cache-Control: no-cache, must-revalidate`)
  .join("\n\n");
const headers = `/*
  ! NEL
  ! Report-To
  ! Reporting-Endpoints
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  X-DNS-Prefetch-Control: off
  Strict-Transport-Security: max-age=31536000; includeSubDomains; preload
  Cross-Origin-Opener-Policy: same-origin
  Cross-Origin-Resource-Policy: same-origin
  Permissions-Policy: ${permissions}
  X-QRWarden-Release: ${releaseId}

${PAGES_ORIGIN}/*
  X-Robots-Tag: noindex

${documentHeaders}

/decoder-worker.js
  Content-Security-Policy: ${decoderWorkerCsp}
  Cache-Control: no-cache, must-revalidate
  Content-Type: text/javascript; charset=utf-8

/sw.js
  Content-Security-Policy: ${serviceWorkerCsp}
  Cache-Control: no-cache, must-revalidate
  Content-Type: text/javascript; charset=utf-8

/app.webmanifest
  Cache-Control: no-cache, must-revalidate

/notices.txt
  Cache-Control: no-cache, must-revalidate
  Content-Type: text/plain; charset=utf-8

/.well-known/qrwarden-release-key.pub
  Cache-Control: no-cache, must-revalidate
  Content-Type: text/plain; charset=utf-8

/.well-known/security.txt
  Cache-Control: no-cache, must-revalidate
  Content-Type: text/plain; charset=utf-8

/icons/*
  Cache-Control: no-cache, must-revalidate

${assetHeaders}
`;
await writeFile(path.join(DIST, "_headers"), headers, "utf8");

const wasmNames = (await readdir(path.join(DIST, "assets"))).filter((name) =>
  name.endsWith(".wasm"),
);
if (wasmNames.length !== 1) {
  throw new Error(`expected exactly one reader WASM, found ${wasmNames.length}`);
}
const emittedWasm = await readFile(path.join(DIST, "assets", wasmNames[0]));
if (digest("sha256", emittedWasm) !== READER_WASM_SHA256) {
  throw new Error("emitted reader WASM differs from locked upstream bytes");
}

process.stdout.write(
  `injected ${manifest.length} verified precache entries (${size} bytes; ${compressedPrecacheBytes} gzip bytes) and generated _headers\n`,
);
