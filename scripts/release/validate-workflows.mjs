import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { isReleaseCommand, sha256 } from "./release-contract.mjs";

export const ACTIONS = Object.freeze({
  checkout: "actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0",
  attest: "actions/attest@a1948c3f048ba23858d222213b7c278aabede763",
  upload: "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
  download: "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333",
  setupNode: "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
});

const ALLOWED_ACTIONS = Object.freeze(new Set(Object.values(ACTIONS)));
export const RELEASE_IMAGE = "node:24.18.0-bookworm-slim@sha256:d45d78e7929b46875bbd4e29bea672d5bc48186c6c3588306521c815e78352d6";
export const PLAYWRIGHT_IMAGE = "mcr.microsoft.com/playwright:v1.66.1-noble@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199";
export const GH_CLI_VERSION = "2.96.0";
export const GH_CLI_SHA256 = "83d5c2ccad5498f58bf6368acb1ab32588cf43ab3a4b1c301bf36328b1c8bd60";

function occurrences(text, fragment) {
  return text.split(fragment).length - 1;
}

function withoutInactiveComments(text) {
  return text.split("\n").map((line) => {
    let quote = "";
    let escaped = false;
    for (let index = 0; index < line.length; index += 1) {
      const character = line[index];
      if (quote === '"') {
        if (escaped) {
          escaped = false;
        } else if (character === "\\") {
          escaped = true;
        } else if (character === quote) {
          quote = "";
        }
        continue;
      }
      if (quote === "'") {
        if (character === quote) quote = "";
        continue;
      }
      if (character === '"' || character === "'") {
        quote = character;
        continue;
      }
      if (character === "#" && (index === 0 || /\s/u.test(line[index - 1]))) {
        return line.slice(0, index).trimEnd();
      }
    }
    return line;
  }).join("\n");
}

function indentation(line) {
  return /^ */u.exec(line)?.[0].length ?? 0;
}

function indentedBlock(lines, start, parentIndent) {
  let end = start + 1;
  while (
    end < lines.length &&
    (lines[end].trim() === "" || indentation(lines[end]) > parentIndent)
  ) {
    end += 1;
  }
  return lines.slice(start, end);
}

function namedStep(text, jobName, stepName) {
  const lines = text.split("\n");
  const jobStart = lines.indexOf(`  ${jobName}:`);
  if (jobStart === -1 || jobStart !== lines.lastIndexOf(lines[jobStart])) return [];
  const job = indentedBlock(lines, jobStart, 2);
  const stepStart = job.indexOf(`      - name: ${stepName}`);
  if (stepStart === -1 || stepStart !== job.lastIndexOf(job[stepStart])) return [];
  return indentedBlock(job, stepStart, 6);
}

function logicalShellCommands(step) {
  const run = step.filter((line) => /^ {8}run:/u.test(line));
  if (run.length !== 1) return [];
  const runStart = step.indexOf(run[0]);
  const value = run[0].slice("        run:".length).trim();
  const body = indentedBlock(step, runStart, 8).slice(1);
  if (value !== "|") return body.some((line) => line.trim() !== "") ? [] : [value];
  const commands = [];
  let pending = "";
  for (const line of body) {
    const command = line.trim();
    if (command === "") continue;
    if (command.endsWith("\\")) {
      pending += `${command.slice(0, -1).trimEnd()} `;
      continue;
    }
    commands.push(`${pending}${command}`);
    pending = "";
  }
  if (pending !== "") commands.push(pending.trimEnd());
  return commands;
}

function executes(step, ...expected) {
  const commands = logicalShellCommands(step);
  return commands.length === expected.length && commands.every((command, i) => command === expected[i]);
}

// A skipped gate can leave the entire job green. Check both jobs and steps,
// reserving only the exact conditions attached to their reviewed locations.
const CONDITION = /^\s*(?:-\s*)?["']?if["']?\s*:/imu;
const ALLOW_FAILURE = /^\s*(?:-\s*)?["']?continue-on-error["']?\s*:/imu;
const INSTALL_PROOF = "node scripts/validate-install-script-policy.mjs";
const LOCKED_INSTALL = "npm ci --ignore-scripts=false --strict-allow-scripts";

export function validateActionPins(text, label = "workflow") {
  const errors = [];
  for (const [index, line] of text.split("\n").entries()) {
    if (!/^\s*-?\s*uses:/u.test(line)) continue;
    const match = /^\s*-?\s*uses:\s*(?:"([^"]+)"|'([^']+)'|([^\s#]+))(?:\s+#.*)?$/u.exec(line);
    if (match === null) {
      errors.push(`${label}:${index + 1} action reference cannot be parsed safely`);
      continue;
    }
    const reference = match[1] ?? match[2] ?? match[3];
    if (reference.startsWith("./")) continue;
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]*@[0-9a-f]{40}$/u.test(reference) &&
        !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/u.test(reference)) {
      errors.push(`${label}:${index + 1} action reference is not a full commit SHA: ${reference}`);
      continue;
    }
    // A well-formed SHA only proves the reference is immutable, not that it is
    // one of ours: any owner/repo pinned to any forty hex characters satisfies
    // the shape. Every third-party action must be a reviewed member of
    // ACTIONS, so adding or re-pinning one is a deliberate, visible edit here
    // rather than a silent change inside a workflow file.
    if (!ALLOWED_ACTIONS.has(reference)) {
      errors.push(
        `${label}:${index + 1} action is not in the reviewed allowlist: ${reference}`,
      );
    }
  }
  return errors;
}

