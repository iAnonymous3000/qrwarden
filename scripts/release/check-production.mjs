import { readFile } from "node:fs/promises";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { isReleaseCommand, optionsFromArgs } from "./release-contract.mjs";
import { releaseKeyOwner } from "./release-identity.mjs";
import { verifyCloudflareLive } from "./verify-cloudflare-live.mjs";

// One check for an independent monitor using a previously verified release.
// Do not inherit preview credentials or version overrides, trust the latest
// branch, follow a redirect, or learn the expected bytes from the live site.
export async function checkProduction({
  canonicalDomain,
  expectedRelease,
  expectedManifestSha256,
  distDirectory,
  contractFile,
  fetchImplementation = fetch,
}) {
  releaseKeyOwner(canonicalDomain);
  if (typeof expectedManifestSha256 !== "string" || !/^[0-9a-f]{64}$/u.test(expectedManifestSha256)) {
    throw new Error("production monitoring requires the approved distribution manifest SHA-256");
  }
  return verifyCloudflareLive({
    origin: "https://" + canonicalDomain, expectedRelease, expectedManifestSha256,
    distDirectory, contractFile, fetchImplementation, timeoutMs: 5_000,
  });
}

if (isReleaseCommand(import.meta)) {
  const flags = new Set(["--dist", "--expected-release", "--manifest-sha256"]);
  const args = optionsFromArgs(process.argv.slice(2), flags);
  if ([...flags].some((flag) => !args[flag])) {
    throw new Error("usage: check-production.mjs --dist <verified-dist> --expected-release <id> --manifest-sha256 <digest>");
  }
  const { production } = JSON.parse(await readFile(new URL("../../release/constants.json", import.meta.url), "utf8"));
  const count = await checkProduction({
    canonicalDomain: production.canonicalDomain,
    expectedRelease: args["--expected-release"],
    expectedManifestSha256: args["--manifest-sha256"],
    distDirectory: args["--dist"],
    contractFile: fileURLToPath(new URL("../../release/artifact-contract.json", import.meta.url)),
  });
  process.stdout.write(`verified ${count} ordinary production responses for ${args["--expected-release"]}\n`);
}
