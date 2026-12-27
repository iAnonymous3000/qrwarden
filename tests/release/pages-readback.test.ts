import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { validatePagesWorkflow } from "../../scripts/release/validate-workflows.mjs";
import { verifyProbeResponse } from "../../scripts/release/verify-cloudflare-live.mjs";
import { pagesProbes, verifyPagesDeployment, verifyPagesResponse } from "../../scripts/release/verify-pages.mjs";

const release = `v0.1.0+${"a".repeat(40)}`;
const html = "text/html; charset=utf-8";
const missing = Buffer.from("inert 404");
const document = {
  id: "document", expectedStatus: 200, expectedBody: Buffer.from("app"), expectedMediaType: html,
  pathname: "/", expectedHeaders: new Map([["x-qrwarden-release", release], ["content-security-policy", "strict"]]),
};
const probes = [
  document,
  { id: "not-found", pathname: "/404", expectedStatus: 200, expectedBody: missing, expectedMediaType: html },
  { id: "index-redirect", pathname: "/index.html", expectedStatus: 307, expectedLocation: "/" },
  { id: "index-redirect", pathname: "/index.html?qrwarden_probe=1", expectedStatus: 307, expectedLocation: "/?qrwarden_probe=1" },
  { id: "not-found-redirect", pathname: "/404.html", expectedStatus: 307, expectedLocation: "/404" },
  { id: "not-found-redirect", pathname: "/404.html?qrwarden_probe=1", expectedStatus: 307, expectedLocation: "/404?qrwarden_probe=1" },
  { id: "unknown-path", pathname: "/assets/absent.js", expectedStatus: 404 },
  { id: "unknown-path", pathname: "/assets/qrwarden-live-probe-missing.css", expectedStatus: 404 },
  { id: "unknown-path", pathname: "/assets/qrwarden-live-probe-missing.wasm", expectedStatus: 404 },
  { id: "unknown-path", pathname: "/qrwarden-live-probe-missing/nested", expectedStatus: 404 },
];
const nel = { report_to: "cf-nel", success_fraction: 0, max_age: 604800 };
const reportTo = {
  group: "cf-nel", max_age: 604800, endpoints: [{ url: "https://a.nel.cloudflare.com/report/v4?s=example" }],
};
const policies = { nel: JSON.stringify(nel), "report-to": JSON.stringify(reportTo) };
function app(headers: Record<string, string> = {}) {
  return new Response("app", { headers: {
    "content-type": html, "content-security-policy": "strict", "x-qrwarden-release": release, ...headers,
  } });
}

async function get(route: string) {
  if (route === "/") return app(policies);
  const url = new URL(route, "https://qrwarden.pages.dev");
  if (url.pathname.endsWith(".html")) {
    const location = (url.pathname === "/index.html" ? "/" : "/404") + url.search;
    return new Response(null, { status: 308, headers: { location } });
  }
  return new Response(missing, {
    status: route === "/404" ? 200 : 404, headers: { "content-type": html, "cache-control": "no-store" },
  });
}

