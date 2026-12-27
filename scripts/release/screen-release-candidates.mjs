import { appendFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { verifyReplicaPair } from "./compare-release-candidates.mjs";
import { isReleaseCommand } from "./release-contract.mjs";

// A fresh, read-only runner. Neither the build nor the later OIDC jobs
// choose which files or digests may be attested.
if (isReleaseCommand(import.meta)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const env = process.env;
  if (process.argv.length !== 2 || env.GITHUB_JOB !== "screen" || env.GITHUB_RUN_ATTEMPT !== "1" || !env.GITHUB_OUTPUT) {
    throw new Error("expected the first release screening job");
  }
  const { approvedManifestSha256 } = await verifyReplicaPair({
    first: path.join(root, "candidates/first"),
    second: path.join(root, "candidates/second"),
    commit: env.QRWARDEN_RELEASE_COMMIT,
    version: env.QRWARDEN_RELEASE_VERSION,
    testedDigest: env.EXPECTED_CI_DIGEST,
    sourceDigest: env.EXPECTED_SOURCE_DIGEST,
  });
  await appendFile(env.GITHUB_OUTPUT, `archive_digest=${approvedManifestSha256}\n`);
}