export function validateInstallScriptPolicy(text, label = "workflow") {
  const errors = [];
  const lines = text.split("\n");
  let lastProof = -1;
  let lastScriptsEnabledInstall = -1;
  if (/dangerously[-_]allow[-_]all[-_]scripts/iu.test(text)) {
    errors.push(`${label} must never bypass the dependency install-script allowlist`);
  }
  for (const [index, line] of lines.entries()) {
    if (line.includes(INSTALL_PROOF)) lastProof = index;
    if (!line.includes("npm ci") || !line.includes("--ignore-scripts=false")) continue;
    if (!line.includes("--strict-allow-scripts")) {
      errors.push(`${label}:${index + 1} scripts-enabled npm ci must explicitly enable strict allowlist enforcement`);
    }
    if (lastProof <= lastScriptsEnabledInstall) {
      errors.push(`${label}:${index + 1} must prove install-script enforcement before scripts-enabled npm ci`);
    }
    lastScriptsEnabledInstall = index;
  }
  return errors;
}

// One job can request an OIDC token. Changes to its reviewed steps, shell,
// subjects or action inputs require a deliberate review of this small block.
// Pin the executable lines only, once comments have been removed.
const ATTEST_JOB_SHA256 = "54a024e9d6e54e581a0d2fd4ce08bf58a1549a5b7090604c4c4febdd6901a2e3";
const RUN_SUFFIX = "-${{ github.run_id }}-${{ github.run_attempt }}";

function validateReleaseJobs(text, errors) {
  const lines = text.split("\n");
  const jobs = ["preflight", "build", "screen", "attest", "verify-attestations", "finalize"];
  const jobsBlock = indentedBlock(lines, lines.indexOf("jobs:"), 0).slice(1);
  const declarations = jobsBlock.filter((line) => /^  \S/u.test(line));
  if (declarations.join("\n") !== jobs.map((job) => "  " + job + ":").join("\n")) {
    errors.push("release workflow must contain the six reviewed jobs");
    return;
  }
  if (occurrences(text, "permissions:") !== 7 || !text.includes("\npermissions:\n  contents: read\n\n") ||
      /write-all|read-all/u.test(text) || occurrences(text, ": write") !== 2) {
    errors.push("the release workflow must default to read-only permissions");
  }
  const guard = "Require a fresh release dispatch";
  for (const job of jobs) {
    const block = indentedBlock(lines, lines.indexOf("  " + job + ":"), 2).slice(1).filter((line) => line.trim());
    const permissions = indentedBlock(block, block.indexOf("    permissions:"), 4).slice(1).map((line) => line.trim());
    const expected = ["contents: read"];
    if (job === "preflight" || job === "finalize") expected.push("actions: read");
    if (job === "verify-attestations") expected.push("attestations: read");
    if (job === "attest") expected.push("attestations: write", "id-token: write");
    if (permissions.join(",") !== expected.join(",")) errors.push(job + " has unexpected release permissions");
    if (block[block.indexOf("    steps:") + 1] !== "      - name: " + guard ||
        !executes(namedStep(text, job, guard), 'test "$GITHUB_RUN_ATTEMPT" = "1"')) {
      errors.push(job + " must first reject release reruns");
    }
    if (job === "attest" && sha256(block.join("\n")) !== ATTEST_JOB_SHA256) {
      errors.push("the isolated attestation job differs from the reviewed download, checks and attestations");
    }
    if (job === "build" && !block.includes("    needs: preflight") ||
        job === "screen" && !block.includes("    needs: [preflight, build]") ||
        job === "verify-attestations" && !block.includes("    needs: attest")) {
      errors.push(job + " depends on the wrong upstream jobs");
    }
  }
  if (!executes(namedStep(text, "screen", "Require matching replicas, tested distribution and Git source"),
        "node scripts/release/screen-release-candidates.mjs") ||
      !text.includes("source_digest: ${{ steps.context.outputs.source_digest }}") ||
      occurrences(text, "EXPECTED_SOURCE_DIGEST: ${{ needs.preflight.outputs.source_digest }}") !== 2 ||
      !text.includes("archive_digest: ${{ steps.compare.outputs.archive_digest }}") ||
      occurrences(text, "SCREENED_DIGEST: ${{ needs.screen.outputs.archive_digest }}") !== 2) {
    errors.push("both replicas must match the independent source and distribution before attestation");
  }
}

