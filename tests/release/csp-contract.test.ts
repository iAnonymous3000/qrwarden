import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { runtimeNotices } from "../../scripts/release/generate-license-report.mjs";

import {
  assertExactCspForPath,
  documentPolicyMeta,
  expectedHeadersForPath,
  parseHeaderRules,
} from "../../scripts/release/header-rules.mjs";

const projectRoot = path.resolve(import.meta.dirname, "../..");
const fixtureRevision = "0".repeat(40);
const fixtureNotices = await runtimeNotices(projectRoot, fixtureRevision);
const verifyDist = path.join(projectRoot, "scripts/verify-dist.mjs");
const contract = JSON.parse(
  await readFile(path.join(projectRoot, "release/artifact-contract.json"), "utf8"),
);
const { version } = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
const releaseId = `v${version}+${fixtureRevision}`;
const generatedHeaders = (await readFile(
  path.join(import.meta.dirname, "fixtures/_headers"),
  "utf8",
)).replace("{{RELEASE_ID}}", releaseId);
// Reproduce Vite's two entry tags with the fixture's asset names. The
// deployed build independently exercises real Vite output and fingerprints.
const generatedIndex = (await readFile(path.join(projectRoot, "index.html"), "utf8"))
  .replace("<head>", `<head>\n    ${documentPolicyMeta(contract.cspClasses)}\n    <meta name="robots" content="noindex">`)
  .replace('    <script type="module" src="/src/main.tsx"></script>\n', "")
  .replace("  </head>", [
    '    <script type="module" crossorigin src="/assets/app-abcdefgh.js"></script>',
    '    <link rel="stylesheet" crossorigin href="/assets/app-abcdefgh.css">',
    "  </head>",
  ].join("\n"));

function assertDocumentCsp(source: string): void {
  const headers = expectedHeadersForPath(parseHeaderRules(source), "/");
  assertExactCspForPath({
    headers,
    pathname: "/",
    cspClasses: contract.cspClasses,
    cspClass: "document",
  });
}

async function createDistFixture(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "qrwarden-csp-contract-"));
  const dist = path.join(root, "dist");
  await mkdir(path.join(dist, "assets"), { recursive: true });
  await mkdir(path.join(dist, "icons"), { recursive: true });
  await mkdir(path.join(dist, ".well-known"), { recursive: true });
  await mkdir(path.join(root, "release"), { recursive: true });
  await copyFile(
    path.join(projectRoot, "release/artifact-contract.json"),
    path.join(root, "release/artifact-contract.json"),
  );
  await Promise.all([
    writeFile(path.join(dist, "index.html"), generatedIndex),
    copyFile(path.join(projectRoot, "public/404.html"), path.join(dist, "404.html")),
    writeFile(path.join(dist, "app.webmanifest"), "{}\n"),
    writeFile(path.join(dist, "notices.txt"), fixtureNotices),
    writeFile(path.join(dist, "decoder-worker.js"), "export {};\n"),
    // Replaced below with a manifest carrying real digests: the dist verifier
    // recomputes them, so a placeholder no longer satisfies it.
    writeFile(path.join(dist, "sw.js"), ""),
    writeFile(path.join(dist, "assets/reader-abcdefgh.wasm"), "wasm\n"),
    writeFile(path.join(dist, "assets/app-abcdefgh.js"), "export {};\n"),
    writeFile(path.join(dist, "assets/app-abcdefgh.css"), "body {}\n"),
    writeFile(path.join(dist, "icons/icon-192.png"), "png\n"),
    writeFile(path.join(dist, ".well-known/qrwarden-release-key.pub"), "key\n"),
    writeFile(path.join(dist, ".well-known/security.txt"), "Contact: test@example.invalid\n"),
    writeFile(path.join(dist, "_headers"), generatedHeaders),
  ]);
  await writeFile(path.join(dist, "sw.js"), await precacheManifestSource(dist));
  return root;
}

// Recompute both arrays from the test distribution, independently of the
// finalizer, so mutations below can preserve individual strings and digests.
async function precacheManifestSource(dist: string): Promise<string> {
  const rules = contract.entries as readonly { sourcePattern: string; precache?: boolean; mediaType: string }[];
  const digests: { url: string; revision: string; integrity: string }[] = [];
  const sizes: { url: string; size: number; mediaType: string }[] = [];
  for (const relative of await distFiles(dist)) {
    const rule = rules.find((entry) => entry.precache && new RegExp(entry.sourcePattern).test(relative));
    if (!rule) continue;
    const bytes = await readFile(path.join(dist, relative));
    const url = relative === "index.html" ? "/" : `/${relative}`;
    digests.push({
      url,
      revision: createHash("sha256").update(bytes).digest("hex"),
      integrity: `sha384-${createHash("sha384").update(bytes).digest("base64")}`,
    });
    sizes.push({ url, size: bytes.byteLength, mediaType: rule.mediaType });
  }
  const sort = (a: { url: string }, b: { url: string }) => Buffer.from(a.url).compare(Buffer.from(b.url));
  return `precacheAndRoute(${JSON.stringify(digests.sort(sort))});\nconst sizes=${JSON.stringify(sizes.sort(sort))};\n`;
}

