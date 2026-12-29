import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import path from "node:path";

import { assertCommit } from "./release-contract.mjs";
import { isMaintainerPrincipal } from "./release-identity.mjs";

export const SIGNERS_FILE = "release/commit-signers";

// A deliberately small subset of OpenSSH allowed_signers. A literal roster
// principal, one public key and the Git namespace. Never accept glob patterns,
// certificate authorities, key options, or an arbitrary principal list.
export function commitSigners(text, maintainers, { development = false } = {}) {
  const roster = new Set(maintainers.map(({ email }) => email));
  const signers = new Map();
  for (const line of text.split("\n")) {
    if (line === "" || line.startsWith("#")) continue;
    const match = /^(\S+) namespaces="git" ssh-ed25519 ([A-Za-z0-9+/]{68})$/u.exec(line);
    if (!match || !isMaintainerPrincipal(match[1]) || !roster.has(match[1])) {
      throw new Error("expected a Git signing key for a named maintainer");
    }
    const key = Buffer.from(match[2], "base64");
    // An OpenSSH Ed25519 public blob contains the SSH algorithm string
    // followed by one 32-byte key. Git and ssh-keygen verify the signature.
    if (!key.subarray(0, 19).equals(Buffer.from("\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20"))) {
      throw new Error("expected an OpenSSH Ed25519 public key");
    }
    const fingerprint = "SHA256:" + createHash("sha256").update(key).digest("base64").replace(/=+$/u, "");
    if (signers.has(fingerprint)) throw new Error("duplicate maintainer signing key");
    signers.set(fingerprint, match[1]);
  }
  if (!development && !signers.size) throw new Error("no approved maintainer commit-signing keys");
  return signers;
}

// Recheck the exact Git object on both hosted passes, independent of
// GitHub's persistent Verified badge and the operator's own keyring.
export function verifyMaintainerSignature(root, commit) {
  assertCommit(commit);
  const git = (...args) => execFileSync("git", ["--no-replace-objects", ...args], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  const reviewedFile = (relative) => {
    const file = path.join(root, relative);
    if (!lstatSync(file).isFile()) throw new Error(relative + " must be a regular file");
    const committed = git("show", commit + ":" + relative);
    if (readFileSync(file, "utf8") !== committed) throw new Error(relative + " differs from the release commit");
    return committed;
  };
  const { maintainers } = JSON.parse(reviewedFile("release/constants.json"));
  const signers = commitSigners(reviewedFile(SIGNERS_FILE), maintainers);
  const evidence = git(
    "-c", "gpg.ssh.program=ssh-keygen", "-c", "gpg.ssh.allowedSignersFile=" + path.join(root, SIGNERS_FILE),
    "show", "--no-patch", "--no-show-signature", "--format=%G?%x00%GS%x00%GF", commit,
  );
  const [status, principal, fingerprint, ...extra] = evidence.trimEnd().split("\0");
  if (extra.length || status !== "G" || !principal || signers.get(fingerprint) !== principal) {
    throw new Error("release commit needs a valid SSH signature from an approved maintainer key");
  }
  return fingerprint;
}