describe("development Pages readback", () => {
  it("compares the entire deployment after the previous version retires", async () => {
    const pause = vi.fn();
    const request = vi.fn(get).mockResolvedValueOnce(app({ "x-qrwarden-release": "previous" }));
    await expect(verifyPagesDeployment({
      probes, expectedRelease: release, get: request, pause, attempts: 2,
    })).resolves.toEqual({ routes: probes.length, reportingCount: 1 });
    expect(pause).toHaveBeenCalledOnce();
    expect(request.mock.calls.flat()).toEqual(["/", "/", ...probes.map((probe) => probe.pathname)]);
  });

  it("preserves queries on both permanent HTML redirects and rejects a dropped query", async () => {
    const redirects = pagesProbes(probes).filter((probe: { pathname: string }) => probe.pathname.includes("?"));
    expect(redirects).toHaveLength(2);
    for (const probe of redirects) {
      expect(probe.expectedStatus).toBe(308);
      const response = new Response(null, { status: 308, headers: { location: probe.expectedLocation.split("?")[0] } });
      await expect(verifyPagesResponse(probe, response)).rejects.toThrow("unexpected redirect location");
    }
  });

  it("limits waiting to previous versions and refuses a mixed deployment", async () => {
    const stale = () => app({ "x-qrwarden-release": "old" });
    await expect(verifyPagesDeployment({
      probes, expectedRelease: release, get: async () => stale(),
    })).rejects.toThrow("not serving");
    const request = vi.fn(get).mockResolvedValueOnce(app()).mockResolvedValueOnce(stale());
    await expect(verifyPagesDeployment({
      probes, expectedRelease: release, get: request, attempts: 3,
    })).rejects.toThrow("unexpected x-qrwarden-release");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("allows only the disclosed Cloudflare failure policy on the development site", async () => {
    await expect(verifyPagesResponse(document, app())).resolves.toBe(false);
    await expect(verifyPagesResponse(document, app(policies))).resolves.toBe(true);
    await expect(verifyPagesResponse(document, app({
      ...policies, nel: JSON.stringify({ ...nel, failure_fraction: 1 }),
    }))).resolves.toBe(true);
    await expect(verifyProbeResponse({ probe: document, response: app(policies) })).rejects.toThrow("reporting");
    for (const change of [
      { nel: JSON.stringify({ ...nel, success_fraction: 1 }) },
      { nel: JSON.stringify({ ...nel, failure_fraction: 0.5 }) },
      { nel: JSON.stringify({ ...nel, include_subdomains: true }) },
      { nel: JSON.stringify({ ...nel, max_age: 31536000 }) },
      { "report-to": JSON.stringify({ ...reportTo, max_age: 31536000 }) },
      { "report-to": JSON.stringify({ ...reportTo, include_subdomains: true }) },
      { "report-to": JSON.stringify({ ...reportTo, endpoints: [...reportTo.endpoints, { url: "https://example.org" }] }) },
      { "report-to": JSON.stringify({ ...reportTo, endpoints: [{ url: "https://a.nel.cloudflare.com/report/v4?another=example" }] }) },
      { "report-to": JSON.stringify({ ...reportTo, endpoints: [{ url: "https://a.nel.example.org/report/v4?s=example" }] }) },
      { "reporting-endpoints": "unknown" },
      { "content-security-policy": "other" },
    ]) {
      await expect(verifyPagesResponse(document, app({ ...policies, ...change }))).rejects.toThrow();
    }
  });

  it.each([
    [200, "app", html, "public, max-age=0"],
    [404, "", html, "no-store"],
    [404, "app", html, "no-store"],
    [404, "inert 404", "text/javascript", "no-store"],
    [404, "inert 404", html, "no-cache"],
    [404, "inert 404", html, "public, max-age=31536000"],
    [404, "inert 404", html, "immutable"],
  ] as const)("rejects fallback drift on a missing asset %#", async (status, body, type, cache) => {
    const request = async (route: string) => route === "/assets/absent.js"
      ? new Response(body, { status, headers: { "content-type": type, "cache-control": cache } })
      : get(route);
    await expect(verifyPagesDeployment({ probes, expectedRelease: release, get: request })).rejects.toThrow();
  });

  it("requires explicit no-store without an expiry date on the Pages fallback", async () => {
    for (const headers of [
      { "content-type": html },
      { "content-type": html, "cache-control": "no-store", expires: "Fri, 31 Dec 2099 23:59:59 GMT" },
    ] as const) {
      const request = async (route: string) => route === "/assets/absent.js"
        ? new Response(missing, { status: 404, headers })
        : get(route);
      await expect(verifyPagesDeployment({ probes, expectedRelease: release, get: request }))
        .rejects.toThrow("asset headers on a missing resource");
    }
  });

  it("only reads back a trusted completed push without write permissions, caches or artifacts", async () => {
    const text = await readFile(new URL("../../.github/workflows/pages-readback.yml", import.meta.url), "utf8");
    expect(validatePagesWorkflow(text)).toEqual([]);
    for (const replace of [
      "workflow_run:", "contents: read", "head_repository.id", "workflow_id", "head_sha", "'success'",
      "'push'", "run: npm run verify:pages", "persist-credentials: false", "package-manager-cache: false",
    ]) expect(validatePagesWorkflow(text.replace(replace, "unsafe"))).not.toEqual([]);
    expect(validatePagesWorkflow(text + "\n  push:\n")).not.toEqual([]);
  });
});