async function distFiles(directory: string, prefix = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      found.push(...(await distFiles(path.join(directory, entry.name), relative)));
    } else {
      found.push(relative);
    }
  }
  return found;
}

function runVerifyDist(root: string): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [verifyDist], {
    cwd: root,
    env: { ...process.env, QRWARDEN_COMMIT: fixtureRevision },
    encoding: "utf8",
  });
}

describe("exact CSP release contract", () => {
  it("matches every generated CSP class and requires CSP absence for none", () => {
    const rules = parseHeaderRules(generatedHeaders);
    for (const [pathname, cspClass] of [
      ["/", "document"],
      ["/index.html", "document"],
      ["/404", "document"],
      ["/404.html", "document"],
      ["/decoder-worker.js", "decoder-worker"],
      ["/sw.js", "service-worker"],
      ["/app.webmanifest", "none"],
      ["/notices.txt", "none"],
      ["/assets/app-abcdefgh.js", "none"],
    ]) {
      assertExactCspForPath({
        headers: expectedHeadersForPath(rules, pathname),
        pathname,
        cspClasses: contract.cspClasses,
        cspClass,
      });
    }
  });

  it("keeps noindex bound to Pages on every build independently of the document identity", async () => {
    const rules = parseHeaderRules(generatedHeaders);
    for (const route of ["/", "/sw.js", "/assets/app-abcdefgh.js"]) {
      expect(expectedHeadersForPath(rules, route, "https://qrwarden.pages.dev").get("x-robots-tag")).toBe("noindex");
      expect(expectedHeadersForPath(rules, route, "https://signed.example").has("x-robots-tag")).toBe(false);
      expect(expectedHeadersForPath(rules, route).has("x-robots-tag")).toBe(false);
    }
    const root = await createDistFixture();
    try {
      await writeFile(path.join(root, "dist/_headers"), generatedHeaders.replace(
        "https://qrwarden.pages.dev/*\n  X-Robots-Tag: noindex\n", "",
      ));
      const result = runVerifyDist(root);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Pages host must retain its noindex rule");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    "https://other.example/*\n  X-Robots-Tag: noindex", "/*\n  X-Robots-Tag: noindex",
    "https://qrwarden.pages.dev/*\n  X-Robots-Tag: index", "https://qrwarden.pages.dev/*\n  ! NEL",
    "https://qrwarden.pages.dev/*\n  X-Robots-Tag: noindex\n  Content-Type: image/png",
    "https://qrwarden.pages.dev/*\n  X-Robots-Tag: noindex\nhttps://qrwarden.pages.dev/*\n  X-Robots-Tag: noindex",
  ])("refuses unsupported host-specific rules and ambiguous indexing policy (%#)", (headers) => {
    expect(() => parseHeaderRules(headers)).toThrow();
  });

  it.each([
    ["an external connection target", "connect-src 'none'", "connect-src https://telemetry.example"],
    ["inline styles", "style-src 'self'", "style-src 'self' 'unsafe-inline'"],
    ["same-origin objects", "object-src 'none'", "object-src 'self'"],
    ["a same-origin base URL", "base-uri 'none'", "base-uri 'self'"],
  ])("rejects %s added to the document policy", (_label, before, after) => {
    const tampered = generatedHeaders.replace(before, after);
    expect(tampered).not.toBe(generatedHeaders);
    expect(() => assertDocumentCsp(tampered)).toThrow(
      "CSP for / does not match the exact document policy",
    );
  });

  it.each([
    ["version", `v${version === "0.0.0" ? "0.0.1" : "0.0.0"}+${fixtureRevision}`],
    ["revision", `v${version}+${"1".repeat(40)}`],
  ])("rejects a different release %s before accepting the fixture", async (_, stale) => {
    const root = await createDistFixture();
    try {
      expect(runVerifyDist(root).status).toBe(0);
      await writeFile(path.join(root, "dist/_headers"), generatedHeaders.replace(releaseId, stale));
      const result = runVerifyDist(root);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("common release marker differs");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects changed notices even with matching cache metadata", async () => {
    const root = await createDistFixture();
    try {
      const dist = path.join(root, "dist");
      await writeFile(path.join(dist, "notices.txt"), "Shortened notice\n");
      await writeFile(path.join(dist, "sw.js"), await precacheManifestSource(dist));
      const result = runVerifyDist(root);
      expect(result.status).not.toBe(0);
      expect(String(result.stderr)).toContain("runtime notices differ");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects permuted digests, extra entries and incorrect sizes or media types", async () => {
    const root = await createDistFixture();
    try {
      const file = path.join(root, "dist/sw.js");
      const sw = await readFile(file, "utf8");
      for (const [changed, manifest] of [
        [sw.replace(/("revision":")([^"]+)(".*?"revision":")([^"]+)/u, "$1$4$3$2"), "integrity"],
        [sw.replace(/("integrity":")([^"]+)(".*?"integrity":")([^"]+)/u, "$1$4$3$2"), "integrity"],
        [sw.replace("}]", '},{"url":"/extra"}]'), "integrity"],
        [sw.replace(/"size":\d+/u, '"size":0'), "size"],
        [sw.replace(/"mediaType":"[^"]+"/u, '"mediaType":"image/svg+xml"'), "size"],
      ] as const) {
        expect(changed).not.toBe(sw);
        await writeFile(file, changed);
        const result = runVerifyDist(root);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(`precache ${manifest} manifest differs`);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a precache entry whose integrity does not match its bytes", async () => {
    // The verifier used to test the worker for a "sha384-" substring, which
    // the worker's own source template supplies unconditionally, so the check
    // passed no matter what the manifest contained.
    const root = await createDistFixture();
    try {
      expect(runVerifyDist(root).status).toBe(0);
      const sw = await readFile(path.join(root, "dist/sw.js"), "utf8");
      await writeFile(
        path.join(root, "dist/sw.js"),
        sw.replace(/sha384-[A-Za-z0-9+/=]+/, "sha384-notTheRealDigest"),
      );
      const result = runVerifyDist(root);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("precache integrity manifest differs");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects a common security header scoped away from the catch-all rule", async () => {
    // A whole-file substring test accepted the header anywhere in _headers,
    // including on a route no request reaches.
    const root = await createDistFixture();
    try {
      expect(runVerifyDist(root).status).toBe(0);
      await writeFile(
        path.join(root, "dist/_headers"),
        `${generatedHeaders
          .replace("  X-Frame-Options: DENY\n", "")
          .trimEnd()}\n\n/never-requested\n  X-Frame-Options: DENY\n`,
      );
      const result = runVerifyDist(root);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "catch-all rule must set common production header: X-Frame-Options: DENY",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("makes the production dist verifier reject a relaxed generated policy", async () => {
    const root = await createDistFixture();
    try {
      expect(runVerifyDist(root).status).toBe(0);
      await writeFile(
        path.join(root, "dist/_headers"),
        generatedHeaders.replace(
          "style-src 'self'",
          "style-src 'self' 'unsafe-inline'",
        ),
      );
      const result = runVerifyDist(root);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "CSP for / does not match the exact document policy",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["missing development noindex", '    <meta name="robots" content="noindex">\n', ""],
    ["extra data block", "</head>", '<script type="application/json">{}</script></head>'],
    ["space before the closing bracket", "</head>", '<script type="application/json">{}</script ></head>'],
    ["line break before the closing bracket", "</head>", '<script type="text/plain">fixture</script\n></head>'],
    ["second module", "</head>", '<script type="module" src="/sw.js"></script></head>'],
    ["missing module", "/assets/app-abcdefgh.js", "/assets/app-stale123.js"],
    ["missing stylesheet", "/assets/app-abcdefgh.css", "/assets/app-stale123.css"],
    ["unexpected resource hint", "</head>", '<link rel="preload" href="/sw.js"></head>'],
  ])("rejects a changed application document even with matching cache metadata: %s", async (_label, before, after) => {
    const root = await createDistFixture();
    try {
      const dist = path.join(root, "dist");
      const changed = generatedIndex.replace(before, after);
      expect(changed).not.toBe(generatedIndex);
      await writeFile(path.join(dist, "index.html"), changed);
      await writeFile(path.join(dist, "sw.js"), await precacheManifestSource(dist));
      const result = runVerifyDist(root);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("index.html differs from the reviewed application document");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(["js", "css"])("rejects two competing application .%s entries", async (extension) => {
    const root = await createDistFixture();
    try {
      const dist = path.join(root, "dist");
      await copyFile(
        path.join(dist, `assets/app-abcdefgh.${extension}`),
        path.join(dist, `assets/app-second01.${extension}`),
      );
      await writeFile(path.join(dist, "sw.js"), await precacheManifestSource(dist));
      const result = runVerifyDist(root);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("expected exactly one application module and stylesheet");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["404.html", "404.html differs"],
    ["index.html", "fallback CSP"],
    ["_headers", "asset-specific headers must name an emitted file"],
  ])("rejects unsafe fallback behavior in %s", async (filename, error) => {
    const root = await createDistFixture();
    try {
      const file = path.join(root, "dist", filename);
      await writeFile(file, filename === "_headers"
        ? generatedHeaders + "\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n"
        : "<!doctype html><head></head><script src='/app.js'></script>");
      const result = runVerifyDist(root);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(error);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
