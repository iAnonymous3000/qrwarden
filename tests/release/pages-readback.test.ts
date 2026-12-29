import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { readTestedDistribution } from "../../scripts/release/ci-evidence.mjs";
import { validatePagesWorkflow } from "../../scripts/release/validate-workflows.mjs";
import { verifyProbeResponse } from "../../scripts/release/verify-cloudflare-live.mjs";
import {
  pagesProbes, readPagesEvidence, verifyPagesDeployment, verifyPagesResponse,
} from "../../scripts/release/verify-pages.mjs";
import { digest, jobPath, jobs, ref, refPath, run, runPath, runs, sha } from "./ci-fixture";

const release = `v0.1.0+${"a".repeat(40)}`;
const previous = `v0.1.0+${"b".repeat(40)}`;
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

const ciPath = runPath.replace("/actions/runs", "/actions/workflows/314134110/runs");
const pending = { ...run, status: "in_progress", conclusion: null };

function scheduled() {
  const env = {
    GITHUB_EVENT_NAME: "schedule", GITHUB_REF: "refs/heads/main", GITHUB_REPOSITORY_ID: "1302208593",
    GITHUB_SHA: sha, QRWARDEN_COMMIT: sha,
  };
  const replies = new Map<string, unknown>([[ciPath, runs], [jobPath, jobs], [refPath, ref]]);
  const read = vi.fn(async (endpoint: string) => {
    if (!replies.has(endpoint)) throw new Error("unexpected endpoint " + endpoint);
    return replies.get(endpoint);
  });
  return { preflight: true, env, replies, read, pause: vi.fn() };
}

describe("scheduled Pages evidence", () => {
  it("waits for an in-flight exact push before install and rechecks the same proof after the build", async () => {
    const options = scheduled();
    options.read.mockResolvedValueOnce({ ...runs, workflow_runs: [pending] });
    const proof = await readPagesEvidence(sha, options);
    expect(proof).toEqual({ attempt: "11/2", digest });
    expect(options.pause).toHaveBeenCalledExactlyOnceWith(60_000);
    expect(options.read.mock.calls.flat()).toEqual([ciPath, refPath, ciPath, jobPath, refPath]);
    const env = { ...options.env, QRWARDEN_PAGES_ATTEMPT: proof.attempt, QRWARDEN_PAGES_DIGEST: proof.digest };
    for (const event of ["schedule", "workflow_run"]) {
      const verify = (change: Record<string, string>) => readPagesEvidence(sha, {
        ...options, preflight: false, env: { ...env, GITHUB_EVENT_NAME: event, ...change },
      });
      await expect(verify({})).resolves.toEqual(proof);
      await expect(verify({ QRWARDEN_PAGES_ATTEMPT: "11/1" })).rejects.toThrow("changed");
      await expect(verify({ QRWARDEN_PAGES_DIGEST: "c".repeat(64) })).rejects.toThrow("changed");
      await expect(verify({ QRWARDEN_PAGES_DIGEST: "" })).rejects.toThrow("changed");
    }
    await expect(readPagesEvidence(sha, { env: {}, read: options.read })).resolves.toEqual(proof);
  });

  it("bounds the scheduled wait and never waits for CI in push follow-ups or release checks", async () => {
    const options = scheduled();
    options.replies.set(ciPath, { ...runs, workflow_runs: [pending] });
    await expect(readPagesEvidence(sha, options)).rejects.toThrow("has not finished");
    expect(options.pause).toHaveBeenCalledTimes(16);
    options.pause.mockClear();
    await expect(readTestedDistribution(sha, options.read)).rejects.toThrow("has not finished");
    await expect(readPagesEvidence(sha, { ...options, preflight: false })).rejects.toThrow("has not finished");
    options.env.GITHUB_EVENT_NAME = "workflow_run";
    await expect(readPagesEvidence(sha, options)).rejects.toThrow("has not finished");
    expect(options.pause).not.toHaveBeenCalled();
  });

  it("refuses a stale main, ambiguous, failed, absent or foreign CI without waiting", async () => {
    const options = scheduled();
    for (const workflows of [
      [], [pending, run], [{ ...run, conclusion: "failure" }], [{ ...pending, repository: { id: 1 } }],
      [{ ...pending, event: "workflow_dispatch" }], [{ ...pending, head_sha: "c".repeat(40) }],
      [{ ...pending, status: "unknown" }], [{ ...pending, conclusion: "cancelled" }],
    ]) {
      options.replies.set(ciPath, { total_count: workflows.length, workflow_runs: workflows });
      await expect(readPagesEvidence(sha, options)).rejects.toThrow("main push CI run");
    }
    options.replies.set(refPath, { ...ref, object: { type: "commit", sha: "c".repeat(40) } });
    for (const workflow of [run, pending]) {
      options.replies.set(ciPath, { ...runs, workflow_runs: [workflow] });
      await expect(readPagesEvidence(sha, options)).rejects.toThrow("main no longer points");
    }
    expect(options.pause).not.toHaveBeenCalled();
  });

  it("rejects untrusted preflight inputs before any request", async () => {
    const options = scheduled();
    for (const change of [
      { GITHUB_EVENT_NAME: "push" }, { GITHUB_REF: "refs/heads/other" }, { GITHUB_REPOSITORY_ID: "2" },
      { GITHUB_SHA: "c".repeat(40) }, { QRWARDEN_COMMIT: "c".repeat(40) },
    ]) {
      await expect(readPagesEvidence(sha, { ...options, env: { ...options.env, ...change } }))
        .rejects.toThrow("exact main checkout");
    }
    expect(options.read).not.toHaveBeenCalled();
  });
});

