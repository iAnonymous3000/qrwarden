// Read back only the unsigned development site. This is intentionally separate
// from signed Workers verification, which permits no reporting endpoints.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { readTestedDistribution, requireSameEvidence } from "./ci-evidence.mjs";
import { generateDistFilesManifest } from "./generate-dist-files-manifest.mjs";
import { github } from "./pages-ci.mjs";
import { assertCommit, isReleaseCommand, sha256 } from "./release-contract.mjs";
import { buildRequestHeaders, loadLiveProbes, verifyProbeResponse } from "./verify-cloudflare-live.mjs";

const ORIGIN = "https://qrwarden.pages.dev";

function disclosedReporting(headers) {
  if (!headers.has("nel") && !headers.has("report-to")) return false;
  const nel = JSON.parse(headers.get("nel"));
  const report = JSON.parse(headers.get("report-to"));
  const endpoint = report?.endpoints?.[0]?.url;
  // NEL defaults to reporting all eligible failures. Match the reviewed
  // seven-day, origin-only policy, including that implicit default.
  if (nel?.report_to !== "cf-nel" || nel.success_fraction !== 0 ||
      (nel.failure_fraction !== undefined && nel.failure_fraction !== 1) ||
      nel.max_age !== 604800 || report?.max_age !== nel.max_age || report.group !== "cf-nel" ||
      [nel, report].some((policy) => policy.include_subdomains !== undefined && policy.include_subdomains !== false) ||
      !Array.isArray(report.endpoints) || report.endpoints.length !== 1 ||
      typeof endpoint !== "string" || !/^https:\/\/a\.nel\.cloudflare\.com\/report\/v4\?s=[^&#\s]+$/u.test(endpoint)) {
    throw new Error("unrecognized development reporting policy");
  }
  return true;
}

export async function verifyPagesResponse(probe, response) {
  const reporting = disclosedReporting(response.headers);
  if (reporting) {
    // Only remove the two validated development headers from this copy.
    // Reporting-Endpoints and every other unexpected policy still fail.
    const headers = new Headers(response.headers);
    headers.delete("nel");
    headers.delete("report-to");
    response = new Response(response.body, { status: response.status, headers });
  }
  await verifyProbeResponse({ probe, response });
  return reporting;
}

export function pagesProbes(probes) {
  const missing = probes.find((probe) => probe.id === "not-found");
  if (!missing?.expectedBody) throw new Error("missing verified 404 document");
  const routes = [
    ...probes,
    { pathname: "/404.html", expectedStatus: 308, expectedLocation: "/404" },
    { pathname: "/assets/qrwarden-live-probe-missing.css", expectedStatus: 404 },
    { pathname: "/assets/qrwarden-live-probe-missing.wasm", expectedStatus: 404 },
    { pathname: "/qrwarden-live-probe-missing/nested", expectedStatus: 404 },
  ];
  return routes.map((probe) => {
    // Pages canonicalizes HTML with a permanent redirect. Workers uses 307.
    if (probe.id === "index-redirect") return { ...probe, expectedStatus: 308 };
    if (probe.expectedStatus === 404) {
      return { ...probe, expectedBody: missing.expectedBody, expectedMediaType: missing.expectedMediaType };
    }
    return probe;
  });
}

async function request(pathname) {
  return fetch(ORIGIN + pathname, {
    headers: buildRequestHeaders(),
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
}

export async function verifyPagesDeployment({
  probes, expectedRelease, get = request, attempts = 1, pause = delay,
}) {
  // Retry only a previous deployment. Once the target revision is visible a
  // mixed tree, a fallback document or a wrong header is a hard failure.
  for (let attempt = 1; ; attempt++) {
    const root = await get("/");
    await root.body?.cancel();
    if (root.status !== 200) throw new Error(`Pages root returned ${root.status}`);
    if (root.headers.get("x-qrwarden-release") === expectedRelease) break;
    if (attempt >= attempts) throw new Error(`Pages is not serving ${expectedRelease}`);
    await pause(15_000);
  }
  const routes = pagesProbes(probes);
  let reportingCount = 0;
  for (const probe of routes) {
    if (await verifyPagesResponse(probe, await get(probe.pathname))) reportingCount++;
  }
  return { routes: routes.length, reportingCount };
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const commit = assertCommit(execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim());
  const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const expectedRelease = `v${version}+${commit}`;
  const files = { distDirectory: path.join(root, "dist"), contractFile: path.join(root, "release/artifact-contract.json") };
  const evidence = await readTestedDistribution(commit, github);
  const manifest = await generateDistFilesManifest(files);
  if (sha256(manifest) !== evidence.digest) throw new Error("local dist differs from push CI");
  const probes = await loadLiveProbes({ ...files, expectedRelease });
  const { routes, reportingCount } = await verifyPagesDeployment({
    probes, expectedRelease, attempts: process.env.GITHUB_EVENT_NAME === "workflow_run" ? 33 : 1,
  });
  requireSameEvidence(await readTestedDistribution(commit, github), evidence);
  process.stdout.write(`Verified ${routes} development routes at ${expectedRelease}, CI ${evidence.attempt}, ${evidence.digest}\n`);
  if (reportingCount > 0) {
    process.stdout.write(`Cloudflare failure reporting advertised on ${reportingCount} responses. Signed releases prohibit it.\n`);
  }
}

if (isReleaseCommand(import.meta)) await main();
