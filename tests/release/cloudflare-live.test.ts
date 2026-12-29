import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { checkProduction } from "../../scripts/release/check-production.mjs";
import { generateDistFilesManifest } from "../../scripts/release/generate-dist-files-manifest.mjs";
import { sha256 } from "../../scripts/release/release-contract.mjs";
import {
  assertExpectedRelease,
  assertOrigin,
  buildRequestHeaders,
  verifyCloudflareLive,
  verifyProbeResponse,
} from "../../scripts/release/verify-cloudflare-live.mjs";
import {
  expectedHeadersForPath,
  parseHeaderRules,
} from "../../scripts/release/header-rules.mjs";

const release = "v0.1.0+0123456789abcdef0123456789abcdef01234567";
const preview = "https://dc8dcd28-qrwarden.test-account.workers.dev";
const access = {
  accessPreviewOrigin: preview,
  accessClientId: "access-id.example",
  accessClientSecret: "access-secret",
};
const generatedHeadersFixture = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "_headers",
);
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })
    ),
  );
});

async function fixture(): Promise<{
  root: string;
  dist: string;
  contract: string;
  bodies: Map<string, string>;
}> {
  const root = await mkdtemp(path.join(os.tmpdir(), "qrwarden-cloudflare-live-"));
  temporaryDirectories.push(root);
  const dist = path.join(root, "dist");
  await mkdir(path.join(dist, "assets"), { recursive: true });
  const bodies = new Map([
    ["/", "<!doctype html>\n"],
    ["/404", "<!doctype html><title>Missing</title>\n"],
    ["/app.webmanifest", '{"version":"0.1.0"}\n'],
    ["/assets/app-abcdefgh.js", "export {};\n"],
  ]);
  await writeFile(path.join(dist, "index.html"), bodies.get("/") ?? "");
  await writeFile(path.join(dist, "404.html"), bodies.get("/404") ?? "");
  await writeFile(path.join(dist, "app.webmanifest"), bodies.get("/app.webmanifest") ?? "");
  await writeFile(path.join(dist, "assets/app-abcdefgh.js"), bodies.get("/assets/app-abcdefgh.js") ?? "");
  await writeFile(
    path.join(dist, "_headers"),
    `/*
  Referrer-Policy: no-referrer
  X-QRWarden-Release: ${release}

/
  Content-Security-Policy: default-src 'none'
  Cache-Control: no-cache, must-revalidate

/404
  Content-Security-Policy: default-src 'none'
  Cache-Control: no-cache, must-revalidate

/app.webmanifest
  Cache-Control: no-cache, must-revalidate

/assets/app-abcdefgh.js
  Content-Type: text/javascript; charset=utf-8
  Cache-Control: public, max-age=31536000, immutable
`,
  );
  const contract = path.join(root, "artifact-contract.json");
  await writeFile(
    contract,
    `${JSON.stringify({
      schemaVersion: 1,
      unmatchedDistPolicy: "reject",
      unmatchedPublicStatus: 404,
      cacheClasses: {
        revalidate: "no-cache, must-revalidate",
        immutable: "public, max-age=31536000, immutable",
        infrastructure: null,
      },
      cspClasses: {
        document: "default-src 'none'",
        none: null,
      },
      entries: [
        {
          id: "document",
          kind: "dist",
          sourcePattern: "^index\\.html$",
          canonicalUrlRule: "exact:/",
          expectedStatus: 200,
          mediaType: "text/html; charset=utf-8",
          cacheClass: "revalidate",
          cspClass: "document",
          releaseMarker: true,
        },
        {
          id: "not-found",
          kind: "dist",
          sourcePattern: "^404\\.html$",
          canonicalUrlRule: "exact:/404",
          expectedStatus: 200,
          mediaType: "text/html; charset=utf-8",
          cacheClass: "revalidate",
          cspClass: "document",
          releaseMarker: true,
        },
        {
          id: "manifest",
          kind: "dist",
          sourcePattern: "^app\\.webmanifest$",
          canonicalUrlRule: "preserve-path",
          expectedStatus: 200,
          mediaType: "application/manifest+json",
          cacheClass: "revalidate",
          cspClass: "none",
          releaseMarker: true,
        },
        {
          id: "hashed-javascript",
          kind: "dist",
          sourcePattern: "^assets/.+\\.js$",
          canonicalUrlRule: "preserve-path",
          expectedStatus: 200,
          mediaType: "text/javascript; charset=utf-8",
          cacheClass: "immutable",
          cspClass: "none",
          releaseMarker: true,
        },
        {
          id: "platform-headers",
          kind: "dist-control",
          canonicalUrlRule: "no-public-body",
          sourcePattern: "^_headers$",
          expectedStatus: 404,
          cacheClass: "infrastructure",
          cspClass: "none",
          releaseMarker: false,
        },
        {
          id: "source-maps",
          kind: "public-probe-only",
          sourcePattern: "^assets/.+\\.map$",
          expectedStatus: 404,
          cacheClass: "infrastructure",
          cspClass: "none",
          releaseMarker: false,
        },
        {
          id: "index-redirect",
          kind: "public-probe-only",
          sourcePattern: "^index\\.html$",
          canonicalUrlRule: "exact:/index.html",
          expectedStatus: 307,
          location: "/",
          cacheClass: "infrastructure",
          cspClass: "none",
          releaseMarker: false,
        },
      ],
    }, null, 2)}\n`,
  );
  return { root, dist, contract, bodies };
}

