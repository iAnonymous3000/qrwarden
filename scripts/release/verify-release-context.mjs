import { execFileSync } from "node:child_process";
import { appendFile, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { assertCommit, assertReleaseVersion, isReleaseCommand } from "./release-contract.mjs";
import { verifyMaintainerSignature } from "./commit-signers.mjs";
import {
  REPOSITORY, readTestedDistribution, requireReleaseApproval, requireReleaseControls, requireSameEvidence,
} from "./ci-evidence.mjs";

function required(environment, name) {
  const value = environment[name];
  if (typeof value !== "string" || value === "") throw new Error(`${name} is required`);
  return value;
}

// Retry only an idempotent GET that failed in transit or at an upstream
// gateway. Status mismatches, redirects, credentials and malformed evidence
// are terminal, even if a later response might look more favorable.
export async function readReleaseEvidence(endpoint, { token, expectedStatus = 200, pause = delay } = {}) {
  if (!endpoint.startsWith("/") || endpoint.startsWith("//")) throw new Error("invalid repository endpoint");
  const url = `https://api.github.com/repos/${REPOSITORY}${endpoint}`;
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2026-03-10",
    "Cache-Control": "no-cache",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000), headers });
    } catch (error) {
      const transient = error.name === "TimeoutError" ||
        ["ETIMEDOUT", "ECONNRESET", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes(error.cause?.code);
      if (attempt >= 2 || !transient) throw error;
      await pause(500 * (attempt + 1));
      continue;
    }
    if (response.status === expectedStatus && ![204, 404].includes(expectedStatus)) return response.json();
    await response.body?.cancel();
    if (response.status === expectedStatus) return null;
    if (attempt >= 2 || ![502, 503, 504].includes(response.status)) {
      throw new Error(`GitHub API ${new URL(url).pathname} returned ${response.status}, expected ${expectedStatus}`);
    }
    await pause(500 * (attempt + 1));
  }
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
  if (required(environment, "GITHUB_RUN_ATTEMPT") !== "1") {
    throw new Error("release reruns are forbidden, use a fresh dispatch");
  }
  const runId = required(environment, "GITHUB_RUN_ID");
  const actorId = required(environment, "GITHUB_ACTOR_ID");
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

  const read = (endpoint, expectedStatus = 200) => readReleaseEvidence(endpoint, { token, expectedStatus });
  const commitData = await read(`/commits/${commit}`);
  if (
    commitData?.sha !== commit ||
    commitData.commit?.verification?.verified !== true ||
    typeof commitData.commit.verification.signature !== "string" ||
    typeof commitData.commit.verification.payload !== "string"
  ) {
    throw new Error("GitHub does not verify the exact release commit signature");
  }
  const signer = verifyMaintainerSignature(root, commit);
  const tag = encodeURIComponent(`v${version}`);
  await read(`/git/ref/tags/${tag}`, 404);
  await read(`/releases/tags/${tag}`, 404);
  // These settings are publicly readable. Never grant the workflow an
  // administration token to inspect them.
  const policy = await requireReleaseControls((endpoint) => readReleaseEvidence(endpoint));
  const approver = await requireReleaseApproval({ runId, actorId, environment: policy, read });
  const evidence = await readTestedDistribution(commit, read);
  const job = required(environment, "GITHUB_JOB");
  if (job === "finalize") {
    if (required(environment, "EXPECTED_APPROVER") !== approver) throw new Error("release approver changed");
    requireSameEvidence(evidence, {
      attempt: required(environment, "EXPECTED_CI_ATTEMPT"),
      digest: required(environment, "EXPECTED_CI_DIGEST"),
    });
  } else if (job !== "preflight") {
    throw new Error("unexpected release context job");
  }
  return { commit, version, evidence, approver, runId, signer };
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const { commit, version, evidence, approver, runId, signer } = await verifyReleaseContext({ root });
  const lines = [`attempt=${evidence.attempt}`, `digest=${evidence.digest}`, `approver=${approver}`];
  if (process.env.GITHUB_JOB === "preflight") {
    const { reconstructSourceDigest } = await import("./generate-archives.mjs");
    lines.push(`source_digest=${await reconstructSourceDigest({ root, commit, version })}`);
  }
  await appendFile(required(process.env, "GITHUB_OUTPUT"), lines.join("\n") + "\n");
  process.stdout.write(`verified v${version} at ${commit}, release ${runId}/1, approver ${approver}, ` +
    `CI ${evidence.attempt}, manifest ${evidence.digest}, commit signer ${signer}\n`);
}

if (isReleaseCommand(import.meta)) await main();