describe("development Pages readback", () => {
  it("compares the entire deployment after the previous version retires", async () => {
    const pause = vi.fn();
    const request = vi.fn(get).mockResolvedValueOnce(app({ "x-qrwarden-release": previous }));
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
    const stale = () => app({ "x-qrwarden-release": previous });
    const pause = vi.fn();
    await expect(verifyPagesDeployment({
      probes, expectedRelease: release, get: async () => stale(), attempts: 33, pause,
    })).rejects.toThrow(`not serving ${release} (observed ${previous})`);
    expect(pause).toHaveBeenCalledTimes(32);
    expect(pause).toHaveBeenLastCalledWith(15_000);
    const request = vi.fn(get).mockResolvedValueOnce(app()).mockResolvedValueOnce(stale());
    await expect(verifyPagesDeployment({
      probes, expectedRelease: release, get: request, attempts: 3, afterPush: true,
    })).rejects.toThrow("unexpected x-qrwarden-release");
    expect(request).toHaveBeenCalledTimes(2);
  });

  function assetReadback(...responses: Response[]) {
    const asset = { ...document, id: "asset", pathname: "/asset" };
    const request = vi.fn(async (route: string) => route === asset.pathname ? responses.shift() ?? app() : get(route));
    return {
      probes: [document, asset, ...probes.slice(1)], expectedRelease: release, afterPush: true,
      get: request, pause: vi.fn(), warn: vi.fn(),
    };
  }

  it("repeats the entire publication check once for isolated marker lag and logs both revisions", async () => {
    const options = assetReadback(app({ "x-qrwarden-release": previous }));
    const routes = options.probes.map(({ pathname }) => pathname);
    await expect(verifyPagesDeployment(options)).resolves.toEqual({ routes: routes.length, reportingCount: 1 });
    expect(options.get.mock.calls.flat()).toEqual(["/", ...routes, ...routes]);
    expect(options.pause).toHaveBeenCalledExactlyOnceWith(15_000);
    expect(options.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`observed ${previous}, expected ${release}`));
  });

  it("fails on persistent drift and never retries it outside publication", async () => {
    for (const afterPush of [true, false]) {
      const stale = () => app({ "x-qrwarden-release": previous });
      const options = assetReadback(stale(), stale());
      await expect(verifyPagesDeployment({ ...options, afterPush })).rejects.toThrow(previous);
      expect(options.pause).toHaveBeenCalledTimes(afterPush ? 1 : 0);
    }
  });

  it("rejects drift on two assets or a simultaneous body or policy error without waiting", async () => {
    const stale = { "x-qrwarden-release": previous };
    for (const response of [
      new Response("old", { headers: app(stale).headers }), app({ ...stale, "content-security-policy": "wrong" }),
      app({ ...stale, "reporting-endpoints": "unapproved" }),
    ]) {
      const options = assetReadback(response);
      await expect(verifyPagesDeployment(options)).rejects.toThrow(/body differs|content-security-policy|reporting/u);
      expect(options.pause).not.toHaveBeenCalled();
    }
    const options = assetReadback(app(stale), app(stale));
    options.probes.splice(2, 0, { ...document, pathname: "/other" });
    const request = async (route: string) => route === "/other" ? app(stale) : options.get(route);
    await expect(verifyPagesDeployment({ ...options, get: request })).rejects.toThrow("/other");
    expect(options.pause).not.toHaveBeenCalled();
  });

  it("rejects missing and untrusted markers immediately without copying arbitrary input into CI output", async () => {
    for (const root of [true, false]) {
      const untrusted = "::warning::untrusted";
      for (const marker of [untrusted, "v0.1.0+" + "a".repeat(41), null]) {
        const response = app();
        if (marker === null) response.headers.delete("x-qrwarden-release");
        else response.headers.set("x-qrwarden-release", marker);
        const options = assetReadback(response);
        if (root) options.get.mockResolvedValueOnce(response);
        const error = await verifyPagesDeployment({ ...options, attempts: 3 }).catch((reason: Error) => reason);
        expect(error).toBeInstanceOf(Error);
        expect(String(error)).toContain(marker === null ? "missing" : "unrecognized");
        if (marker) expect(String(error)).not.toContain(marker);
        expect(options.pause).not.toHaveBeenCalled();
        expect(options.warn).not.toHaveBeenCalled();
      }
    }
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

  it("pins both readback triggers, guards, preflight and exact tested build with read-only permissions", async () => {
    const text = await readFile(new URL("../../.github/workflows/pages-readback.yml", import.meta.url), "utf8");
    expect(validatePagesWorkflow(text)).toEqual([]);
    for (const replace of [
      "workflow_run:", "schedule:", "17 */6", "contents: read", "head_repository.id", "workflow_id",
      "head_sha", "'success'", "'push'", "'workflow_run'", "'schedule'", "repository_id", "refs/heads/main",
      "cancel-in-progress: false", "pages-readback-", "--preflight", "$GITHUB_OUTPUT", "id: tested",
      "steps.tested.outputs.digest", "steps.tested.outputs.attempt", "run: npm run verify:pages",
      "persist-credentials: false", "package-manager-cache: false", ".nvmrc",
    ]) expect(validatePagesWorkflow(text.replace(replace, "unsafe"))).not.toEqual([]);
    expect(validatePagesWorkflow(text.replace("schedule:", "workflow_dispatch:\n  schedule:"))).not.toEqual([]);
    expect(validatePagesWorkflow(text.replace("id: tested", "id: tested\n        if: false"))).not.toEqual([]);
    expect(validatePagesWorkflow(text.replace("steps:", "permissions: write-all\n    steps:"))).not.toEqual([]);
    expect(validatePagesWorkflow(text.replace("steps:", "steps:\n      - run: npm ci"))).not.toEqual([]);
    expect(validatePagesWorkflow(text + "\n  push:\n")).not.toEqual([]);
  });
});
