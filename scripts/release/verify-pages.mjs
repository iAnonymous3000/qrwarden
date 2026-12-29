// Read back only the unsigned development site. This is intentionally separate
// from signed Workers verification, which permits no reporting endpoints.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  MainPushInProgress, readTestedDistribution, requireMainHead, requireSameEvidence,
} from "./ci-evidence.mjs";
import { generateDistFilesManifest } from "./generate-dist-files-manifest.mjs";
import { PAGES_ORIGIN } from "./header-rules.mjs";
import { github } from "./pages-ci.mjs";
import { assertCommit, isReleaseCommand, sha256 } from "./release-contract.mjs";
import {
  buildRequestHeaders, describeReleaseMarker, loadLiveProbes, ReleaseMarkerMismatch, verifyProbeResponse,
} from "./verify-cloudflare-live.mjs";

const READBACK_EVENTS = ["workflow_run", "schedule"];

// Runs before npm install using only Node built-ins, and again after the
// rebuild. A timer can fire during CI. Never turn that race into a green skip
// or choose a baseline from the revision advertised by the live site.
export async function readPagesEvidence(commit, {
  preflight = false, env = process.env, read = github, pause = delay,
} = {}) {
  const automated = READBACK_EVENTS.includes(env.GITHUB_EVENT_NAME);
  if ((preflight || automated) && (!automated || env.GITHUB_SHA !== commit || env.QRWARDEN_COMMIT !== commit ||
      env.GITHUB_REF !== "refs/heads/main" || env.GITHUB_REPOSITORY_ID !== "1302208593")) {
    throw new Error("expected a Pages readback of this repository's exact main checkout");
  }
  const retries = preflight && env.GITHUB_EVENT_NAME === "schedule" ? 16 : 0;
  for (let attempt = 0; ; attempt++) {
    try {
      const evidence = await readTestedDistribution(commit, read);
      if (automated && !preflight) {
        requireSameEvidence(evidence, { attempt: env.QRWARDEN_PAGES_ATTEMPT, digest: env.QRWARDEN_PAGES_DIGEST });
      }
      return evidence;
    } catch (error) {
      if (!(error instanceof MainPushInProgress) || attempt >= retries) throw error;
      await requireMainHead(commit, read);
      await pause(60_000);
    }
  }
}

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
  return probes.map((probe) => {
    // Pages canonicalizes HTML with a permanent redirect. Workers uses 307.
    if (probe.expectedLocation !== undefined) return { ...probe, expectedStatus: 308 };
    if (probe.expectedStatus === 404) {
      return { ...probe, expectedBody: missing.expectedBody, expectedMediaType: missing.expectedMediaType };
    }
    return probe;
  });
}

async function request(pathname) {
  return fetch(PAGES_ORIGIN + pathname, {
    headers: buildRequestHeaders(),
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
}

export async function verifyPagesDeployment({
  probes, expectedRelease, get = request, attempts = 1, pause = delay, afterPush = false,
  warn = (message) => process.stderr.write(`::warning::${message}\n`),
}) {
  for (let attempt = 1; ; attempt++) {
    const root = await get("/");
    await root.body?.cancel();
    if (root.status !== 200) throw new Error(`Pages root returned ${root.status}`);
    const { valid, observed } = describeReleaseMarker(root.headers.get("x-qrwarden-release"));
    if (observed === expectedRelease) break;
    if (!valid || attempt >= attempts) {
      throw new Error(`Pages is not serving ${expectedRelease} (observed ${observed})`);
    }
    await pause(15_000);
  }
  const routes = pagesProbes(probes);
  // During publication one edge may lag on an otherwise identical asset.
  // Never combine passing routes from different sweeps. A wrong body, a
  // second mismatch or a problem with the root fails immediately.
  for (let sweep = 0; ; sweep++) {
    let drift;
    let reportingCount = 0;
    for (const probe of routes) {
      try {
        if (await verifyPagesResponse(probe, await get(probe.pathname))) reportingCount++;
      } catch (error) {
        if (!afterPush || sweep !== 0 || drift || probe.pathname === "/" || !probe.expectedBody ||
            !(error instanceof ReleaseMarkerMismatch) || !error.validMarker) throw error;
        drift = error;
      }
    }
    if (!drift) return { routes: routes.length, reportingCount };
    warn(`${drift.message}. Rechecking every route in 15 seconds.`);
    await pause(15_000);
  }
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const commit = assertCommit(execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim());
  const preflight = process.argv[2] === "--preflight";
  if (process.argv.length !== (preflight ? 3 : 2)) throw new Error("unexpected Pages readback arguments");
  const evidence = await readPagesEvidence(commit, { preflight });
  if (preflight) {
    process.stdout.write(`attempt=${evidence.attempt}\ndigest=${evidence.digest}\n`);
    return;
  }
  const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const expectedRelease = `v${version}+${commit}`;
  const files = { distDirectory: path.join(root, "dist"), contractFile: path.join(root, "release/artifact-contract.json") };
  const manifest = await generateDistFilesManifest(files);
  if (sha256(manifest) !== evidence.digest) throw new Error("local dist differs from push CI");
  const probes = await loadLiveProbes({ ...files, origin: PAGES_ORIGIN, expectedRelease, expectedManifestSha256: evidence.digest });
  const { routes, reportingCount } = await verifyPagesDeployment({
    probes, expectedRelease, attempts: READBACK_EVENTS.includes(process.env.GITHUB_EVENT_NAME) ? 33 : 1,
    afterPush: process.env.GITHUB_EVENT_NAME === "workflow_run",
  });
  requireSameEvidence(await readTestedDistribution(commit, github), evidence);
  process.stdout.write(`Verified ${routes} development routes at ${expectedRelease}, CI ${evidence.attempt}, ${evidence.digest}\n`);
  if (reportingCount > 0) {
    process.stdout.write(`Cloudflare failure reporting advertised on ${reportingCount} responses. Signed releases prohibit it.\n`);
  }
}

if (isReleaseCommand(import.meta)) await main();