export function validateReleaseWorkflow(text) {
  // Comments are not workflow structure and shell comments are not commands.
  // Removing both before checking invariants prevents a disabled gate from
  // satisfying a policy check merely by retaining the expected text.
  text = withoutInactiveComments(text);
  const errors = [
    ...validateActionPins(text, "release.yml"),
    ...validateInstallScriptPolicy(text, "release.yml"),
  ];
  const requireText = (fragment, message) => {
    if (!text.includes(fragment)) errors.push(message);
  };
  if (CONDITION.test(text)) errors.push("release gates must run unconditionally");
  if (ALLOW_FAILURE.test(text)) {
    errors.push("release gates must not be marked continue-on-error");
  }
  requireText("workflow_dispatch:", "release workflow must be manually dispatched");
  if (/^\s+(?:push|pull_request|schedule):/mu.test(text)) {
    errors.push("release workflow must not run from push, pull_request, or schedule");
  }
  requireText("group: qrwarden-production-release", "release concurrency group is missing");
  requireText("cancel-in-progress: false", "release concurrency must never cancel an in-progress candidate");
  if (occurrences(text, "environment: production-release") !== 1) {
    errors.push("release preflight must enter the protected production-release environment exactly once");
  }
  validateReleaseJobs(text, errors);
  if (occurrences(text, "replica: [first, second]") !== 2) {
    errors.push("release build must have exactly two named replicas");
  }
  if (occurrences(text, `image: ${RELEASE_IMAGE}`) !== 3) {
    errors.push("all three release jobs must use the locked release image digest");
  }
  if (occurrences(text, "options: --platform linux/amd64") !== 3) {
    errors.push("all three release jobs must force linux/amd64");
  }
  if (occurrences(text, "git=1:2.39.5-0+deb12u3") !== 3) {
    errors.push("all three release jobs must install the exact source-archive Git tool");
  }
  if (!["preflight", "build", "finalize"].every((job) =>
    logicalShellCommands(namedStep(text, job, "Install the exact source-archive Git tool"))
      .some((line) => line.startsWith("apt-get ") && line.endsWith("git=1:2.39.5-0+deb12u3 openssh-client=1:9.2p1-2+deb12u10")))) {
    errors.push("all three release jobs need the pinned SSH signature verifier");
  }
  const trust = 'git config --global --add safe.directory "$GITHUB_WORKSPACE"';
  if (occurrences(text, "safe.directory") !== 3 ||
      !["preflight", "build", "finalize"].every((job) =>
        logicalShellCommands(namedStep(text, job, "Install the exact source-archive Git tool")).includes(trust))) {
    errors.push("container Git trust must be scoped to the release workspace");
  }
  for (const fragment of [
    'require("node:tls").rootCertificates.join("\\n")',
    'apt-get -o "Acquire::https::CaInfo=$ca_bundle" -o APT::Update::Error-Mode=any update',
    'apt-get -o "Acquire::https::CaInfo=$ca_bundle" install --yes --no-install-recommends ca-certificates=20230311+deb12u1',
  ]) {
    if (occurrences(text, fragment) !== 3) {
      errors.push("all three slim jobs must bootstrap HTTPS with the bundled roots and pinned CA package");
      break;
    }
  }
  requireText("snapshot.debian.org/archive/debian/20260713T000000Z", "Git must come from the timestamp-pinned Debian snapshot");
  requireText("GITHUB_REF_PROTECTED", "release preflight must enforce protected main");
  requireText("scripts/release/verify-release-context.mjs", "release GitHub context verification is missing");
  requireText("node scripts/validate-release-constants.mjs --release", "release constants gate is missing");
  requireText("node scripts/validate-release-readiness.mjs", "internal release readiness gate is missing");
  if (
    text.includes("verify-local-release-commit.mjs") ||
    text.includes("git verify-commit") ||
    text.includes("release:validate")
  ) {
    errors.push("release workflow must rely on GitHub signature preflight without a local keyring");
  }
  requireText("npm run release:wrangler:check", "committed Wrangler configuration gate is missing");
  if (!executes(namedStep(text, "build", "Install dependencies from an empty job-local cache"),
    "set -euo pipefail", 'test ! -e "$NPM_CONFIG_CACHE"', INSTALL_PROOF, LOCKED_INSTALL)) {
    errors.push("independent builds must prove the pinned install policy and install from an empty cache");
  }
  requireText("scripts/release/assemble-release-candidate.mjs", "locked release artifact assembly is missing");
  requireText("SOURCE_DATE_EPOCH", "release build must derive SOURCE_DATE_EPOCH");
  requireText("NPM_CONFIG_CACHE: /tmp/qrwarden-npm-cache", "release build must use an isolated npm cache");
  if (occurrences(text, `uses: ${ACTIONS.attest}`) !== 2) {
    errors.push("each replica must create exactly one provenance and one SBOM attestation");
  }
  requireText("sbom-path:", "CycloneDX SBOM attestation is missing");
  requireText("attestations: write", "attestation permission is missing");
  requireText("id-token: write", "OIDC permission is missing");
  if (occurrences(text, "attestations: read") !== 1) {
    errors.push("release attestation readback must have exactly one read-only attestation permission");
  }
  requireText("verify-attestations:", "release attestation readback job is missing");
  requireText(
    "scripts/release/verify-attestations.mjs",
    "release attestation readback verifier is missing",
  );
  const verifierCommands = logicalShellCommands(namedStep(
    text,
    "verify-attestations",
    "Require both replicas' provenance and CycloneDX attestations",
  ));
  const exactVerifierCommand =
    'node scripts/release/verify-attestations.mjs --artifacts attestation-candidate --evidence evidence ' +
    '--version "$QRWARDEN_RELEASE_VERSION" --commit "$QRWARDEN_RELEASE_COMMIT" ' +
    '--run-id "$GITHUB_RUN_ID" --run-attempt "$GITHUB_RUN_ATTEMPT"';
  if (
    verifierCommands.length !== 2 ||
    verifierCommands[0] !== "set -euo pipefail" ||
    verifierCommands[1] !== exactVerifierCommand
  ) {
    errors.push("release attestation readback must execute the exact verifier command");
  }
  requireText(
    "path: attestation-candidate",
    "attestation readback must use an isolated downloaded candidate",
  );
  requireText(
    `QRWARDEN_GH_VERSION: ${GH_CLI_VERSION}`,
    "attestation readback must install the reviewed GitHub CLI version",
  );
  requireText(
    `QRWARDEN_GH_SHA256: ${GH_CLI_SHA256}`,
    "attestation readback must checksum the reviewed GitHub CLI archive",
  );
  requireText(
    `releases/download/v\${QRWARDEN_GH_VERSION}/gh_\${QRWARDEN_GH_VERSION}_linux_amd64.tar.gz`,
    "attestation readback must download the pinned linux/amd64 GitHub CLI archive",
  );
  const installGh = logicalShellCommands(namedStep(
    text, "verify-attestations", "Install the checksum-pinned GitHub CLI verifier",
  ));
  if (installGh.length !== 8 || installGh[0] !== "set -euo pipefail" ||
      installGh[1] !== 'archive="$RUNNER_TEMP/gh_${QRWARDEN_GH_VERSION}_linux_amd64.tar.gz"' ||
      !installGh[2].endsWith('--output "$archive"') ||
      installGh[3] !== 'echo "$QRWARDEN_GH_SHA256  $archive" | sha256sum --check --strict' ||
      installGh[4] !== 'tar --extract --gzip --file "$archive" --directory "$RUNNER_TEMP"' ||
      installGh[5] !== 'bin="$RUNNER_TEMP/gh_${QRWARDEN_GH_VERSION}_linux_amd64/bin"' ||
      !installGh[6].startsWith('test "$("$bin/gh" --version ') ||
      installGh[7] !== 'echo "$bin" >> "$GITHUB_PATH"') {
    errors.push("GitHub CLI must be verified before extraction and selected for attestation readback");
  }
  requireText(
    `gh version ${GH_CLI_VERSION} (2026-07-02)`,
    "attestation readback must assert the installed GitHub CLI version",
  );
  requireText("GH_TOKEN: ${{ github.token }}", "attestation readback must use the job-scoped token");
  for (const variable of ["RELEASE_VERSION", "RELEASE_COMMIT"]) {
    requireText("QRWARDEN_" + variable + ": ${{ inputs." + variable.toLowerCase() + " }}",
      "release inputs must be passed through environment variables");
  }
  if (occurrences(text, "ref: ${{ github.sha }}") !== 5 ||
      occurrences(text, "uses: " + ACTIONS.checkout) !== 5 ||
      occurrences(text, "${{ inputs.") !== 2) {
    errors.push("release checkouts must use the workflow revision and keep inputs out of shell commands");
  }
  const verifyContext = "node scripts/release/verify-release-context.mjs";
  if (!executes(namedStep(text, "preflight", "Verify protected main, signature, version, and absent release identity"), verifyContext) ||
      !executes(namedStep(text, "finalize", "Recheck the release context and the exact CI attempt"), verifyContext) ||
      occurrences(text, "EXPECTED_CI_DIGEST: ${{ needs.preflight.outputs.ci_digest }}") !== 3 ||
      !text.includes("approver: ${{ steps.context.outputs.approver }}") ||
      !text.includes("EXPECTED_APPROVER: ${{ needs.preflight.outputs.approver }}") ||
      !text.includes("EXPECTED_CI_ATTEMPT: ${{ needs.preflight.outputs.ci_attempt }}") ||
      !text.includes("ci_digest: ${{ steps.context.outputs.digest }}") ||
      !text.includes("ci_attempt: ${{ steps.context.outputs.attempt }}")) {
    errors.push("preflight and finalization must verify the same protected CI attempt and digest");
  }
  if (!executes(namedStep(text, "build", "Run source and release-readiness gates"),
        "set -euo pipefail", "umask 022", "npm run validate",
        "node scripts/validate-release-constants.mjs --release",
        "node scripts/validate-release-readiness.mjs", "npm run release:wrangler:check") ||
      !executes(namedStep(text, "build", "Build the closed production tree"),
        "set -euo pipefail", "umask 022", "npm run build")) {
    errors.push("the build must execute all release-readiness gates");
  }
  const gate = "Match this replica to the browser-tested distribution";
  const gateCommands = logicalShellCommands(namedStep(text, "build", gate));
  if (gateCommands.length !== 2 || gateCommands[0] !== "set -euo pipefail" ||
      gateCommands[1] !== 'echo "$EXPECTED_CI_DIGEST  release-output/qrwarden-$QRWARDEN_RELEASE_VERSION-dist-files.sha256" | sha256sum --check --strict -' ||
      text.indexOf(gate) < text.indexOf("scripts/release/assemble-release-candidate.mjs") ||
      text.indexOf(gate) > text.indexOf("uses: " + ACTIONS.attest)) {
    errors.push("every assembled replica must match the browser-tested digest before attestation");
  }
  const approval = logicalShellCommands(namedStep(
    text, "finalize", "Require byte-identical closed artifact sets and manifests",
  ));
  if (approval.length !== 3 || approval[0] !== "set -euo pipefail" || approval[1] !== "umask 022" ||
      approval[2] !== 'node scripts/release/compare-release-candidates.mjs --first candidates/first ' +
        '--second candidates/second --output approved-unsigned-release --version "$QRWARDEN_RELEASE_VERSION" ' +
        '--commit "$QRWARDEN_RELEASE_COMMIT" --tested-digest "$EXPECTED_CI_DIGEST" --screened-digest "$SCREENED_DIGEST"') {
    errors.push("final approval must bind both candidates to the tested digest");
  }
  const capture = namedStep(text, "finalize", "Record the approved files and exact run attempts");
  const upload = namedStep(text, "finalize", "Upload the release record separately");
  const candidate = namedStep(text, "finalize", "Upload the approved unsigned release candidate");
  if (!executes(capture, "set -euo pipefail",
      'node scripts/release/release-evidence.mjs --directory approved-unsigned-release ' +
      '--version "$QRWARDEN_RELEASE_VERSION" --commit "$QRWARDEN_RELEASE_COMMIT" ' +
      '--release-run "$GITHUB_RUN_ID/$GITHUB_RUN_ATTEMPT" --ci-run "$EXPECTED_CI_ATTEMPT" ' +
      '--source-digest "$EXPECTED_SOURCE_DIGEST" --tested-digest "$EXPECTED_CI_DIGEST" ' +
      '--screened-digest "$SCREENED_DIGEST" --output "$RUNNER_TEMP/release-evidence.json" >> "$GITHUB_STEP_SUMMARY"') ||
      !capture.includes("          EXPECTED_SOURCE_DIGEST: ${{ needs.preflight.outputs.source_digest }}") ||
      !candidate.includes("          path: approved-unsigned-release/") ||
      text.indexOf(candidate[0]) > text.indexOf(capture[0]) || text.indexOf(capture[0]) > text.indexOf(upload[0]) ||
      upload.slice(1).filter(Boolean).join("\n") !== [
        "        uses: " + ACTIONS.upload,
        "        with:",
        "          name: release-evidence" + RUN_SUFFIX,
        "          path: ${{ runner.temp }}/release-evidence.json",
        "          if-no-files-found: error",
        "          overwrite: false",
      ].join("\n")) {
    errors.push("finalization must retain a separate release record for the verified files and exact attempts");
  }
  for (const snippet of [
    "BUNDLE: ${{ steps.provenance.outputs.bundle-path }}",
    "BUNDLE: ${{ steps.cyclone.outputs.bundle-path }}",
    'install -Dm 0644 -- "$BUNDLE" evidence/provenance.json',
    'install -Dm 0644 -- "$BUNDLE" evidence/cyclonedx.json',
    "name: attestation-evidence-${{ matrix.replica }}" + RUN_SUFFIX,
    "name: attestation-evidence-first-${{ github.run_id }}-${{ github.run_attempt }}\n          path: evidence/first",
    "name: attestation-evidence-second-${{ github.run_id }}-${{ github.run_attempt }}\n          path: evidence/second",
  ]) {
    if (occurrences(text, snippet) !== 1) {
      errors.push("release verification must bind each predicate to both named replica bundles");
      break;
    }
  }
  requireText(
    "needs: [preflight, screen, verify-attestations]",
    "candidate finalization must depend on successful attestation readback",
  );
  if (occurrences(text, "name: unsigned-release-${{ matrix.replica }}" + RUN_SUFFIX) !== 2) {
    errors.push("replica artifacts must have distinct run and attempt qualified names");
  }
  if (occurrences(text, `uses: ${ACTIONS.download}`) !== 8) {
    errors.push("release must perform exactly eight artifact downloads");
  }
  if (occurrences(text, "name: unsigned-release-first" + RUN_SUFFIX) !== 3) {
    errors.push("attestation readback and finalization must each download the first replica");
  }
  if (occurrences(text, "name: unsigned-release-second" + RUN_SUFFIX) !== 2) {
    errors.push("finalization must download the second replica exactly once");
  }
  for (const replica of ["first", "second"]) {
    if (occurrences(text, "name: unsigned-release-" + replica + RUN_SUFFIX + "\n          path: candidates/" + replica) !== 2) {
      errors.push(replica + " replica must download to an isolated directory");
    }
  }
  if (occurrences(text, "digest-mismatch: error") !== 8) {
    errors.push("every workflow artifact download must reject digest mismatch");
  }
  requireText("scripts/release/compare-release-candidates.mjs", "bytewise candidate comparison is missing");
  requireText("name: approved-unsigned-release" + RUN_SUFFIX, "approved unsigned candidate upload is missing");
  requireText("if-no-files-found: error", "workflow artifact uploads must fail when files are missing");
  return errors;
}

