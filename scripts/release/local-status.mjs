import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Diagnose all four existing gates in one pass. This never changes the checkout
// and does not stand in for release:validate or GitHub's protected-main checks.
const root = fileURLToPath(new URL("../../", import.meta.url));
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const commit = git("rev-parse", "HEAD");
const env = {
  ...process.env,
  QRWARDEN_COMMIT: commit,
  SOURCE_DATE_EPOCH: git("show", "-s", "--format=%ct", commit),
  TZ: "UTC",
  LANG: "C",
  LC_ALL: "C",
};

process.umask(0o022);
process.stdout.write("Local release checks for " + commit + " on " + (git("branch", "--show-current") || "detached HEAD") + "\n");
for (const [name, script, ...args] of [
  ["Public release settings", "scripts/validate-release-constants.mjs", "--release"],
  ["Git commit signature", "scripts/release/verify-local-release-commit.mjs"],
  ["Branch, changelog, privacy notice, data and public key", "scripts/validate-release-readiness.mjs"],
  ["Wrangler files", "scripts/release/render-wrangler-configs.mjs", "--check"],
]) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: root, env, encoding: "utf8" });
  if (result.status === 0) {
    process.stdout.write("OK       " + name + "\n");
    continue;
  }
  process.exitCode = 1;
  process.stdout.write("BLOCKED  " + name + "\n");
  const diagnostics = result.stderr?.trim().split("\n") ?? [];
  const reasons = diagnostics.filter((line) => /^(?:release (?:constants|readiness)|\w*Error): /.test(line));
  for (const reason of reasons.length ? reasons : [result.error?.message || "Check failed. Run " + script + " directly."]) {
    process.stdout.write("  " + reason.replace(/^[^:]+: /, "") + "\n");
  }
}
process.stdout.write("Local checks only. Hosted protection, the full test suite and release approval remain separate.\n");
