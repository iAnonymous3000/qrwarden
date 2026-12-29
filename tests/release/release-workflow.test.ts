import { execFile, spawnSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { gzipTar, tarFixture } from "./dist-fixture";
import { readerFiles, readerFixture } from "./reader-fixture";

import {
  assertReleaseOutputDirectory,
} from "../../scripts/release/assemble-release-candidate.mjs";
import { compareReleaseCandidates } from "../../scripts/release/compare-release-candidates.mjs";
import { extractVersionChangelog } from "../../scripts/release/generate-version-changelog.mjs";
import { generateArchiveManifest } from "../../scripts/release/generate-archive-manifest.mjs";
import { sha256 } from "../../scripts/release/release-contract.mjs";
import { releaseEvidence } from "../../scripts/release/release-evidence.mjs";
import { verifyLocalReleaseCommit } from "../../scripts/release/verify-local-release-commit.mjs";
import { assertGitHubRepository } from "../../scripts/release/verify-release-context.mjs";
import {
  ACTIONS,
  GH_CLI_SHA256,
  GH_CLI_VERSION,
  PLAYWRIGHT_IMAGE,
  RELEASE_IMAGE,
  validateActionPins,
  validateCiWorkflow,
  validateInstallScriptPolicy,
  validatePagesWorkflow,
  validateReleaseWorkflow,
} from "../../scripts/release/validate-workflows.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const commit = "0123456789abcdef0123456789abcdef01234567";
const sourceDigest = sha256("source\n");
const temporaryDirectories: string[] = [];

async function temporary(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "qrwarden-release-workflow-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

const fixture = readerFixture("0.1.0");

async function writeCandidate(directory: string, source = "source\n", archive = fixture.archive): Promise<void> {
  await mkdir(directory, { recursive: true });
  const version = "0.1.0";
  await writeFile(path.join(directory, `qrwarden-${version}-source.tar.gz`), source);
  await writeFile(path.join(directory, `qrwarden-${version}-dist.tar.gz`), archive);
  await writeFile(
    path.join(directory, `qrwarden-${version}-dist-files.sha256`),
    fixture.manifest,
  );
  await writeFile(
    path.join(directory, `qrwarden-${version}-sbom.cdx.json`),
    fixture.sbom,
  );
  await writeFile(
    path.join(directory, `qrwarden-${version}-licenses.txt`),
    `QRWARDEN-LICENSE-REPORT-1\nrelease: v${version}\ncommit: ${commit}\ndependency-count: 0\n`,
  );
  await writeFile(
    path.join(directory, `qrwarden-${version}-changelog.md`),
    `## [${version}] - 2026-07-15\n\n### Added\n\n- Release.\n`,
  );
  await writeFile(
    path.join(directory, `qrwarden-${version}-archive.sha256`),
    await generateArchiveManifest({ artifactDirectory: directory, version }),
  );
}

describe("separate release evidence", () => {
  async function inputs() {
    const directory = await temporary();
    await writeCandidate(directory);
    return {
      directory, commit, version: "0.1.0", ciRun: "1234/2", releaseRun: "5678/1",
      sourceDigest, testedDigest: sha256(fixture.manifest),
      screenedDigest: sha256(await readFile(path.join(directory, "qrwarden-0.1.0-archive.sha256"))),
    };
  }

  it("repeats offline without publishing operator data or changing the approved set", async () => {
    const options = await inputs();
    const record = await releaseEvidence(options);
    const names = await readdir(options.directory);
    expect(names).toHaveLength(7);
    const hashes = await Promise.all(names.map(async (name) =>
      [name, sha256(await readFile(path.join(options.directory, name)))]));
    const url = "https://github.com/iAnonymous3000/qrwarden/actions/runs/";
    expect(JSON.parse(record)).toEqual({
      schemaVersion: 1, version: options.version, commit,
      ci: { runId: "1234", attempt: "2", url: url + "1234/attempts/2" },
      release: { runId: "5678", attempt: "1", url: url + "5678/attempts/1" },
      sha256: Object.fromEntries(hashes),
    });
    const workspace = await temporary();
    const output = path.join(workspace, "evidence.json");
    const run = (file: string) => promisify(execFile)(process.execPath, [
      path.join(root, "scripts/release/release-evidence.mjs"),
      "--directory", options.directory, "--version", options.version, "--commit", commit,
      "--ci-run", options.ciRun, "--release-run", options.releaseRun,
      "--source-digest", options.sourceDigest, "--tested-digest", options.testedDigest,
      "--screened-digest", options.screenedDigest, "--output", file,
    ], { cwd: workspace, env: { GITHUB_TOKEN: "PRIVATE-INPUT", EXPECTED_APPROVER: "PRIVATE-APPROVER" } });
    const { stdout } = await run(output);
    expect(stdout).toContain(sha256(record));
    expect(stdout).not.toContain("PRIVATE-");
    await expect(run(output)).rejects.toMatchObject({ stderr: expect.stringContaining("EEXIST") });
    expect(await readFile(output, "utf8")).toBe(record);
    const alias = path.join(workspace, "candidate-alias");
    await symlink(options.directory, alias, "dir");
    await expect(run(path.join(alias, "evidence.json")))
      .rejects.toMatchObject({ stderr: expect.stringContaining("outside the candidate") });
    expect(await readdir(options.directory)).toEqual(names);
  });

  it("checks the exact screened, source and CI digests and reruns the full candidate verification", async () => {
    const options = await inputs();
    for (const field of ["screenedDigest", "sourceDigest", "testedDigest"]) {
      await expect(releaseEvidence({ ...options, [field]: "0".repeat(64) })).rejects.toThrow("independent");
    }
    await writeFile(path.join(options.directory, "qrwarden-0.1.0-changelog.md"), "changed");
    await expect(releaseEvidence(options)).rejects.toThrow("archive manifest");
  });

  it("rejects ambiguous attempts, release reruns and reused identities", async () => {
    const options = await inputs();
    for (const change of [
      { ciRun: "1" }, { ciRun: "17/0" }, { ciRun: "17/2\nextra" }, { ciRun: "5678/2" },
      { releaseRun: "5/2" }, { releaseRun: "01/1" }, { releaseRun: "99999999999999999999/1" },
    ]) await expect(releaseEvidence({ ...options, ...change })).rejects.toThrow(/attempt/u);
  });
});

describe("release workflow policy", () => {
  it.each([
    ["release", validateReleaseWorkflow, "Require both replicas' provenance and CycloneDX attestations"],
    ["release", validateReleaseWorkflow, "Recheck the release context and the exact CI attempt"],
    ["release", validateReleaseWorkflow, "Match this replica to the browser-tested distribution"],
    ["ci", validateCiWorkflow, "Audit the build and test dependency tree"],
    ["ci", validateCiWorkflow, "Run production-serving browser checks"],
    ["pages-readback", validatePagesWorkflow, "Verify the live distribution and missing paths"],
  ] as const)("rejects a skipped or advisory-only %s gate %#", async (file, validate, name) => {
    const text = await readFile(path.join(root, `.github/workflows/${file}.yml`), "utf8");
    const step = `      - name: ${name}`;
    expect(text).toContain(step);
    for (const bypass of ["if: false", "'if': false", "continue-on-error: ${{ true }}"]) {
      expect(validate(text.replace(step, `${step}\n        ${bypass}`))).not.toEqual([]);
    }
  });

  it.each([
    ["release", validateReleaseWorkflow, "node scripts/validate-release-readiness.mjs"],
    ["release", validateReleaseWorkflow, "node scripts/release/verify-release-context.mjs"],
    ["release", validateReleaseWorkflow, "npm ci --ignore-scripts=false --strict-allow-scripts"],
    ["ci", validateCiWorkflow, "node scripts/validate-install-script-policy.mjs"],
    ["ci", validateCiWorkflow, "npm audit --audit-level=high"],
    ["ci", validateCiWorkflow, "npm run validate"],
    ["ci", validateCiWorkflow, "npm run test:browser"],
    ["ci", validateCiWorkflow, "node scripts/release/generate-dist-files-manifest.mjs"],
    ["pages-readback", validatePagesWorkflow, "npm run verify:pages"],
  ] as const)("rejects inactive commands in %s case %#", async (file, validate, command) => {
    const text = await readFile(path.join(root, `.github/workflows/${file}.yml`), "utf8");
    expect(text).toContain(command);
    for (const replacement of [`echo ${command}`, `true # run: ${command}`, `${command} || true`]) {
      expect(validate(text.replace(command, replacement))).not.toEqual([]);
    }
  });

  it("rejects a conditional job or an altered readback condition with the original checks intact", async () => {
    const ci = await readFile(path.join(root, ".github/workflows/ci.yml"), "utf8");
    expect(validateCiWorkflow(ci.replace("  browser:\n", "  browser:\n    if: false\n"))).not.toEqual([]);
    const pages = await readFile(path.join(root, ".github/workflows/pages-readback.yml"), "utf8");
    expect(validatePagesWorkflow(pages.replace("if: >-", "if: >-\n      false &&"))).not.toEqual([]);
  });

  it("keeps concurrent main pushes independent and the toolchain audit blocking", async () => {
    const ci = await readFile(path.join(root, ".github/workflows/ci.yml"), "utf8");
    expect(validateCiWorkflow(ci.replace("github.run_id", "github.ref"))).toContain(
      "each main push needs an independent concurrency group",
    );
    expect(validateCiWorkflow(ci.replace("npm audit --audit-level=high", "true"))).toContain(
      "CI must audit the build and test toolchain",
    );
    expect(validateCiWorkflow(ci.replace("run: npm audit --audit-level=high",
      "continue-on-error: true\n        run: npm audit --audit-level=high"))).toContain(
      "CI gates must not be marked continue-on-error",
    );
  });

  it.each([
    "--retries=0", "--workers=1", "--workers=2", "--repeat-each=100", "&& inputs.camera_comparison",
    "QRWARDEN_CAMERA_COMPARISON=1", "QRWARDEN_CAMERA_COMPARISON=2", 'exit "$status"',
    "23 7 * * 3", "test -s test-results/comparison/camera-preview.json",
    "--output=test-results/comparison-parallel || status=1", "test -s test-results/comparison-parallel/camera-preview.json",
    "github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch'",
  ])(
    "requires the scheduled and opt-in comparison to keep %s", async (required) => {
      const ci = await readFile(path.join(root, ".github/workflows/ci.yml"), "utf8");
      expect(validateCiWorkflow(ci.replace(required, ""))).toContain(
        "weekly and manual camera comparisons must retain 600 trials per worker configuration without retries",
      );
    },
  );

  it("collects both camera reports and fails on either unsuccessful run or missing report", async () => {
    const ci = await readFile(path.join(root, ".github/workflows/ci.yml"), "utf8");
    const step = ci.split("      - name: Compare WebKit camera previews weekly or on request\n")[1]?.split("\n\n")[0];
    const script = step?.split("        run: |\n")[1];
    if (!script) throw new Error("Missing camera comparison script");
    const cwd = await temporary();
    const serial = path.join(cwd, "test-results/comparison/camera-preview.json");
    const parallel = path.join(cwd, "test-results/comparison-parallel/camera-preview.json");
    for (const file of [serial, parallel]) await mkdir(path.dirname(file), { recursive: true });
    const run = (fail = "") => {
      const stub = 'npm() { echo "$QRWARDEN_CAMERA_COMPARISON"; [ "$QRWARDEN_CAMERA_COMPARISON" != "$FAIL" ]; }';
      const result = spawnSync("/bin/sh", ["-e", "-c", stub + "\n" + script], {
        cwd, encoding: "utf8", env: { FAIL: fail, PATH: "" },
      });
      expect(result.stdout).toBe("1\n2\n");
      return result.status;
    };
    await writeFile(serial, "{}");
    expect(run()).toBe(1);
    await writeFile(parallel, "{}");
    expect(run()).toBe(0);
    expect(run("1")).toBe(1);
    expect(run("2")).toBe(1);
    await writeFile(serial, "");
    expect(run()).toBe(1);
  });

  it.each(["preflight", "build", "screen", "attest", "verify-attestations", "finalize"])(
    "rejects a partial rerun entering the %s job", async (job) => {
      const text = await readFile(path.join(root, ".github/workflows/release.yml"), "utf8");
      const start = text.indexOf("\n  " + job + ":\n");
      expect(start).toBeGreaterThan(0);
      const changed = text.slice(0, start) + text.slice(start).replace('test "$GITHUB_RUN_ATTEMPT" = "1"', "true");
      expect(validateReleaseWorkflow(changed)).toContain(job + " must first reject release reruns");
    },
  );

  it.each([
    ["    needs: screen", "    needs: build"],
    ["    needs: attest", "    needs: build"],
    ["    needs: [preflight, build]", "    needs: build"],
    ["      contents: read\n    strategy:", "      contents: read\n      id-token: write\n    strategy:"],
    ["          cd release-output", "          npm ci\n          cd release-output"],
    ["sha256sum --check --strict \"$manifest\"", "true"],
    ["      - name: Download the screened replica", "      - run: npm test\n      - name: Download the screened replica"],
    ["      attestations: write\n      id-token: write", "      attestations: read"],
    ["  build:\n", "  build:\n    permissions: write-all\n"],
    ["  contents: read\n\nenv:", "  contents: write\n\nenv:"],
    ["    needs: preflight", "    needs: []"],
    ["screen-release-candidates.mjs", "skip.mjs"],
    ["steps.context.outputs.approver", "github.actor_id"],
    ["needs.preflight.outputs.source_digest", "github.sha"],
    ["needs.screen.outputs.archive_digest", "github.sha"],
    ["${{ github.run_id }}-${{ github.run_attempt }}", "1"],
    ["approved-unsigned-release-${{ github.run_id }}-${{ github.run_attempt }}", "approved-unsigned-release"],
    ["--screened-digest", "--ignored"],
  ])("requires isolated, screened, same-attempt attestations (%s)", async (required, replacement) => {
    const text = await readFile(path.join(root, ".github/workflows/release.yml"), "utf8");
    expect(text).toContain(required);
    expect(validateReleaseWorkflow(text.replace(required, replacement))).not.toEqual([]);
  });

  it.each([
    ["ref: ${{ github.sha }}", "ref: ${{ inputs.release_commit }}"],
    ['safe.directory "$GITHUB_WORKSPACE"', 'safe.directory "*"'],
    ["ci_digest: ${{ steps.context.outputs.digest }}", "ci_digest: stale"],
    ["ci_attempt: ${{ steps.context.outputs.attempt }}", "ci_attempt: 1"],
    ["EXPECTED_CI_DIGEST: ${{ needs.preflight.outputs.ci_digest }}", "EXPECTED_CI_DIGEST: missing"],
    ["node scripts/release/verify-release-context.mjs", "true"],
    ["--tested-digest", "--untested-digest"],
    ["--check --strict -", "--ignore-missing -"],
    ["steps.provenance.outputs.bundle-path", "steps.cyclone.outputs.bundle-path"],
    ["evidence/cyclonedx.json", "evidence/provenance.json"],
    ["attestation-evidence-second-", "attestation-evidence-first-"],
    ["--evidence evidence", "--evidence untrusted"],
    ["node scripts/release/release-evidence.mjs", "true"],
    ['--ci-run "$EXPECTED_CI_ATTEMPT"', '--ci-run "$GITHUB_RUN_ID/1"'],
    ['--source-digest "$EXPECTED_SOURCE_DIGEST"', '--source-digest "$EXPECTED_CI_DIGEST"'],
    ['>> "$GITHUB_STEP_SUMMARY"', "> /dev/null"],
    ["name: release-evidence-${{ github.run_id }}-${{ github.run_attempt }}", "name: evidence"],
    ["path: ${{ runner.temp }}/release-evidence.json", "path: approved-unsigned-release/"],
    ["overwrite: false", "overwrite: true"],
  ])("rejects release evidence drift in %s", async (source, replacement) => {
    const release = await readFile(path.join(root, ".github/workflows/release.yml"), "utf8");
    expect(release).toContain(source);
    expect(validateReleaseWorkflow(release.replace(source, replacement))).not.toEqual([]);
  });

  it("pins every action in every workflow and enforces the release topology", async () => {
    const workflowDirectory = path.join(root, ".github/workflows");
    for (const name of await readdir(workflowDirectory)) {
      if (!/\.ya?ml$/u.test(name)) continue;
      const text = await readFile(path.join(workflowDirectory, name), "utf8");
      expect(validateActionPins(text, name)).toEqual([]);
      expect(validateInstallScriptPolicy(text, name)).toEqual([]);
    }
    const release = await readFile(path.join(workflowDirectory, "release.yml"), "utf8");
    expect(release).toContain(`image: ${RELEASE_IMAGE}`);
    expect(release).not.toContain("verify-local-release-commit.mjs");
    expect(release).not.toContain("git verify-commit");
    expect(validateReleaseWorkflow(release)).toEqual([]);
    for (const missing of ["rootCertificates", "APT::Update::Error-Mode=any", "ca-certificates=20230311+deb12u1"]) {
      expect(validateReleaseWorkflow(release.replace(missing, ""))).toContain(
        "all three slim jobs must bootstrap HTTPS with the bundled roots and pinned CA package",
      );
    }
  });

  it("uses one revision for the validated and browser builds", async () => {
    const ci = await readFile(path.join(root, ".github/workflows/ci.yml"), "utf8");
    const missing = "all CI jobs must build the workflow revision";
    expect(validateCiWorkflow(ci)).toEqual([]);
    expect(validateCiWorkflow(ci.replace("${{ github.sha }}", "0000"))).toContain(missing);
    const proof = "the browser job must compare and expose the validated Pages manifest digest";
    for (const required of [
      "name: Verify Pages manifest ${{ needs.validate.outputs.dist_sha256 }}",
      "EXPECTED_DIGEST: ${{ needs.validate.outputs.dist_sha256 }}",
      'echo "$EXPECTED_DIGEST  dist.sha256" | sha256sum --check -',
    ]) {
      expect(validateCiWorkflow(ci.replace(required, "missing"))).toContain(proof);
    }
    expect(validateCiWorkflow(ci.replace("HOME: /root", "HOME: /root\n      QRWARDEN_COMMIT: stale"))).toContain(missing);
  });

  it("keeps the complete browser matrix and one required status across all shards", async () => {
    const ci = await readFile(path.join(root, ".github/workflows/ci.yml"), "utf8");
    expect(validateCiWorkflow(ci)).toEqual([]);
    for (const [from, to] of [
      ["needs: [validate, shards]", "needs: validate"],
      ["if: ${{ always() }}", "if: success()"],
      ["needs.validate.result", "'success'"],
      ["needs.shards.result", "'success'"],
      ['test "$SHARDS_RESULT" = success', "true"],
      ['BROWSER_SHARD: "4"', 'BROWSER_SHARD: "3"'],
      ['--shard="$BROWSER_SHARD/4"', "--shard=1/3"],
      ["shard: [1, 2, 3]", "shard: [1, 3]"],
      ["fail-fast: false", "fail-fast: true"],
      ["browser-part-${{ matrix.shard }}", "other"],
      ["container: *playwright", "container: node:latest"],
      ["steps: *browser-steps", "steps: []"],
      ["playwright-evidence-${{ env.BROWSER_SHARD }}", "playwright-evidence"],
      ["github.job == 'browser' && ", ""],
    ] as const) {
      expect(validateCiWorkflow(ci.replace(from, to)), from).not.toEqual([]);
    }
  });

  it("executes the required browser guard even for unsuccessful prerequisites", async () => {
    const ci = await readFile(path.join(root, ".github/workflows/ci.yml"), "utf8");
    const step = ci.split("      - name: Require successful prerequisites\n")[1]?.split("\n\n")[0];
    const script = step?.split("        run: |\n")[1];
    if (!script) throw new Error("Missing browser prerequisite script");
    const run = (job: string, shard: string, validation: string, parts?: string) =>
      spawnSync("sh", ["-e", "-c", script], {
        env: { GITHUB_JOB: job, BROWSER_SHARD: shard, VALIDATION_RESULT: validation, SHARDS_RESULT: parts },
      }).status;
    for (const shard of ["1", "2", "3"]) {
      expect(run("shards", shard, "success")).toBe(0);
      expect(run("browser", shard, "success", "success")).toBe(1);
    }
    expect(run("browser", "4", "success", "success")).toBe(0);
    expect(run("shards", "4", "success")).toBe(1);
    for (const result of ["failure", "skipped", "cancelled", ""]) {
      expect(run("shards", "1", result)).toBe(1);
      expect(run("browser", "4", result, "success")).toBe(1);
      expect(run("browser", "4", "success", result)).toBe(1);
    }
    expect(run("browser", "4", "success")).toBe(1);
  });

  it("rejects floating actions and weakened independent-build invariants", async () => {
    const release = await readFile(path.join(root, ".github/workflows/release.yml"), "utf8");
    expect(validateReleaseWorkflow(release.replace(/actions\/checkout@[0-9a-f]{40}/u, "actions/checkout@v7"))).toContainEqual(
      expect.stringContaining("not a full commit SHA"),
    );
    expect(validateActionPins('steps:\n  - uses: "actions/checkout@v7"\n')).toContainEqual(
      expect.stringContaining("not a full commit SHA"),
    );
    // A correctly shaped forty-character SHA proves immutability, not
    // provenance: an attacker-controlled owner or an unreviewed re-pin of a
    // legitimate action both satisfy the shape check and must still be
    // rejected for not being reviewed members of the allowlist.
    expect(
      validateActionPins(`steps:\n  - uses: attacker/checkout@${commit}\n`),
    ).toContainEqual(expect.stringContaining("not in the reviewed allowlist"));
    expect(
      validateActionPins(`steps:\n  - uses: actions/checkout@${commit}\n`),
    ).toContainEqual(expect.stringContaining("not in the reviewed allowlist"));
    expect(
      validateActionPins(`steps:\n  - uses: ${ACTIONS.setupNode}\n`),
    ).toEqual([]);
    // Deleting the browser job used to leave `npm run validate` green, so the
    // suite a release is gated on could vanish silently.
    const ci = await readFile(path.join(root, ".github/workflows/ci.yml"), "utf8");
    expect(validateCiWorkflow(ci)).toEqual([]);
    expect(ci).toContain(`image: ${PLAYWRIGHT_IMAGE}`);
    expect(validateCiWorkflow(ci.replace(/ {2}browser:[\s\S]*/u, ""))).toContain(
      "CI must run the production-serving browser suite",
    );
    expect(
      validateCiWorkflow(ci.replace(PLAYWRIGHT_IMAGE, PLAYWRIGHT_IMAGE.replace(/[0-9a-f]$/u, "0"))),
    ).toContain("the browser job must use the reviewed digest-pinned Playwright image exactly once");
    expect(
      validateCiWorkflow(
        ci.replace(
          "npm run validate:playwright-runtime -- --installed-root \"$PLAYWRIGHT_BROWSERS_PATH\"",
          "npx playwright install --with-deps chromium firefox webkit",
        ),
      ),
    ).toEqual(expect.arrayContaining([
      "CI must validate the installed Playwright runtime before the browser suite",
      "CI must not download Playwright browsers or OS dependencies at runtime",
    ]));
    expect(validateCiWorkflow(ci.replace("HOME: /root", "HOME: /github/home"))).toContain(
      "the root-run Playwright container must use its root-owned home directory",
    );
    expect(
      validateCiWorkflow(ci.replace("if: ${{ !cancelled() }}", "if: failure()")),
    ).toContain("CI must retain failed first-attempt browser evidence even when a retry passes");
    expect(
      validateCiWorkflow(ci.replace("npm audit --omit=dev --audit-level=high", "true")),
    ).toContain(
      "CI must fail on known high-severity advisories in the shipped dependency tree",
    );
    expect(
      validateCiWorkflow(
        ci.replace(
          "cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
          "cancel-in-progress: true",
        ),
      ),
    ).toContain("CI must not cancel in-progress runs for pushes to main");
    // A required step that is commented out, or a blocking gate annotated
    // continue-on-error, both satisfy a naive substring check while doing
    // nothing.
    expect(
      validateCiWorkflow(ci.replace("        run: npm run test:browser", "        # run: npm run test:browser")),
    ).toContain("CI must run the production-serving browser suite");
    expect(
      validateCiWorkflow(
        ci.replace(
          "      - name: Audit the shipped dependency tree\n        run:",
          "      - name: Audit the shipped dependency tree\n        continue-on-error: true\n        run:",
        ),
      ),
    ).toContain("the shipped-tree advisory gate must not be marked continue-on-error");
    expect(validateReleaseWorkflow(release.replace("replica: [first, second]", "replica: [first]"))).toContain(
      "release build must have exactly two named replicas",
    );
    expect(validateReleaseWorkflow(release.replace("environment: production-release", "environment: unprotected"))).toContain(
      "release preflight must enter the protected production-release environment exactly once",
    );
    expect(validateReleaseWorkflow(release.replace(`image: ${RELEASE_IMAGE}`, "image: node:24-bookworm-slim"))).toContain(
      "all three release jobs must use the locked release image digest",
    );
    expect(validateReleaseWorkflow(release.replace(/\n\s+sbom-path:.*\n/u, "\n"))).toContain(
      "CycloneDX SBOM attestation is missing",
    );
    expect(release).toContain(`QRWARDEN_GH_VERSION: ${GH_CLI_VERSION}`);
    expect(release).toContain(`QRWARDEN_GH_SHA256: ${GH_CLI_SHA256}`);
    expect(
      validateReleaseWorkflow(
        release.replace(
          "scripts/release/verify-attestations.mjs",
          "scripts/release/skip-attestation-readback.mjs",
        ),
      ),
    ).toContain("release attestation readback verifier is missing");
    const verifierStepStart = release.indexOf(
      "      - name: Require both replicas' provenance and CycloneDX attestations",
    );
    const verifierStepEnd = release.indexOf("\n  finalize:", verifierStepStart);
    expect(verifierStepStart).toBeGreaterThanOrEqual(0);
    expect(verifierStepEnd).toBeGreaterThan(verifierStepStart);
    const disabledVerifier =
      `${release.slice(0, verifierStepStart)}` +
      "      - name: Require both replicas' provenance and CycloneDX attestations\n" +
      "        run: true # scripts/release/verify-attestations.mjs\n" +
      "        # --version '${{ inputs.release_version }}'\n" +
      "        # --commit '${{ inputs.release_commit }}'\n" +
      "        # --run-id '${{ github.run_id }}'\n" +
      "        # --run-attempt '${{ github.run_attempt }}'\n" +
      release.slice(verifierStepEnd);
    expect(disabledVerifier).not.toBe(release);
    expect(validateReleaseWorkflow(disabledVerifier)).toContain(
      "release attestation readback must execute the exact verifier command",
    );
    expect(
      validateReleaseWorkflow(
        release.replace(
          "          set -euo pipefail\n          node scripts/release/verify-attestations.mjs \\",
          "          set -euo pipefail\n          exit 0\n          node scripts/release/verify-attestations.mjs \\",
        ),
      ),
    ).toContain("release attestation readback must execute the exact verifier command");
    expect(
      validateReleaseWorkflow(
        release.replace("needs: [preflight, screen, verify-attestations]", "needs: build"),
      ),
    ).toContain("candidate finalization must depend on successful attestation readback");
    expect(
      validateReleaseWorkflow(
        release.replace(GH_CLI_SHA256, "0".repeat(64)),
      ),
    ).toContain("attestation readback must checksum the reviewed GitHub CLI archive");
    expect(
      validateReleaseWorkflow(
        release.replace("name: unsigned-release-first", "name: unsigned-release-other"),
      ),
    ).toContain("attestation readback and finalization must each download the first replica");
    expect(
      validateReleaseWorkflow(
        release.replace("digest-mismatch: error", "digest-mismatch: warn"),
      ),
    ).toContain("every workflow artifact download must reject digest mismatch");
    expect(
      validateReleaseWorkflow(
        release.replace(
          "      - name: Require both replicas' provenance and CycloneDX attestations",
          "      - name: Require both replicas' provenance and CycloneDX attestations\n        continue-on-error: true",
        ),
      ),
    ).toContain("release gates must not be marked continue-on-error");
    expect(validateReleaseWorkflow(release.replace("path: candidates/second", "path: candidates/first"))).toContain(
      "second replica must download to an isolated directory",
    );
    expect(validateReleaseWorkflow(release.replace("scripts/release/compare-release-candidates.mjs", "scripts/release/no-compare.mjs"))).toContain(
      "bytewise candidate comparison is missing",
    );
    expect(validateReleaseWorkflow(release.replace("npm run release:wrangler:check", "npm run release:wrangler:skip"))).toContain(
      "committed Wrangler configuration gate is missing",
    );
    expect(
      validateReleaseWorkflow(
        release.replace(
          "node scripts/validate-release-readiness.mjs",
          "node scripts/validate-release-readiness.mjs\n          node scripts/release/verify-local-release-commit.mjs",
        ),
      ),
    ).toContain(
      "release workflow must rely on GitHub signature preflight without a local keyring",
    );
    expect(
      validateReleaseWorkflow(
        release.replace(
          "npm run release:wrangler:check",
          "npm run release:wrangler:check\n          npm run release:validate",
        ),
      ),
    ).toContain(
      "release workflow must rely on GitHub signature preflight without a local keyring",
    );
    expect(
      validateInstallScriptPolicy(
        release.replace("--strict-allow-scripts", "--dangerously-allow-all-scripts"),
        "release.yml",
      ),
    ).toEqual(expect.arrayContaining([
      expect.stringContaining("must never bypass"),
      expect.stringContaining("must explicitly enable strict"),
    ]));
    expect(
      validateInstallScriptPolicy(
        release.replace("node scripts/validate-install-script-policy.mjs", "node scripts/skip-install-policy.mjs"),
        "release.yml",
      ),
    ).toContainEqual(expect.stringContaining("must prove install-script enforcement"));
  });

  it("keeps local release validation fail-closed on an unverifiable commit", async () => {
    const calls: Array<{ root: string; args: string[] }> = [];
    expect(() =>
      verifyLocalReleaseCommit({
        root,
        executeGit: (workingDirectory: string, args: string[]) => {
          calls.push({ root: workingDirectory, args });
          if (args[0] === "rev-parse") return "a".repeat(40);
          throw new Error("no trusted signing key");
        },
      }),
    ).toThrow("release commit must have a locally verifiable signature");
    expect(calls).toEqual([
      { root, args: ["rev-parse", "HEAD"] },
      { root, args: ["--no-replace-objects", "verify-commit", "a".repeat(40)] },
    ]);

    const metadata = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(metadata.scripts["release:validate"]).toContain(
      "node scripts/release/verify-local-release-commit.mjs",
    );
    const readiness = await readFile(path.join(root, "scripts/validate-release-readiness.mjs"), "utf8");
    expect(readiness).not.toContain("verify-commit");
  });

  it("binds GitHub release API calls to the repository in release constants", () => {
    const releaseConstants = {
      github: { owner: "iAnonymous3000", repository: "qrwarden" },
    };
    expect(
      assertGitHubRepository("iAnonymous3000/qrwarden", releaseConstants),
    ).toBe("iAnonymous3000/qrwarden");
    for (const repository of [
      "other/qrwarden",
      "iAnonymous3000/other",
      "ianonymous3000/qrwarden",
    ]) {
      expect(() => assertGitHubRepository(repository, releaseConstants)).toThrow(
        "GITHUB_REPOSITORY must exactly match release/constants.json GitHub owner/repository",
      );
    }
  });

  it("wires release readiness to the strict dated changelog contract", async () => {
    const readiness = await readFile(path.join(root, "scripts/validate-release-readiness.mjs"), "utf8");
    expect(readiness).toContain("extractVersionChangelog(changelog, packageMetadata.version)");
    expect(readiness).not.toContain("changelog.includes");
  });

  it("locks platform reporting endpoints out of the Cloudflare baseline", async () => {
    const baseline = JSON.parse(
      await readFile(path.join(root, "release/cloudflare-baseline.json"), "utf8"),
    ) as {
      disabledAccountFeatures: string[];
      requiredOperationalControls: string[];
    };
    expect(baseline.disabledAccountFeatures).toContain("Network Error Logging");
    expect(baseline.requiredOperationalControls).toContain(
      "no NEL, Report-To, or Reporting-Endpoints response headers",
    );
  });
});

describe("release candidate finalization", () => {
  it("refuses to recursively clear any directory except repository release-output", () => {
    expect(assertReleaseOutputDirectory(root, path.join(root, "release-output"))).toBe(
      path.join(root, "release-output"),
    );
    expect(() => assertReleaseOutputDirectory(root, root)).toThrow(
      "repository release-output directory",
    );
    expect(() => assertReleaseOutputDirectory(root, path.join(root, "src"))).toThrow(
      "repository release-output directory",
    );
  });

  it("extracts one dated version section and rejects an Unreleased heading", () => {
    const changelog = "# Changelog\n\n## [0.1.0] - 2026-07-15\n\n### Added\n\n- One.\n\n## [0.0.1] - 2026-01-01\n\n### Added\n\n- Old.\n";
    expect(extractVersionChangelog(changelog, "0.1.0")).toBe(
      "## [0.1.0] - 2026-07-15\n\n### Added\n\n- One.\n",
    );
    expect(() => extractVersionChangelog(changelog.replace("2026-07-15", "Unreleased"), "0.1.0")).toThrow(
      "exactly one dated heading",
    );
    expect(() =>
      extractVersionChangelog(
        changelog.replace(
          "## [0.1.0] - 2026-07-15",
          "## [0.1.0] - Unreleased\n\n## [0.1.0] - 2026-07-15",
        ),
        "0.1.0",
      ),
    ).toThrow("duplicate version headings");
    for (const malformed of ["## [0.1.0]", "## [0.1.0] Unreleased"]) {
      expect(() =>
        extractVersionChangelog(
          changelog.replace(
            "## [0.1.0] - 2026-07-15",
            `${malformed}\n\n## [0.1.0] - 2026-07-15`,
          ),
          "0.1.0",
        ),
      ).toThrow("duplicate version headings");
    }
    expect(
      extractVersionChangelog(
        changelog.replace(
          "## [0.0.1] - 2026-01-01",
          "## Notes\n\n- Not part of this release.\n\n##  [0.0.1] - 2026-01-01",
        ),
        "0.1.0",
      ),
    ).not.toContain("Not part of this release");
  });

  it("approves only two closed, byte-identical, manifest-authenticated sets", async () => {
    const work = await temporary();
    const first = path.join(work, "first");
    const second = path.join(work, "second");
    const approved = path.join(work, "approved");
    await writeCandidate(first);
    await cp(first, second, { recursive: true });
    for (const testedDigest of ["", "f".repeat(64)]) {
      await expect(compareReleaseCandidates({
        first, second, output: approved, version: "0.1.0", commit, testedDigest, sourceDigest,
      })).rejects.toThrow("browser-tested distribution");
      await expect(readdir(approved)).rejects.toMatchObject({ code: "ENOENT" });
    }
    const testedDigest = sha256(await readFile(path.join(first, "qrwarden-0.1.0-dist-files.sha256")));
    const replicas = { first, second, output: approved, version: "0.1.0", commit, testedDigest, sourceDigest };
    for (const screenedDigest of [undefined, "", "d".repeat(64)]) {
      await expect(compareReleaseCandidates({ ...replicas, screenedDigest })).rejects.toThrow("pre-attestation");
      await expect(readdir(approved)).rejects.toMatchObject({ code: "ENOENT" });
    }
    const screenedDigest = sha256(await readFile(path.join(first, "qrwarden-0.1.0-archive.sha256")));
    const { names, approvedManifestSha256 } = await compareReleaseCandidates({ ...replicas, screenedDigest });
    expect(approvedManifestSha256).toBe(sha256(await readFile(path.join(first, "qrwarden-0.1.0-archive.sha256"))));
    expect(await readdir(approved)).toEqual(names);
    for (const name of names) {
      expect(await readFile(path.join(approved, name))).toEqual(await readFile(path.join(first, name)));
    }
  });

  it.each([
    ["an unexpected directory", (dir: string) => mkdir(path.join(dir, "empty")), "file set"],
    ["a linked artifact", async (dir: string) => {
      const name = path.join(dir, "qrwarden-0.1.0-dist.tar.gz");
      const copy = path.join(dir, "../outside");
      await cp(name, copy);
      await rm(name);
      await symlink(copy, name);
    }, "file set"],
    ["a stale outer digest", (dir: string) => writeFile(path.join(dir, "qrwarden-0.1.0-source.tar.gz"), "other"),
      "archive manifest"],
  ] as const)("rejects %s in either candidate", async (_label, change, reason) => {
    const work = await temporary();
    const first = path.join(work, "first");
    const second = path.join(work, "second");
    const output = path.join(work, "approved");
    await writeCandidate(first);
    await cp(first, second, { recursive: true });
    const testedDigest = sha256(await readFile(path.join(first, "qrwarden-0.1.0-dist-files.sha256")));
    await change(second);
    await expect(compareReleaseCandidates({
      first, second, output, version: "0.1.0", commit, testedDigest, sourceDigest,
    })).rejects.toThrow(reason);
    await expect(readdir(output)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([
    ["an extra file", gzipTar(tarFixture({ ...readerFiles, "unexpected.js": "extra" }))],
    ["a stale file", gzipTar(tarFixture({ ...readerFiles, "index.html": "stale\n" }))],
    ["an invalid archive", Buffer.from("dist archive\n")],
  ] as const)("rejects two identical sets with a tested manifest and %s inside the dist tarball", async (_label, archive) => {
    const work = await temporary();
    const first = path.join(work, "first");
    const second = path.join(work, "second");
    const output = path.join(work, "approved");
    await writeCandidate(first, "source\n", archive);
    await cp(first, second, { recursive: true });
    const testedDigest = sha256(await readFile(path.join(first, "qrwarden-0.1.0-dist-files.sha256")));
    await expect(compareReleaseCandidates({
      first, second, output, version: "0.1.0", commit, testedDigest, sourceDigest,
    })).rejects.toThrow(/distribution archive/u);
    await expect(readdir(output)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([undefined, "", sourceDigest])("rejects two identical rewrapped sources without a Git match (%s)", async (pin) => {
    const work = await temporary();
    const first = path.join(work, "first");
    const second = path.join(work, "second");
    const output = path.join(work, "approved");
    await writeCandidate(first, "consistent but unrelated source\n");
    await cp(first, second, { recursive: true });
    const testedDigest = sha256(await readFile(path.join(first, "qrwarden-0.1.0-dist-files.sha256")));
    await expect(compareReleaseCandidates({
      first, second, output, version: "0.1.0", commit, testedDigest, sourceDigest: pin,
    })).rejects.toThrow("independently reconstructed Git source");
    await expect(readdir(output)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects independently valid sets when any candidate byte differs", async () => {
    const work = await temporary();
    const first = path.join(work, "first");
    const second = path.join(work, "second");
    await writeCandidate(first, "source one\n");
    await writeCandidate(second, "source two\n");
    await expect(
      compareReleaseCandidates({
        first,
        second,
        output: path.join(work, "approved"),
        sourceDigest,
        testedDigest: sha256(await readFile(path.join(first, "qrwarden-0.1.0-dist-files.sha256"))),
        version: "0.1.0",
        commit,
      }),
    ).rejects.toThrow("independent release candidates differ");
  });
});