// Without this, deleting the entire browser job — or quietly dropping the
// reproducibility or audit step — leaves `npm run validate` green, so the
// checks a release is gated on could disappear without anything noticing.
export function validateCiWorkflow(text) {
  const errors = [];
  const effective = withoutInactiveComments(text);
  const requireText = (fragment, message) => {
    if (!effective.includes(fragment)) errors.push(message);
  };
  const upload = "      - name: Upload retained failure traces and screenshots\n" +
    "        if: ${{ !cancelled() }}\n        uses: " + ACTIONS.upload + "\n";
  if (!effective.includes(upload)) {
    errors.push("CI must retain failed first-attempt browser evidence even when a retry passes");
  }
  const previewComparison = "Compare WebKit camera previews weekly or on request";
  const comparisonStep = namedStep(effective, "browser", previewComparison);
  const comparisonHeader = "      - name: " + previewComparison + "\n" +
    "        if: ${{ github.job == 'browser' && (github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch' && inputs.camera_comparison)) }}\n";
  const compareCamera = (workers, output) =>
    `QRWARDEN_CAMERA_COMPARISON=${workers} npm run test:browser -- tests/browser/camera-comparison.stream.spec.ts ` +
    `--project=webkit --project=ios --workers=${workers} --repeat-each=100 --retries=0 --output=test-results/${output} || status=1`;
  if (!effective.split(/^jobs:/mu)[0].includes('  schedule:\n    - cron: "23 7 * * 3"\n  workflow_dispatch:') ||
      !comparisonStep.join("\n").startsWith(comparisonHeader) ||
      !executes(comparisonStep, "status=0", compareCamera(1, "comparison"), compareCamera(2, "comparison-parallel"),
        "test -s test-results/comparison/camera-preview.json || exit 1",
        "test -s test-results/comparison-parallel/camera-preview.json || exit 1", 'exit "$status"')) {
    errors.push("weekly and manual camera comparisons must retain 600 trials per worker configuration without retries");
  }
  // A skipped dependency can otherwise turn a required status into a
  // skipped (passing) check. Run the gate even when validation fails.
  const browserHeader = "  browser:\n    needs: [validate, shards]\n    if: ${{ always() }}\n";
  const prerequisiteHeader = "    steps: &browser-steps\n      - name: Require successful prerequisites\n" +
    "        if: ${{ always() }}\n";
  const guard = namedStep(effective, "browser", "Require successful prerequisites");
  if (!effective.includes(browserHeader) || !effective.includes(prerequisiteHeader) ||
      !guard.includes("          VALIDATION_RESULT: ${{ needs.validate.result }}") ||
      !executes(guard, 'test "$VALIDATION_RESULT" = success || exit 1', 'case "$GITHUB_JOB:$BROWSER_SHARD" in',
        'browser:4) test "$SHARDS_RESULT" = success ;;', "shards:[123]) ;;", "*) exit 1 ;;", "esac")) {
    errors.push("the required browser job must fail if validation or any shard did not pass");
  }
  const settings = "    env:\n      HOME: /root\n      PLAYWRIGHT_BROWSERS_PATH: /ms-playwright\n" +
    '      PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1"\n';
  const parallel = "  shards:\n    name: browser-part-${{ matrix.shard }}\n    needs: validate\n" +
    "    runs-on: ubuntu-24.04\n    timeout-minutes: 30\n    strategy:\n      fail-fast: false\n" +
    "      matrix:\n        shard: [1, 2, 3]\n    container: *playwright\n" + settings +
    "      BROWSER_SHARD: ${{ matrix.shard }}\n    steps: *browser-steps";
  const lines = effective.split("\n");
  const index = lines.indexOf("  shards:");
  if (index < 0 || index !== lines.lastIndexOf("  shards:") ||
      indentedBlock(lines, index, 2).join("\n").trimEnd() !== parallel ||
      !effective.includes(`    container: &playwright\n      image: ${PLAYWRIGHT_IMAGE}\n`) ||
      !effective.includes(settings + '      BROWSER_SHARD: "4"\n' +
        "      SHARDS_RESULT: ${{ needs.shards.result }}\n" + prerequisiteHeader)) {
    errors.push("all four browser shards must share the same pinned runtime and steps");
  }
  requireText("name: playwright-evidence-${{ env.BROWSER_SHARD }}" + RUN_SUFFIX + "\n          path: test-results/",
    "retain separate browser evidence per shard, run and attempt");
  if (CONDITION.test(effective.replace(upload, "").replace(comparisonHeader, "")
    .replace(browserHeader, "").replace(prerequisiteHeader, ""))) {
    errors.push("CI gates must run unconditionally");
  }
  if (ALLOW_FAILURE.test(namedStep(effective, "validate", "Audit the shipped dependency tree").join("\n"))) {
    errors.push("the shipped-tree advisory gate must not be marked continue-on-error");
  }
  if (ALLOW_FAILURE.test(effective)) {
    errors.push("CI gates must not be marked continue-on-error");
  }
  requireText("permissions:\n  contents: read", "CI must run with read-only repository permissions");
  const revision = "QRWARDEN_COMMIT: ${{ github.sha }}";
  if (!effective.split(/^jobs:/mu)[0].includes("env:\n  " + revision) ||
      occurrences(effective, "QRWARDEN_COMMIT:") !== 1) {
    errors.push("all CI jobs must build the workflow revision");
  }
  for (const [job, step, command, message] of [
    ["validate", "Audit the shipped dependency tree", "npm audit --omit=dev --audit-level=high",
      "CI must fail on known high-severity advisories in the shipped dependency tree"],
    ["validate", "Audit the build and test dependency tree", "npm audit --audit-level=high",
      "CI must audit the build and test toolchain"],
    ["validate", "Validate source and unit/integration contracts", "npm run validate",
      "CI must run the source and unit contract suite"],
    ["validate", "Build and verify the closed production artifact", "npm run build",
      "CI must build the closed production artifact"],
    ["validate", "Verify local byte reproducibility", "npm run verify:reproducible",
      "CI must verify local byte reproducibility"],
    ["browser", "Validate the pinned Playwright browser runtime",
      'npm run validate:playwright-runtime -- --installed-root "$PLAYWRIGHT_BROWSERS_PATH"',
      "CI must validate the installed Playwright runtime before the browser suite"],
    ["browser", "Run production-serving browser checks", 'npm run test:browser -- --shard="$BROWSER_SHARD/4"',
      "CI must run the production-serving browser suite"],
  ]) {
    if (!executes(namedStep(effective, job, step), command)) errors.push(message);
  }
  const manifest = "node scripts/release/generate-dist-files-manifest.mjs --output dist.sha256";
  const record = namedStep(effective, "validate", "Record the verified distribution");
  const comparison = namedStep(effective, "browser", "Verify Pages manifest ${{ needs.validate.outputs.dist_sha256 }}");
  if (!executes(record, manifest, "sha256sum dist.sha256",
        `echo "digest=$(sha256sum dist.sha256 | cut -d ' ' -f 1)" >> "$GITHUB_OUTPUT"`) ||
      !comparison.includes("          EXPECTED_DIGEST: ${{ needs.validate.outputs.dist_sha256 }}") ||
      !executes(comparison, manifest, 'echo "$EXPECTED_DIGEST  dist.sha256" | sha256sum --check -')) {
    errors.push("the browser job must compare and expose the validated Pages manifest digest");
  }
  if (occurrences(effective, `image: ${PLAYWRIGHT_IMAGE}`) !== 1) {
    errors.push("the browser job must use the reviewed digest-pinned Playwright image exactly once");
  }
  requireText(
    "options: --platform linux/amd64 --ipc=host",
    "the Playwright container must force linux/amd64 and Chromium host IPC",
  );
  for (const [setting, error] of [
    ["PLAYWRIGHT_BROWSERS_PATH: /ms-playwright", "the browser job must use the image's pinned browser path"],
    ["HOME: /root", "the root-run Playwright container must use its root-owned home directory"],
    ['PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1"', "the browser job must forbid dependency installation from downloading browsers"],
  ]) {
    if (occurrences(effective, setting) !== 2) errors.push(error);
  }
  if (/\bplaywright\s+install(?:-deps)?\b/u.test(effective)) {
    errors.push("CI must not download Playwright browsers or OS dependencies at runtime");
  }
  if (/PLAYWRIGHT_(?:DOWNLOAD|CHROMIUM_DOWNLOAD|FIREFOX_DOWNLOAD|WEBKIT_DOWNLOAD)_HOST/u.test(effective)) {
    errors.push("CI must not override Playwright browser download hosts");
  }
  for (const job of ["validate", "browser"]) {
    if (!executes(namedStep(effective, job, "Assert the pinned npm runtime"), "test \"$(npm --version)\" = '11.16.0'") ||
        !executes(namedStep(effective, job, "Prove the native install-script policy fails closed"), INSTALL_PROOF) ||
        !executes(namedStep(effective, job, "Install from the lockfile"), LOCKED_INSTALL)) {
      errors.push(`${job} must verify the pinned npm runtime and install policy and install from the lockfile`);
    }
  }
  requireText(
    "group: ci-${{ github.workflow }}-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}",
    "each main push needs an independent concurrency group",
  );
  requireText(
    "cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
    "CI must not cancel in-progress runs for pushes to main",
  );
  return errors;
}

