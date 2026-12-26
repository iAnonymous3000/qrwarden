// Cloudflare checks this file's SHA-256 outside the checkout before running it.
// Until GitHub approves the push, use only Node built-ins and skip npm install.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const repository = "iAnonymous3000/qrwarden";
const repositoryId = 1302208593;
const workflowId = 314134110; // .github/workflows/ci.yml
const pollMs = 60_000;
const waitMs = 16 * 60_000; // Reserve four minutes of the Pages limit for install and build.

function requireCheck(ok, message) {
  if (!ok) throw new Error("Pages deployment blocked: " + message);
}

export async function github(endpoint) {
  const response = await fetch("https://api.github.com/repos/" + repository + endpoint, {
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "QRWarden-Pages",
      "X-GitHub-Api-Version": "2026-03-10",
      "Cache-Control": "no-cache",
    },
  });
  requireCheck(response.ok, "GitHub returned HTTP " + response.status);
  return response.json();
}

function completeList(response, key) {
  const rows = response[key];
  requireCheck(Array.isArray(rows) && response.total_count === rows.length,
    "incomplete GitHub " + key);
  return rows;
}

function isSuccess(item) {
  return item.status === "completed" && item.conclusion === "success";
}

async function readRuns(sha, read) {
  const query = "/actions/runs?event=push&branch=main&head_sha=" + sha + "&per_page=100";
  const runs = completeList(await read(query), "workflow_runs");
  for (const run of runs) {
    requireCheck(
      run.repository?.id === repositoryId && run.head_repository?.id === repositoryId &&
      run.head_sha === sha && run.event === "push" && run.head_branch === "main" &&
      Number.isSafeInteger(run.id) && run.id > 0 &&
      Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0,
      "unexpected workflow run",
    );
    if (run.status === "completed") {
      requireCheck(isSuccess(run), "workflow " + run.id + " ended with " + run.conclusion);
    }
  }
  const ci = runs.filter((run) => run.workflow_id === workflowId);
  if (!ci.length || !runs.every(isSuccess)) return null;
  requireCheck(ci.length === 1 && ci[0].path === ".github/workflows/ci.yml",
    "ambiguous CI workflow");
  return runs;
}

async function verifiedDigest(sha, runs, read) {
  let digest;
  for (const run of runs) {
    const endpoint = "/actions/runs/" + run.id + "/attempts/" + run.run_attempt + "/jobs?per_page=100";
    const jobs = completeList(await read(endpoint), "jobs");
    requireCheck(jobs.length > 0 && jobs.every((job) => isSuccess(job) &&
      job.run_id === run.id && job.run_attempt === run.run_attempt &&
      job.head_sha === sha && job.head_branch === "main"), "missing, skipped or unsuccessful job");
    if (run.workflow_id !== workflowId) continue;
    const requiredJob = (name) => {
      const matches = jobs.filter((job) => job.name === name);
      requireCheck(matches.length === 1, "expected one " + name + " job");
      return matches[0];
    };
    const validate = requiredJob("validate");
    const browser = requiredJob("browser");
    const passed = (job, name) => job.steps.some((step) => step.name === name && isSuccess(step));
    requireCheck(
      passed(validate, "Validate source and unit/integration contracts") &&
      passed(validate, "Record the verified distribution") &&
      passed(browser, "Run production-serving browser checks"),
      "source, manifest or browser checks did not pass",
    );
    const proofs = browser.steps.filter((s) => s.name.startsWith("Verify Pages manifest "));
    requireCheck(proofs.length === 1 && isSuccess(proofs[0]), "missing successful manifest comparison");
    digest = /^Verify Pages manifest ([a-f0-9]{64})$/u.exec(proofs[0].name)?.[1];
    requireCheck(digest, "invalid distribution digest");
  }
  return digest;
}

async function requireCurrentMain(sha, read) {
  const ref = await read("/git/ref/heads/main");
  requireCheck(ref.ref === "refs/heads/main" && ref.object?.type === "commit" &&
    ref.object.sha === sha, "main no longer points to " + sha);
}

function attempts(runs) {
  return runs.map((run) => run.id + "/" + run.run_attempt).sort().join(",");
}

async function buildDistribution(sha) {
  const options = { stdio: "inherit", env: { ...process.env, QRWARDEN_COMMIT: sha } };
  execFileSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], options);
  execFileSync("npm", ["run", "build"], options);
  const { generateDistFilesManifest } = await import("./generate-dist-files-manifest.mjs");
  const manifest = await generateDistFilesManifest({
    distDirectory: path.resolve("dist"),
    contractFile: path.resolve("release/artifact-contract.json"),
  });
  return createHash("sha256").update(manifest).digest("hex");
}

export async function pagesBuild({
  env = process.env,
  checkout = () => execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  read = github,
  build = buildDistribution,
  now = Date.now,
  pause = sleep,
  log = (line) => process.stdout.write(line + "\n"),
} = {}) {
  const sha = env.CF_PAGES_COMMIT_SHA;
  requireCheck(
    env.CF_PAGES === "1" && env.CF_PAGES_BRANCH === "main" &&
    typeof sha === "string" && /^[a-f0-9]{40}$/u.test(sha) && checkout() === sha,
    "expected the Cloudflare Pages main checkout",
  );

  const deadline = now() + waitMs;
  let runs = await readRuns(sha, read);
  while (runs === null) {
    requireCheck(now() + pollMs <= deadline, "timed out waiting for GitHub CI");
    log("Waiting for GitHub CI on main at " + sha);
    await pause(pollMs);
    runs = await readRuns(sha, read);
  }
  const expected = await verifiedDigest(sha, runs, read);
  await requireCurrentMain(sha, read);
  log("GitHub checks passed for " + sha + " (run/attempt " + attempts(runs) + ")");
  const actual = await build(sha);
  requireCheck(actual === expected, "distribution differs from the files tested by CI");

  // A newer push or a re-run during the build invalidates the earlier decision.
  const current = await readRuns(sha, read);
  requireCheck(current && attempts(current) === attempts(runs), "CI changed during the build");
  await requireCurrentMain(sha, read);
  log("Verified Pages manifest " + actual + " for " + sha);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await pagesBuild();
}
