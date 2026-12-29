import { execFileSync } from "node:child_process";
import { copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

import { sha256 } from "../../scripts/release/release-contract.mjs";
import { readerFiles, readerPath, readerSbom } from "./reader-fixture";

const version = "0.1.0";
const epoch = "1752537600";
const prefix = `qrwarden-${version}`;
const scripts = [
  "assemble-release-candidate", "compare-release-candidates", "dist-archive", "generate-archive-manifest",
  "generate-archives", "generate-dist-files-manifest", "release-contract", "screen-release-candidates", "reader-inventory",
  "ci-evidence", "release-evidence",
].map((name) => `scripts/release/${name}.mjs`);

async function fixture(temporary: string) {
  const root = path.join(temporary, "checkout");
  await mkdir(path.join(root, "scripts/release"), { recursive: true });
  await mkdir(path.join(root, "release"));
  for (const file of [".gitignore", "release/artifact-contract.json", ...scripts]) {
    await copyFile(path.resolve(import.meta.dirname, "../..", file), path.join(root, file));
  }
  await writeFile(path.join(root, "package.json"), JSON.stringify({ version }));
  await writeFile(path.join(root, "reference.mjs"), `
    import { reconstructSourceDigest } from "./scripts/release/generate-archives.mjs";
    const [commit, version] = process.argv.slice(2);
    process.stdout.write(await reconstructSourceDigest({ root: process.cwd(), commit, version }));
  `);

  // No inherited Git directory, credentials, hooks, configuration or identity.
  // The copied release commands run in the same isolated environment.
  const name = "QRWarden fixture";
  const email = "fixture@example.invalid";
  const date = epoch + " +0000";
  const env = {
    HOME: temporary, TMPDIR: temporary, PATH: process.env.PATH,
    QRWARDEN_GNU_TAR: process.env.QRWARDEN_GNU_TAR, QRWARDEN_GNU_GZIP: process.env.QRWARDEN_GNU_GZIP,
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: date,
  };
  const options = { cwd: root, encoding: "utf8", stdio: "pipe", env } as const;
  const git = (...args: string[]) => execFileSync("git", args, options).trim();
  git("init", "--quiet", "--template=", "--initial-branch=main", "--object-format=sha1");
  // Keep the harness outside the synthetic commit. Only the actual project
  // ignore rules should hide dist, release-output and downloaded replicas.
  await mkdir(path.join(root, ".git/info"), { recursive: true });
  await writeFile(path.join(root, ".git/info/exclude"), "/scripts/\n/release/\n/reference.mjs\n");
  git("add", "--", ".gitignore", "package.json");
  const commit = git("commit-tree", git("write-tree"), "-m", "Synthetic release");
  git("update-ref", "refs/heads/main", commit);
  const reference = () => execFileSync(process.execPath, ["reference.mjs", commit, version], options);
  const command = (script: string, ...args: string[]) =>
    execFileSync(process.execPath, [`scripts/release/${script}.mjs`, ...args], options);
  return { root, commit, options, git, reference, command };
}

// Linux CI and the release container must exercise the real GNU tools.
// macOS can opt in using the same overrides as the distribution archive tests.
it.runIf(process.platform === "linux" || process.env.QRWARDEN_GNU_TAR !== undefined)(
  "screens Git source from preflight through final approval", { timeout: 30_000 }, async () => {
    const temporary = await mkdtemp(path.join(os.tmpdir(), "qrwarden-screen-"));
    try {
      const { root, commit, options, git, reference, command } = await fixture(temporary);
      const sourceDigest = reference();
      expect(sourceDigest).toMatch(/^[0-9a-f]{64}$/u);
      const dirty = path.join(root, "package.json");
      const original = await readFile(dirty);
      await writeFile(dirty, "changed\n");
      expect(reference).toThrow("clean release-commit worktree");
      await writeFile(dirty, original);

      const dist = path.join(root, "dist");
      await mkdir(dist);
      await mkdir(path.join(dist, "assets"));
      await writeFile(path.join(dist, readerPath), readerFiles[readerPath]);
      for (const file of ["index.html", "404.html", "_headers"]) await writeFile(path.join(dist, file), file);
      command("generate-dist-files-manifest");
      command("generate-archives", "--version", version, "--commit", commit, "--epoch", epoch);
      const output = path.join(root, "release-output");
      const file = (suffix: string) => path.join(output, `${prefix}-${suffix}`);
      expect(sha256(await readFile(file("source.tar.gz")))).toBe(sourceDigest);
      const listing = execFileSync("tar", ["-tzf", file("source.tar.gz")], options);
      expect(listing.trimEnd().split("\n").filter((entry) => !entry.endsWith("/"))).toEqual(
        git("ls-files").split("\n").map((name) => `${prefix}/${name}`),
      );
      await writeFile(file("sbom.cdx.json"), readerSbom(version));
      await writeFile(file("licenses.txt"), `QRWARDEN-LICENSE-REPORT-1\nrelease: v${version}\ncommit: ${commit}\n`);
      await writeFile(file("changelog.md"), `## [${version}] - 2025-07-15\n`);
      const copyReplicas = async () => {
        command("generate-archive-manifest");
        for (const replica of ["first", "second"]) {
          await cp(output, path.join(root, "candidates", replica), { recursive: true });
        }
      };
      await copyReplicas();
      expect(git("status", "--porcelain=v1", "--untracked-files=all")).toBe("");
      const githubOutput = path.join(temporary, "output");
      const tested = sha256(await readFile(file("dist-files.sha256")));
      const screened = sha256(await readFile(file("archive.sha256")));
      const screen = () => execFileSync(process.execPath, ["scripts/release/screen-release-candidates.mjs"], {
        ...options, env: {
          ...options.env, GITHUB_JOB: "screen", GITHUB_RUN_ATTEMPT: "1", GITHUB_OUTPUT: githubOutput,
          QRWARDEN_RELEASE_COMMIT: commit, QRWARDEN_RELEASE_VERSION: version,
          EXPECTED_CI_DIGEST: tested, EXPECTED_SOURCE_DIGEST: sourceDigest,
        },
      });
      screen();
      expect(await readFile(githubOutput, "utf8")).toBe(`archive_digest=${screened}\n`);
      const approved = command("compare-release-candidates",
        "--first", "candidates/first", "--second", "candidates/second", "--output", "approved-unsigned-release",
        "--version", version, "--commit", commit, "--tested-digest", tested, "--screened-digest", screened);
      expect(approved).toContain(`Approved archive manifest SHA-256 ${screened}\n`);

      // Like the final job, this checkout has no installed dependencies.
      const report = path.join(temporary, "release-evidence.json");
      const summary = command("release-evidence",
        "--directory", "approved-unsigned-release", "--version", version, "--commit", commit,
        "--release-run", "1234/1", "--ci-run", "1233/2", "--tested-digest", tested,
        "--source-digest", sourceDigest, "--screened-digest", screened, "--output", report);
      expect(summary).toContain(sha256(await readFile(report)));
      expect(git("status", "--porcelain=v1", "--untracked-files=all")).toBe("");

      // Even matching replicas with a freshly regenerated manifest need a Git match.
      await writeFile(file("source.tar.gz"), "unrelated source");
      await copyReplicas();
      expect(screen).toThrow("independently reconstructed Git source archive");
      expect(await readFile(githubOutput, "utf8")).toBe(`archive_digest=${screened}\n`);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  },
);
