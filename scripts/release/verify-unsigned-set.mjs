import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { verifyCandidate } from "./compare-release-candidates.mjs";
import { assertCommit, assertReleaseVersion, isReleaseCommand, sha256 } from "./release-contract.mjs";

const validApproval = (value) => typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);

export function requireIndependentRebuild(manifest, rebuiltDistSha256) {
  if (!validApproval(rebuiltDistSha256)) {
    throw new Error("provide the dist manifest SHA-256 from an independent rebuild outside GitHub");
  }
  if (sha256(manifest) !== rebuiltDistSha256) {
    throw new Error("candidate files differ from the independent rebuild outside GitHub");
  }
}

// Reuse the finalizer's closed seven-file snapshot. The approval digest
// comes from its separate record, never from the directory being checked.
export async function verifyUnsignedSet({ directory, version, commit, approvedManifestSha256, rebuiltDistSha256 }) {
  assertReleaseVersion(version);
  assertCommit(commit);
  if (!validApproval(approvedManifestSha256)) {
    throw new Error("provide the independently approved archive manifest SHA-256");
  }
  const files = await verifyCandidate(path.resolve(directory), version, commit);
  if (sha256(files.get(`qrwarden-${version}-archive.sha256`)) !== approvedManifestSha256) {
    throw new Error("archive manifest differs from the independently approved SHA-256");
  }
  requireIndependentRebuild(files.get(`qrwarden-${version}-dist-files.sha256`), rebuiltDistSha256);
}

async function main() {
  const [directory, commit, approvedManifestSha256, rebuiltDistSha256, extra] = process.argv.slice(2);
  if (!directory || !/^[0-9a-f]{40}$/u.test(commit ?? "") || !validApproval(approvedManifestSha256) ||
      !validApproval(rebuiltDistSha256) || extra !== undefined) {
    process.stderr.write("usage: node scripts/release/verify-unsigned-set.mjs " +
      "<unsigned-artifact-directory> <release-commit-sha> <independently-approved-archive-manifest-sha256> " +
      "<rebuilt-dist-manifest-sha256>\n");
    process.exitCode = 2;
    return;
  }
  try {
    const { version } = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
    await verifyUnsignedSet({ directory, commit, version, approvedManifestSha256, rebuiltDistSha256 });
    process.stdout.write(`verified seven unsigned files for v${version} at commit ${commit}\n`);
  } catch (error) {
    process.stderr.write(`unsigned-set verification: ${error.message}\n`);
    process.exitCode = 1;
  }
}

if (isReleaseCommand(import.meta)) await main();
