import { execFileSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { assertCommit, isReleaseCommand } from "./release-contract.mjs";
import { verifyMaintainerSignature } from "./commit-signers.mjs";

function runGit(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function verifyLocalReleaseCommit({ root, executeGit = runGit }) {
  let commit;
  try {
    commit = assertCommit(executeGit(root, ["rev-parse", "HEAD"]).trim());
    executeGit(root, ["--no-replace-objects", "verify-commit", commit]);
  } catch (error) {
    throw new Error("release commit must have a locally verifiable signature", {
      cause: error,
    });
  }
  return verifyMaintainerSignature(root, commit);
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const signer = verifyLocalReleaseCommit({ root });
  process.stdout.write(`verified local release commit with approved signing key ${signer}\n`);
}

if (isReleaseCommand(import.meta)) main();
