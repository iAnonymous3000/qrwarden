import { execFile } from "node:child_process";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isReleaseCommand } from "../../scripts/release/release-contract.mjs";

const run = promisify(execFile);
let temporary: string;
let checkout: string;

beforeAll(async () => {
  temporary = await mkdtemp(path.join(os.tmpdir(), "qrwarden-entry-"));
  checkout = path.join(temporary, "linked checkout");
  await symlink(path.resolve(import.meta.dirname, "../.."), checkout, "dir");
});
afterAll(async () => {
  await rm(temporary, { recursive: true, force: true });
});

// No release credentials, Git, external commands or valid deployment
// arguments. A skipped CLI would return success without these diagnostics.
function invoke(script: string, ...args: string[]) {
  return run(process.execPath, [path.join(checkout, "scripts", "release", script + ".mjs"), ...args], {
    cwd: temporary,
    env: { PATH: temporary },
  });
}

describe("release command entry points", () => {
  it("distinguishes imports from CLI calls and refuses missing runtime support", () => {
    expect(isReleaseCommand(import.meta)).toBe(false);
    expect(isReleaseCommand({ main: true })).toBe(true);
    expect(() => isReleaseCommand({})).toThrow("Node.js version pinned in package.json");
  });

  it.each([
    "assemble-release-candidate", "compare-release-candidates", "generate-archive-manifest",
    "generate-archives", "generate-dist-files-manifest", "generate-license-report",
    "generate-sbom", "generate-version-changelog", "verify-cloudflare-live", "verify-attestations",
    "check-production", "release-evidence",
  ])("runs %s argument validation through a symlinked checkout", async (script) => {
    await expect(invoke(script, "--unexpected")).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("unknown option: --unexpected"),
    });
  });

  it.each([
    ["render-wrangler-configs", "Usage: render-wrangler-configs.mjs"],
    ["verify-release-context", "QRWARDEN_RELEASE_COMMIT is required"],
    ["screen-release-candidates", "expected the first release screening job"],
    ["verify-local-release-commit", "release commit must have a locally verifiable signature"],
  ])("runs %s and fails closed without its prerequisites", async (script, expected) => {
    await expect(invoke(script)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(expected) });
  });

  it("runs the preparation command exactly once", async () => {
    const { stdout } = await invoke("prepare-release", "--help");
    expect(stdout.match(/npm run release:prepare/g)).toHaveLength(1);
  });

  it("rejects reader rebuild overrides before fetching anything", async () => {
    await expect(invoke("rebuild-reader", "--skip-verification")).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("usage: node scripts/release/rebuild-reader.mjs"),
    });
  });

  it.each([
    [], ["files", "a".repeat(40)], ["files", "main", "c".repeat(64)],
    ["files", "a".repeat(40), "C".repeat(64), "d".repeat(64)], ["files", "a".repeat(40), "c".repeat(64)],
    ["files", "a".repeat(40), "c".repeat(64), "D".repeat(64)],
    ["files", "a".repeat(40), "c".repeat(64), "d".repeat(64), "--extra"],
  ])("requires all four exact pre-signing arguments (case %#)", async (...args) => {
    await expect(invoke("verify-unsigned-set", ...args)).rejects.toMatchObject({
      code: 2, stderr: expect.stringContaining("usage: node scripts/release/verify-unsigned-set.mjs"),
    });
  });

  it("runs workflow validation through a symlinked checkout", async () => {
    const { stdout } = await invoke("validate-workflows");
    expect(stdout).toMatch(/^validated \d+ SHA-pinned workflows/);
  });
});