function responseFor(pathname: string, bodies: Map<string, string>, tamper = false): Response {
  const [page, query] = pathname.split("?");
  if (page === "/index.html" || page === "/404.html") {
    const location = (page === "/index.html" ? "/" : "/404") + (query ? "?" + query : "");
    return new Response(null, { status: 307, headers: { Location: location } });
  }
  const body = bodies.get(pathname);
  if (body === undefined) return new Response(null, { status: 404 });
  const headers = new Headers({
    "Referrer-Policy": "no-referrer",
    "X-QRWarden-Release": release,
  });
  if (pathname === "/" || pathname === "/404") {
    headers.set("Content-Security-Policy", "default-src 'none'");
    headers.set("Cache-Control", "no-cache, must-revalidate");
    headers.set("Content-Type", "text/html; charset=utf-8");
  } else if (pathname === "/app.webmanifest") {
    headers.set("Cache-Control", "no-cache, must-revalidate");
    headers.set("Content-Type", "application/manifest+json");
  } else {
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
    headers.set("Content-Type", "text/javascript; charset=utf-8");
  }
  return new Response(tamper && pathname.endsWith(".js") ? "tampered\n" : body, {
    status: 200,
    headers,
  });
}

describe("Cloudflare live release verifier", () => {
  it("pins ordinary production to an independent manifest, including the control file", async () => {
    const { dist, contract, bodies } = await fixture();
    const files = { distDirectory: dist, contractFile: contract };
    const expectedManifestSha256 = sha256(await generateDistFilesManifest(files));
    const fetchImplementation = vi.fn(async (input: URL, init: RequestInit) => {
      expect(input.origin).toBe("https://qrw-fixture.demo");
      expect(init.redirect).toBe("manual");
      const headers = new Headers(init.headers);
      expect(headers.has("Cloudflare-Workers-Version-Overrides")).toBe(false);
      expect(headers.has("CF-Access-Client-Id")).toBe(false);
      expect(headers.has("CF-Access-Client-Secret")).toBe(false);
      return responseFor(input.pathname + input.search, bodies);
    });
    const options = {
      ...files, expectedRelease: release, canonicalDomain: "qrw-fixture.demo",
      expectedManifestSha256, fetchImplementation,
    };
    for (const change of [
      { canonicalDomain: "qrwarden.pages.dev" }, { expectedManifestSha256: undefined },
      { expectedManifestSha256: "0".repeat(64) }, { expectedRelease: release.replace("0123", "aaaa") },
    ]) await expect(checkProduction({ ...options, ...change })).rejects.toThrow();
    expect(fetchImplementation).not.toHaveBeenCalled();
    await expect(checkProduction(options)).resolves.toBe(17);
    expect(fetchImplementation).toHaveBeenCalledTimes(17);
    const script = "/assets/app-abcdefgh.js";
    bodies.set(script, "edited\n");
    await expect(checkProduction(options)).rejects.toThrow("body differs");
    fetchImplementation.mockClear();
    const headers = path.join(dist, "_headers");
    const original = await readFile(headers, "utf8");
    await writeFile(headers, original + "\n");
    await expect(checkProduction(options)).rejects.toThrow("pinned release manifest");
    await writeFile(headers, original);
    await writeFile(path.join(dist, script), bodies.get(script)!);
    await expect(checkProduction(options)).rejects.toThrow("pinned release manifest");
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("checks every file plus redirects, source maps, control files, and unknown paths", async () => {
    const { dist, contract, bodies } = await fixture();
    const requests: { pathname: string; headers: Headers; redirect?: RequestRedirect }[] = [];
    const count = await verifyCloudflareLive({
      origin: "https://qrwarden.example",
      distDirectory: dist,
      contractFile: contract,
      expectedRelease: release,
      workerName: "qrwarden",
      versionId: "dc8dcd28-271b-4367-9840-6c244f84cb40",
      fetchImplementation: (input: URL | RequestInfo, init?: RequestInit) => {
        const url = new URL(input.toString());
        requests.push({
          pathname: url.pathname + url.search,
          headers: new Headers(init?.headers),
          ...(init?.redirect === undefined ? {} : { redirect: init.redirect }),
        });
        return Promise.resolve(responseFor(url.pathname + url.search, bodies));
      },
    });

    expect(count).toBe(17);
    expect(requests.map(({ pathname }) => pathname)).toEqual([
      "/404",
      "/app.webmanifest",
      "/assets/app-abcdefgh.js",
      "/",
      "/index.html",
      "/index.html?qrwarden_probe=1",
      "/404.html",
      "/404.html?qrwarden_probe=1",
      "/_headers",
      "/assets/app-abcdefgh.js.map",
      "/assets/qrwarden-live-probe-missing.map",
      "/.well-known/qrwarden-live-probe-missing",
      "/qrwarden-live-probe-missing",
      "/qrwarden-live-probe-missing/nested",
      "/assets/qrwarden-live-probe-missing.js",
      "/assets/qrwarden-live-probe-missing.css",
      "/assets/qrwarden-live-probe-missing.wasm",
    ]);
    expect(requests.every(({ redirect }) => redirect === "manual")).toBe(true);
    expect(requests[0]?.headers.get("Cloudflare-Workers-Version-Overrides")).toBe(
      'qrwarden="dc8dcd28-271b-4367-9840-6c244f84cb40"',
    );
    for (const { headers } of requests) {
      expect(headers.has("CF-Access-Client-Id")).toBe(false);
      expect(headers.has("CF-Access-Client-Secret")).toBe(false);
    }
  });

  it("fails when Cloudflare serves bytes other than the verified dist", async () => {
    const { dist, contract, bodies } = await fixture();
    await expect(
      verifyCloudflareLive({
        origin: "https://qrwarden.example",
        distDirectory: dist,
        contractFile: contract,
        expectedRelease: release,
        fetchImplementation: (input: URL | RequestInfo) => {
          const url = new URL(input.toString());
          return Promise.resolve(responseFor(url.pathname, bodies, true));
        },
      }),
    ).rejects.toThrow("body differs from the verified dist bytes");
  });

  it("sends Access only to the independently pinned version origin and never follows redirects", async () => {
    const { dist, contract, bodies } = await fixture();
    const fetchImplementation = vi.fn(async (url: URL, _options: RequestInit) =>
      responseFor(url.pathname + url.search, bodies));
    const options = {
      ...access, origin: preview, distDirectory: dist, contractFile: contract, expectedRelease: release, fetchImplementation,
    };
    const count = await verifyCloudflareLive(options);
    expect(fetchImplementation).toHaveBeenCalledTimes(count);
    for (const [url, init] of fetchImplementation.mock.calls) {
      expect(url.origin).toBe(preview);
      expect(init.redirect).toBe("manual");
      const headers = new Headers(init.headers);
      expect(headers.get("CF-Access-Client-Id")).toBe(access.accessClientId);
      expect(headers.get("CF-Access-Client-Secret")).toBe(access.accessClientSecret);
    }
    fetchImplementation.mockClear().mockResolvedValueOnce(new Response(null, {
      status: 302, headers: { Location: "https://other.example/" },
    }));
    await expect(verifyCloudflareLive(options)).rejects.toThrow("returned 302");
    expect(fetchImplementation).toHaveBeenCalledOnce();
  });

  it("refuses an absent, changed or noncanonical Access destination before the first request", async () => {
    const { dist, contract } = await fixture();
    const fetchImplementation = vi.fn();
    const options = {
      ...access, origin: preview, distDirectory: dist, contractFile: contract, expectedRelease: release, fetchImplementation,
    };
    for (const change of [
      { accessPreviewOrigin: undefined },
      { origin: preview.replace("dc8dcd28", "aaaaaaaa") },
      { origin: preview.replace("test-account", "different-account") },
      { accessPreviewOrigin: preview + "/" },
      { workerName: "qrwarden", versionId: "dc8dcd28-271b-4367-9840-6c244f84cb40" },
      ...[
        "https://canonical.example", "https://qrwarden.pages.dev", "https://qrwarden.test-account.workers.dev",
        preview.replace("qrwarden", "other"), preview + ".example", preview + "/", preview + ":443",
        preview.toUpperCase(), preview.replace("test-account", "test-\taccount"), preview + "?", preview + "#",
      ].map((origin) => ({ origin, accessPreviewOrigin: origin })),
    ]) {
      await expect(verifyCloudflareLive({ ...options, ...change })).rejects.toThrow("pinned QRWarden version preview");
    }
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("preflights all probe URLs before any Access request", async () => {
    const { dist, contract } = await fixture();
    const source = await readFile(contract, "utf8");
    await writeFile(contract, source.replace("exact:/index.html", "exact://other.example/index.html"));
    const fetchImplementation = vi.fn();
    await expect(verifyCloudflareLive({
      ...access, origin: preview, distDirectory: dist, contractFile: contract, expectedRelease: release, fetchImplementation,
    })).rejects.toThrow("canonical path on the verified origin");
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("rejects a generated CSP that differs from the exact release contract", async () => {
    const { dist, contract } = await fixture();
    const headersFile = path.join(dist, "_headers");
    const headers = await readFile(headersFile, "utf8");
    await writeFile(
      headersFile,
      headers.replace(
        "default-src 'none'",
        "default-src 'none'; connect-src https://telemetry.example",
      ),
    );
    await expect(
      verifyCloudflareLive({
        origin: "https://qrwarden.example",
        distDirectory: dist,
        contractFile: contract,
        expectedRelease: release,
        fetchImplementation: () => {
          throw new Error("network must not be reached");
        },
      }),
    ).rejects.toThrow(
      "CSP for / does not match the exact document policy",
    );
  });

  it("requires the redirect contract's exact raw Location value", async () => {
    await expect(
      verifyProbeResponse({
        probe: {
          pathname: "/index.html",
          expectedStatus: 307,
          expectedLocation: "/",
        },
        response: new Response(null, {
          status: 307,
          headers: { Location: "https://qrwarden.example/" },
        }),
      }),
    ).rejects.toThrow("unexpected redirect location");
  });

  it("rejects files outside the closed artifact contract before networking", async () => {
    const { dist, contract } = await fixture();
    await writeFile(path.join(dist, "unexpected.txt"), "not in the contract\n");
    await expect(
      verifyCloudflareLive({
        origin: "https://qrwarden.example",
        distDirectory: dist,
        contractFile: contract,
        expectedRelease: release,
        fetchImplementation: () => {
          throw new Error("network must not be reached");
        },
      }),
    ).rejects.toThrow("unexpected.txt maps to 0 live artifact classes");
  });

  it("does not echo credentials or raw fetch errors", async () => {
    const { dist, contract } = await fixture();
    const secret = "sentinel-access-secret";
    let error: unknown;
    try {
      await verifyCloudflareLive({
        origin: preview,
        accessPreviewOrigin: preview,
        distDirectory: dist,
        contractFile: contract,
        expectedRelease: release,
        accessClientId: "sentinel-access-id",
        accessClientSecret: secret,
        fetchImplementation: () => {
          throw new Error(`transport included ${secret}`);
        },
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toBe("Error: /404 request failed");
    expect(String(error)).not.toContain(secret);
  });

  it("rejects unsafe identity, origin, Access, override, and header inputs", () => {
    expect(() => assertOrigin("http://qrwarden.example")).toThrow("bare HTTPS origin");
    expect(() => assertOrigin("https://qrwarden.example:8443")).toThrow("bare HTTPS origin");
    expect(() => assertExpectedRelease(`v0.1.0+${"0".repeat(40)}`)).toThrow("nonzero");
    expect(() => buildRequestHeaders({ accessClientId: "only-id" })).toThrow("both Cloudflare Access");
    expect(() =>
      buildRequestHeaders({
        accessClientId: "access-id.example",
        accessClientSecret: "secret\u0000value",
      })
    ).toThrow("bounded visible-ASCII");
    expect(() => buildRequestHeaders({ workerName: "qrwarden" })).toThrow("supplied together");
    expect(() =>
      buildRequestHeaders({
        workerName: "qrwarden",
        versionId: "not-a-version",
      })
    ).toThrow("version ID");
    expect(() => parseHeaderRules("/assets/*/nested\n  X-Test: one\n")).toThrow(
      "unsupported _headers route",
    );
    expect(() => parseHeaderRules("/assets/*.js/nested\n  X-Test: one\n")).toThrow(
      "unsupported _headers route",
    );
    expect(() => parseHeaderRules("/assets/**\n  X-Test: one\n")).toThrow(
      "unsupported _headers route",
    );
    expect(() => parseHeaderRules("/assets/app-*.js\n  X-Test: one\n")).toThrow(
      "unsupported _headers route",
    );
    const rules = parseHeaderRules("/*\n  X-Test: one\n/asset\n  X-Test: two\n");
    expect(() => expectedHeadersForPath(rules, "/asset")).toThrow("multiple _headers values");
  });

  it.each([
    ["Content-Type", "text/javascript; charset=utf-8"],
    ["Content-Type", "text/css"],
    ["Content-Type", "text/html"],
    ["Content-Type", "application/wasm"],
    ["Content-Type", "image/svg+xml"],
    ["Content-Length", "13"],
    ["Content-Disposition", "attachment"],
    ["Location", "/"],
    ["Refresh", "0; url=/"],
    ["Link", "</app.js>; rel=preload"],
    ["Cache-Control", "public, immutable"],
    ["Cache-Control", "max-age=31536000"],
    ["Cache-Control", "s-maxage=3600"],
    ["Cache-Control", "max-age=0, stale-while-revalidate=60"],
    ["Expires", "Fri, 31 Dec 2099 23:59:59 GMT"],
    ["CDN-Cache-Control", "max-age=60"],
    ["Cloudflare-CDN-Cache-Control", "public"],
  ])("rejects a missing resource that inherits %s %s", async (name, value) => {
    await expect(verifyProbeResponse({
      probe: { pathname: "/assets/missing.js", expectedStatus: 404 },
      response: new Response("", { status: 404, headers: { [name]: value } }),
    })).rejects.toThrow("asset headers on a missing resource");
  });

  it("requires a zero-byte Workers 404 even for plain text and control paths", async () => {
    for (const pathname of ["/_headers", "/absent", "/assets/absent.js.map"]) {
      const probe = { pathname, expectedStatus: 404 };
      for (const body of ["x", "Not found\n", "<!doctype html>", "/*\n  X-Probe: value\n"]) {
        await expect(verifyProbeResponse({ probe, response: new Response(body, { status: 404 }) }))
          .rejects.toThrow("exceeds 0 bytes");
      }
      for (const cache of ["no-store", "no-cache, must-revalidate", "public, max-age=0, must-revalidate"]) {
        const response = new Response("", { status: 404, headers: { "Cache-Control": cache } });
        await expect(verifyProbeResponse({ probe, response })).resolves.toBeUndefined();
      }
    }
  });

  it("limits immutable caching and script type to published paths", async () => {
    const rules = parseHeaderRules(await readFile(generatedHeadersFixture, "utf8"));
    const missing = expectedHeadersForPath(rules, "/assets/not-here-12345678.js");
    expect(missing.has("content-type")).toBe(false);
    expect(missing.has("cache-control")).toBe(false);
    const catchAll = rules.find(({ pattern }: { pattern: string }) => pattern === "/*");
    expect(catchAll?.detachments).toEqual([
      "nel",
      "report-to",
      "reporting-endpoints",
    ]);
    const hashedScript = expectedHeadersForPath(rules, "/assets/app-abcdefgh.js");
    expect(hashedScript.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(hashedScript.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const hashedStylesheet = expectedHeadersForPath(rules, "/assets/app-abcdefgh.css");
    expect(hashedStylesheet.has("content-type")).toBe(false);
    expect(hashedStylesheet.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const outsideAssets = expectedHeadersForPath(rules, "/other/x.js");
    expect(outsideAssets.has("content-type")).toBe(false);
    expect(outsideAssets.has("cache-control")).toBe(false);
  });

  it("fails closed on NEL, Report-To, and Reporting-Endpoints in any casing", async () => {
    const reportingHeaderSets: Record<string, string>[] = [
      { NEL: '{"report_to":"cf-nel","max_age":604800}' },
      { "report-to": '{"group":"cf-nel","endpoints":[{"url":"https://a.nel.cloudflare.com/report"}]}' },
      { "Reporting-Endpoints": 'cf-nel="https://a.nel.cloudflare.com/report"' },
    ];
    for (const headers of reportingHeaderSets) {
      await expect(
        verifyProbeResponse({
          probe: { pathname: "/", expectedStatus: 200 },
          response: new Response("ok\n", { status: 200, headers }),
        }),
      ).rejects.toThrow("generated Pages detach rule did not remove it");
    }
    await expect(
      verifyProbeResponse({
        probe: { pathname: "/missing", expectedStatus: 404 },
        response: new Response("Not found\n", {
          status: 404,
          headers: { "Report-To": '{"endpoints":[{"url":"https://a.nel.cloudflare.com/report"}]}' },
        }),
      }),
    ).rejects.toThrow("verification fails closed");
  });

  it("forbids reporting headers in committed _headers expectations", () => {
    for (const name of ["NEL", "Report-To", "reporting-endpoints"]) {
      expect(() => parseHeaderRules(`/*\n  ${name}: cf-nel\n`)).toThrow(
        `reporting header ${name} is forbidden in _headers at line 2`,
      );
    }
  });

  it("allows only reporting-header detachments and applies them in rule order", () => {
    const detach = parseHeaderRules(
      "/asset\n  ! NEL\n  ! Report-To\n  ! Reporting-Endpoints\n",
    );
    const inherited = {
      pattern: "/*",
      headers: [
        ["nel", "injected"],
        ["report-to", "injected"],
        ["reporting-endpoints", "injected"],
        ["x-test", "retained"],
      ],
      detachments: [],
    };
    const resolved = expectedHeadersForPath([inherited, ...detach], "/asset");
    expect(resolved).toEqual(new Map([["x-test", "retained"]]));

    for (const source of [
      "/*\n  ! Content-Security-Policy\n",
      "/*\n  !NEL\n",
      "/*\n  ! NEL: value\n",
      "/*\n  ! NEL\n  ! nel\n",
    ]) {
      expect(() => parseHeaderRules(source)).toThrow();
    }
  });

  it("rejects live reporting headers even when committed expectations declare them", async () => {
    const value = '{"report_to":"cf-nel","max_age":604800}';
    await expect(
      verifyProbeResponse({
        probe: {
          pathname: "/",
          expectedStatus: 200,
          expectedHeaders: new Map([["nel", value]]),
        },
        response: new Response("ok\n", { status: 200, headers: { NEL: value } }),
      }),
    ).rejects.toThrow("generated Pages detach rule did not remove it");
  });

  it("fails the live run when Cloudflare injects reporting headers on a probe", async () => {
    const { dist, contract, bodies } = await fixture();
    await expect(
      verifyCloudflareLive({
        origin: "https://qrwarden.example",
        distDirectory: dist,
        contractFile: contract,
        expectedRelease: release,
        fetchImplementation: (input: URL | RequestInfo) => {
          const url = new URL(input.toString());
          const response = responseFor(url.pathname, bodies);
          response.headers.set("NEL", '{"report_to":"cf-nel","max_age":604800}');
          return Promise.resolve(response);
        },
      }),
    ).rejects.toThrow("generated Pages detach rule did not remove it");
  });
});
