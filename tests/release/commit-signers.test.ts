import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { commitSigners, SIGNERS_FILE, verifyMaintainerSignature } from "../../scripts/release/commit-signers.mjs";
import { verifyLocalReleaseCommit } from "../../scripts/release/verify-local-release-commit.mjs";

it("matches an actual Git SSH signature to the reviewed maintainer and rejects an unrelated trusted key", () => {
  const root = mkdtempSync(path.join(tmpdir(), "qrwarden signer "));
  try {
    const email = "signing.fixture+git@example.invalid";
    const maintainers = [{ name: "Signing Fixture", email }];
    const run = (name: string, ...args: string[]) => execFileSync(name, args, {
      cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: {
        PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      },
    }).trim();
    const git = (...args: string[]) => run("git", ...args);
    git("init", "--quiet", "--initial-branch=main");
    git("config", "user.name", "Signing Fixture");
    git("config", "user.email", email);
    git("config", "gpg.format", "ssh");
    const key = (name: string) => {
      run("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "fixture", "-f", name);
      const publicKey = readFileSync(path.join(root, name + ".pub"), "utf8").split(" ").slice(0, 2).join(" ");
      return email + ' namespaces="git" ' + publicKey + "\n";
    };
    const allowed = key("approved");
    const other = key("unrelated");
    for (const bad of ["o'neil@example.invalid", "foo..bar@example.invalid", "*@example.invalid"]) {
      expect(() => commitSigners(allowed.replace(email, bad), [{ name: "Test", email: bad }])).toThrow("named maintainer");
    }
    const allSigners = path.join(root, "fixture-trust");
    writeFileSync(allSigners, allowed + other);
    git("config", "gpg.ssh.allowedSignersFile", allSigners);
    mkdirSync(path.join(root, "release"));
    writeFileSync(path.join(root, "release/constants.json"), JSON.stringify({ maintainers }));
    const signerPath = path.join(root, SIGNERS_FILE);
    writeFileSync(signerPath, allowed);
    git("add", "release");
    const sign = (name: string) => {
      git("config", "user.signingkey", path.join(root, name));
      git("commit", "--allow-empty", "--quiet", "-S", "-m", "Disposable release fixture");
      return git("rev-parse", "HEAD");
    };
    const first = sign("approved");
    const fingerprint = run("ssh-keygen", "-lf", "approved.pub").split(" ")[1];
    expect(verifyLocalReleaseCommit({ root })).toBe(fingerprint);
    const second = sign("unrelated");
    expect(verifyMaintainerSignature(root, first)).toBe(fingerprint);
    expect(() => verifyMaintainerSignature(root, second)).toThrow("approved maintainer key");
    expect(() => verifyLocalReleaseCommit({ root })).toThrow("approved maintainer key");
    const constants = path.join(root, "release/constants.json");
    writeFileSync(constants, JSON.stringify({ maintainers: [] }));
    expect(() => verifyMaintainerSignature(root, first)).toThrow("constants.json differs");
    writeFileSync(constants, JSON.stringify({ maintainers }));
    writeFileSync(signerPath, other);
    expect(() => verifyMaintainerSignature(root, second)).toThrow("commit-signers differs");

    for (const text of ["", "# pending\n", allowed + allowed, allowed.replace(email, "*"),
      allowed.replace(email, "other@example.invalid"), allowed.replace("git", "other"),
      allowed.replace(/ssh-ed25519 .+/u, "ssh-ed25519 " + "A".repeat(68))]) {
      expect(() => commitSigners(text, maintainers)).toThrow();
    }
    expect(commitSigners("# pending\n", maintainers, { development: true }).size).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
