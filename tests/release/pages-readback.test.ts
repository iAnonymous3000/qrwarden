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
  { id: "unknown-path", pathname: "/assets/absent.js", expectedStatus: 404 },
];
const policies = {
  nel: JSON.stringify({ report_to: "cf-nel", success_fraction: 0, max_age: 604800 }),
  "report-to": JSON.stringify({
    group: "cf-nel", max_age: 604800, endpoints: [{ url: "https://a.nel.cloudflare.com/report/v4?s=example" }],
  }),
};
function app(headers: Record<string, string> = {}) {
  return new Response("app", { headers: {
    "content-type": html, "content-security-policy": "strict", "x-qrwarden-release": release, ...headers,
  } });
}

async function get(route: string) {
  if (route === "/") return app(policies);
  if (route.endsWith(".html")) {
    return new Response(null, { status: 308, headers: { location: route === "/index.html" ? "/" : "/404" } });
  }
  return new Response(missing, { status: route === "/404" ? 200 : 404, headers: { "content-type": html } });
}

describe("development Pages readback", () => {
  it("compares the entire deployment after the previous version retires", async () => {
    const pause = vi.fn();
    const request = vi.fn(get).mockResolvedValueOnce(app({ "x-qrwarden-release": "previous" }));
    await expect(verifyPagesDeployment({
      probes, expectedRelease: release, get: request, pause, attempts: 2,
    })).resolves.toEqual({ routes: 8, reportingCount: 1 });
    expect(pause).toHaveBeenCalledOnce();
    expect(request.mock.calls.flat()).toEqual(["/", "/", ...pagesProbes(probes).map(
      (probe: { pathname: string }) => probe.pathname,
    )]);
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
      ...policies, nel: policies.nel.replace("{", '{"failure_fraction":1,'),
    }))).resolves.toBe(true);
    await expect(verifyProbeResponse({ probe: document, response: app(policies) })).rejects.toThrow("reporting");
    for (const change of [
      { nel: policies.nel.replace('":0', '":1') },
      { nel: policies.nel.replace("{", '{"failure_fraction":0.5,') },
      { nel: policies.nel.replace("{", '{"include_subdomains":true,') },
      { nel: policies.nel.replace("604800", "31536000") },
      { "report-to": policies["report-to"].replace("604800", "31536000") },
      { "report-to": policies["report-to"].replace("?s=", "?another=") },
      { "report-to": policies["report-to"].replace("cloudflare.com", "example.org") },
      { "reporting-endpoints": "unknown" },
      { "content-security-policy": "other" },
    ]) {
      await expect(verifyPagesResponse(document, app({ ...policies, ...change }))).rejects.toThrow();
    }
  });

  it.each([
    [200, "app", html, "public, max-age=0"],
    [404, "app", html, "no-cache"],
    [404, "inert 404", "text/javascript", "no-cache"],
    [404, "inert 404", html, "public, max-age=31536000"],
    [404, "inert 404", html, "immutable"],
  ] as const)("rejects fallback drift on a missing asset %#", async (status, body, type, cache) => {
    const request = async (route: string) => route === "/assets/absent.js"
      ? new Response(body, { status, headers: { "content-type": type, "cache-control": cache } })
      : get(route);
    await expect(verifyPagesDeployment({ probes, expectedRelease: release, get: request })).rejects.toThrow();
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
