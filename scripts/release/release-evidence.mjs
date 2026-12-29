import { realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { REPOSITORY } from "./ci-evidence.mjs";
import { verifyCandidate } from "./compare-release-candidates.mjs";
import { assertCommit, assertReleaseVersion, isReleaseCommand, optionsFromArgs, sha256, stableJson } from "./release-contract.mjs";

function runReference(value) {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/u.exec(value);
  if (!match || !Number.isSafeInteger(Number(match[1])) || !Number.isSafeInteger(Number(match[2]))) {
    throw new Error("expected a GitHub run ID and attempt");
  }
  const [, runId, attempt] = match;
  return { runId, attempt, url: `https://github.com/${REPOSITORY}/actions/runs/${runId}/attempts/${attempt}` };
}

// Can be repeated offline from the trusted release checkout. The three
// independent digests and the run IDs come from the successful final job,
// never from the download being checked. Do not serialize the environment.
export async function releaseEvidence({
  directory, version, commit, releaseRun, ciRun, sourceDigest, testedDigest, screenedDigest,
}) {
  assertReleaseVersion(version);
  assertCommit(commit);
  const release = runReference(releaseRun);
  const ci = runReference(ciRun);
  if (release.attempt !== "1" || release.runId === ci.runId) {
    throw new Error("release requires a fresh first attempt and a separate CI run");
  }
  const snapshot = await verifyCandidate(directory, version, commit);
  const hashes = Object.fromEntries([...snapshot].map(([name, bytes]) => [name, sha256(bytes)]));
  for (const [suffix, expected] of [
    ["source.tar.gz", sourceDigest], ["dist-files.sha256", testedDigest], ["archive.sha256", screenedDigest],
  ]) {
    if (hashes[`qrwarden-${version}-${suffix}`] !== expected) {
      throw new Error(`release evidence differs from the independent ${suffix} digest`);
    }
  }
  return stableJson({ schemaVersion: 1, version, commit, release, ci, sha256: hashes });
}

async function main() {
  const flags = new Set([
    "--directory", "--version", "--commit", "--release-run", "--ci-run",
    "--source-digest", "--tested-digest", "--screened-digest", "--output",
  ]);
  const options = optionsFromArgs(process.argv.slice(2), flags);
  for (const flag of flags) if (!options[flag]) throw new Error(`missing required option: ${flag}`);
  const directory = path.resolve(options["--directory"]);
  const output = path.resolve(options["--output"]);
  if (await realpath(directory) === await realpath(path.dirname(output))) {
    throw new Error("retain evidence outside the candidate directory");
  }
  const record = await releaseEvidence({
    directory, version: options["--version"], commit: options["--commit"],
    releaseRun: options["--release-run"], ciRun: options["--ci-run"],
    sourceDigest: options["--source-digest"], testedDigest: options["--tested-digest"],
    screenedDigest: options["--screened-digest"],
  });
  await writeFile(output, record, { flag: "wx", mode: 0o600 });
  const { commit, ci, release } = JSON.parse(record);
  const guide = `https://github.com/${REPOSITORY}/blob/${commit}/docs/RELEASE_ACCEPTANCE.md#retain-release-evidence`;
  process.stdout.write([
    "### Retain release evidence after the workflow succeeds",
    "",
    `[CI ${ci.runId}/${ci.attempt}](${ci.url}) · [Release ${release.runId}/${release.attempt}](${release.url})`,
    "",
    `Evidence JSON SHA-256 \`${sha256(record)}\``,
    "",
    `Both maintainers must [retain and repeat the checks](${guide}) before signing or artifact expiry.`,
    "",
  ].join("\n"));
}

if (isReleaseCommand(import.meta)) await main();
