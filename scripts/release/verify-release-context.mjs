import { execFileSync } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { assertCommit, assertReleaseVersion, isReleaseCommand } from "./release-contract.mjs";
import {
  REPOSITORY, readTestedDistribution, requireReleaseControls, requireSameEvidence,
} from "./ci-evidence.mjs";
import { github as readPublicPolicy } from "./pages-ci.mjs";

function required(environment, name) {
  const value = environment[name];
  if (typeof value !== "string" || value === "") throw new Error(`${name} is required`);
  return value;
}

async function githubJson(url, token, expectedStatus = 200) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2026-03-10",
      "Cache-Control": "no-cache",
    },
  });
  if (response.status !== expectedStatus) {
    throw new Error(`GitHub API ${new URL(url).pathname} returned ${response.status}, expected ${expectedStatus}`);
  }
  return expectedStatus === 204 || expectedStatus === 404 ? null : response.json();
}

export function assertGitHubRepository(repository, releaseConstants) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(repository)) {
    throw new Error("GITHUB_REPOSITORY is not an owner/repository identity");
  }
  const expectedRepository = `${releaseConstants.github?.owner ?? ""}/${releaseConstants.github?.repository ?? ""}`;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(expectedRepository)) {
    throw new Error("release constants GitHub repository identity is invalid");
  }
  if (repository !== expectedRepository) {
    throw new Error(
      "GITHUB_REPOSITORY must exactly match release/constants.json GitHub owner/repository",
    );
  }
  return repository;
}

export async function verifyReleaseContext({ root, environment = process.env }) {
  const commit = assertCommit(required(environment, "QRWARDEN_RELEASE_COMMIT"));
  const version = assertReleaseVersion(required(environment, "QRWARDEN_RELEASE_VERSION"));
  if (required(environment, "GITHUB_EVENT_NAME") !== "workflow_dispatch") {
    throw new Error("release candidates may only be built by workflow_dispatch");
  }
  if (required(environment, "GITHUB_REF") !== "refs/heads/main") {
    throw new Error("release candidate dispatch must target main");
  }
  if (required(environment, "GITHUB_REF_PROTECTED") !== "true") {
    throw new Error("main must be protected for a release candidate");
  }
  if (required(environment, "GITHUB_SHA") !== commit) {
    throw new Error("release commit must equal the workflow dispatch commit");
  }
  const releaseConstants = JSON.parse(
    await readFile(path.join(root, "release/constants.json"), "utf8"),
  );
  const repository = assertGitHubRepository(
    required(environment, "GITHUB_REPOSITORY"),
    releaseConstants,
  );
  const api = new URL(required(environment, "GITHUB_API_URL"));
  if (api.href !== "https://api.github.com/" || repository !== REPOSITORY) {
    throw new Error("release evidence requires the QRWarden repository on api.github.com");
  }
  const token = required(environment, "GITHUB_TOKEN");
  const metadata = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  if (metadata.version !== version) throw new Error("release input version differs from package.json");
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  if (head !== commit) throw new Error("checked-out HEAD differs from the release commit");
  const dirty = execFileSync("git", ["status", "--porcelain=v1", "--untracked-files=all"], {
    cwd: root,
    encoding: "utf8",
  });
  if (dirty !== "") throw new Error("release context worktree is not clean");

  const read = (endpoint, status = 200) =>
    githubJson(`${api.origin}/repos/${repository}${endpoint}`, token, status);
  const commitData = await read(`/commits/${commit}`);
  if (
    commitData?.sha !== commit ||
    commitData.commit?.verification?.verified !== true ||
    typeof commitData.commit.verification.signature !== "string" ||
    typeof commitData.commit.verification.payload !== "string"
  ) {
    throw new Error("GitHub does not verify the exact release commit signature");
  }
  const tag = encodeURIComponent(`v${version}`);
  await read(`/git/ref/tags/${tag}`, 404);
  await read(`/releases/tags/${tag}`, 404);
  // These settings are publicly readable. Never grant the workflow an
  // administration token to inspect them.
  await requireReleaseControls(readPublicPolicy);
  const evidence = await readTestedDistribution(commit, read);
  const job = required(environment, "GITHUB_JOB");
  if (job === "finalize") {
    requireSameEvidence(evidence, {
      attempt: required(environment, "EXPECTED_CI_ATTEMPT"),
      digest: required(environment, "EXPECTED_CI_DIGEST"),
    });
  } else if (job !== "preflight") {
    throw new Error("unexpected release context job");
  }
  return { commit, version, evidence };
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const { commit, version, evidence } = await verifyReleaseContext({ root });
  await appendFile(required(process.env, "GITHUB_OUTPUT"),
    `attempt=${evidence.attempt}\ndigest=${evidence.digest}\n`);
  process.stdout.write(`verified v${version} at ${commit}, CI ${evidence.attempt}, manifest ${evidence.digest}\n`);
}

if (isReleaseCommand(import.meta)) await main();