export function validatePagesWorkflow(text) {
  const effective = withoutInactiveComments(text);
  const errors = [];
  const triggers = `on:
  workflow_run:
    workflows: [CI]
    types: [completed]
    branches: [main]
  schedule:
    - cron: '17 */6 * * *'

permissions:
  contents: read

jobs:`;
  if (!effective.includes(triggers) ||
      /^  (?:push|pull_request|pull_request_target|workflow_dispatch):/mu.test(effective)) {
    errors.push("Pages readback must follow CI and repeat every six hours without blocking publication");
  }
  const condition = `  readback:
    if: >-
      github.repository_id == '1302208593' &&
      github.ref == 'refs/heads/main' &&
      (github.event_name == 'schedule' ||
       (github.event_name == 'workflow_run' &&
        github.event.workflow_run.event == 'push' &&
        github.event.workflow_run.conclusion == 'success' &&
        github.event.workflow_run.workflow_id == 314134110 &&
        github.event.workflow_run.head_repository.id == 1302208593 &&
        github.event.workflow_run.head_sha == github.sha))
    concurrency:
      group: pages-readback-\${{ github.sha }}
      cancel-in-progress: false
    runs-on: ubuntu-24.04
    timeout-minutes: 35`;
  const rest = effective.replace(condition, "");
  if (!effective.includes(condition) || CONDITION.test(rest)) {
    errors.push("Pages readback must serialize checks of the exact trusted main revision with no conditional steps");
  }
  for (const guard of [
    "permissions:",
    `uses: ${ACTIONS.checkout}`,
    `uses: ${ACTIONS.setupNode}`,
    "ref: ${{ github.sha }}",
    "persist-credentials: false",
    "QRWARDEN_COMMIT: ${{ github.sha }}",
    "node-version-file: .nvmrc",
    "package-manager-cache: false",
    "id: tested",
    "QRWARDEN_PAGES_ATTEMPT: ${{ steps.tested.outputs.attempt }}",
    "QRWARDEN_PAGES_DIGEST: ${{ steps.tested.outputs.digest }}",
  ]) {
    if (occurrences(effective, guard) !== 1) errors.push(`missing Pages readback guard: ${guard}`);
  }
  const preflight = "Require the browser-tested main revision before install";
  const rebuild = "Rebuild with the Pages install policy";
  const verify = "Verify the live distribution and missing paths";
  const order = ["Check out the trusted main revision", "Install the locked Node runtime", preflight, rebuild, verify];
  if (effective.match(/^      - .+$/gmu)?.join("\n") !== order.map((name) => "      - name: " + name).join("\n") ||
      !executes(namedStep(effective, "readback", preflight),
        'node scripts/release/verify-pages.mjs --preflight >> "$GITHUB_OUTPUT"') ||
      !executes(namedStep(effective, "readback", rebuild),
        "npm install --global --ignore-scripts npm@11.16.0", "test \"$(npm --version)\" = '11.16.0'",
        "npm ci --ignore-scripts --no-audit --no-fund", "npm run build") ||
      !executes(namedStep(effective, "readback", verify), "npm run verify:pages")) {
    errors.push("Pages readback must check push CI before rebuilding and verifying the live deployment");
  }
  if (ALLOW_FAILURE.test(rest) || /(?:: write\b|secrets\.|download-artifact@|\|\|)/u.test(rest)) {
    errors.push("Pages readback must be read-only and fail closed on untrusted inputs");
  }
  return errors;
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const workflowDirectory = path.join(root, ".github/workflows");
  const names = (await readdir(workflowDirectory)).filter((name) => /\.ya?ml$/u.test(name)).sort();
  const errors = [];
  for (const name of names) {
    const text = await readFile(path.join(workflowDirectory, name), "utf8");
    errors.push(...validateActionPins(text, name));
    errors.push(...validateInstallScriptPolicy(text, name));
    if (name === "release.yml") errors.push(...validateReleaseWorkflow(text).filter((error) => !errors.includes(error)));
    if (name === "ci.yml") errors.push(...validateCiWorkflow(text).filter((error) => !errors.includes(error)));
    if (name === "pages-readback.yml") errors.push(...validatePagesWorkflow(text));
  }
  if (!names.includes("release.yml")) errors.push("release.yml is missing");
  if (!names.includes("ci.yml")) errors.push("ci.yml is missing");
  if (!names.includes("pages-readback.yml")) errors.push("pages-readback.yml is missing");
  if (errors.length > 0) {
    errors.forEach((error) => process.stderr.write(`workflow validation: ${error}\n`));
    process.exitCode = 1;
  } else {
    process.stdout.write(`validated ${names.length} SHA-pinned workflows and the release invariants\n`);
  }
}

if (isReleaseCommand(import.meta)) await main();
