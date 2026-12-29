import { assertCommit } from "./release-contract.mjs";

// Keep these identities in sync with the independently pinned Pages gate.
// A dispatch, PR head, fork or similarly named workflow is not push evidence.
export const REPOSITORY = "iAnonymous3000/qrwarden";
const REPOSITORY_ID = 1302208593;
const WORKFLOW_ID = 314134110;
const ACTIONS_APP = 15368;

function exactlyOne(rows, label) {
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error(`expected exactly one ${label}`);
  return rows[0];
}

function completeList(response, key) {
  const rows = response?.[key];
  if (!Array.isArray(rows) || response.total_count !== rows.length) {
    throw new Error(`incomplete GitHub ${key}`);
  }
  return rows;
}

function successful(item) {
  return item?.status === "completed" && item.conclusion === "success";
}

function successfulStep(job, name) {
  const step = exactlyOne(job.steps.filter((row) => row.name === name), name);
  if (!successful(step)) throw new Error(`missing successful ${name}`);
}

export async function requireMainHead(commit, read) {
  assertCommit(commit);
  const ref = await read("/git/ref/heads/main");
  if (ref?.ref !== "refs/heads/main" || ref.object?.type !== "commit" || ref.object.sha !== commit) {
    throw new Error("main no longer points to the requested commit");
  }
}

// Only a scheduled Pages preflight waits for a pending push. All callers
// still need the full successful run, jobs, manifest and current branch.
export class MainPushInProgress extends Error {}

export async function readTestedDistribution(commit, read) {
  assertCommit(commit);
  const response = await read(
    `/actions/workflows/${WORKFLOW_ID}/runs?event=push&branch=main&head_sha=${commit}&per_page=100`,
  );
  const run = exactlyOne(completeList(response, "workflow_runs"), "main push CI run");
  if (run?.event !== "push" || run.head_branch !== "main" ||
      run.head_sha !== commit || run.repository?.id !== REPOSITORY_ID ||
      run.head_repository?.id !== REPOSITORY_ID || run.workflow_id !== WORKFLOW_ID ||
      run.path !== ".github/workflows/ci.yml" || !Number.isSafeInteger(run.id) || run.id <= 0 ||
      !Number.isSafeInteger(run.run_attempt) || run.run_attempt <= 0) {
    throw new Error("expected the main push CI run for this exact repository and commit");
  }
  if (run.conclusion === null && ["queued", "in_progress", "waiting", "requested", "pending"].includes(run.status)) {
    throw new MainPushInProgress("main push CI run has not finished");
  }
  if (!successful(run)) throw new Error("expected a successful main push CI run");
  const jobs = completeList(await read(
    `/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`,
  ), "jobs");
  if (!jobs.every((job) => successful(job) && job.run_id === run.id &&
      job.run_attempt === run.run_attempt && job.head_sha === commit && job.head_branch === "main" &&
      Array.isArray(job.steps))) {
    throw new Error("unexpected, skipped or unsuccessful CI job");
  }
  const validate = exactlyOne(jobs.filter((job) => job.name === "validate"), "validate job");
  for (const name of [
    "Audit the shipped dependency tree",
    "Audit the build and test dependency tree",
    "Validate source and unit/integration contracts",
    "Build and verify the closed production artifact",
    "Verify local byte reproducibility",
    "Check the locked license inventory and CycloneDX JSON",
    "Record the verified distribution",
  ]) successfulStep(validate, name);
  // Each job builds and tests its own copy. Bind all four to the same
  // digest, including the three parallel jobs behind the required status.
  let digest;
  for (const name of ["browser", "browser-part-1", "browser-part-2", "browser-part-3"]) {
    const browser = exactlyOne(jobs.filter((job) => job.name === name), name + " job");
    successfulStep(browser, "Require successful prerequisites");
    successfulStep(browser, "Validate the pinned Playwright browser runtime");
    successfulStep(browser, "Run production-serving browser checks");
    const proof = exactlyOne(
      browser.steps.filter((step) => step.name.startsWith("Verify Pages manifest ")),
      name + " manifest comparison",
    );
    const actual = /^Verify Pages manifest ([a-f0-9]{64})$/u.exec(proof.name)?.[1];
    if (!actual || !successful(proof)) throw new Error("invalid browser-tested distribution digest");
    if (digest && actual !== digest) throw new Error("browser shards tested different distributions");
    digest = actual;
  }
  await requireMainHead(commit, read);
  return { attempt: `${run.id}/${run.run_attempt}`, digest };
}

export function requireSameEvidence(evidence, { attempt, digest }) {
  if (evidence.attempt !== attempt || evidence.digest !== digest) {
    throw new Error("CI run, attempt or browser-tested distribution changed during the build");
  }
}

// github.ref_protected can be true for unrelated rules. Check the effective
// main rules and the environment separately, including the allowed ref type.
export async function requireReleaseControls(read) {
  requireMainControls(await read("/rules/branches/main"));
  return requireReleaseEnvironment(read);
}

export function requireMainControls(rules) {
  if (!Array.isArray(rules) || rules.some((rule) => typeof rule?.type !== "string") ||
      !["deletion", "non_fast_forward"].every((type) =>
    rules.some((rule) => rule.type === type))) {
    throw new Error("main must be protected against deletion and force pushes");
  }
  const checks = rules.filter((rule) => rule.type === "required_status_checks" &&
    rule.parameters?.strict_required_status_checks_policy === true &&
    Array.isArray(rule.parameters.required_status_checks))
    .flatMap((rule) => rule.parameters.required_status_checks);
  if (!["validate", "browser"].every((name) =>
    checks.some((check) => check?.context === name && check.integration_id === ACTIONS_APP))) {
    throw new Error("main must require validate and browser from GitHub Actions");
  }
  if (!rules.some(({ type, parameters }) => type === "pull_request" &&
      Number.isSafeInteger(parameters?.required_approving_review_count) &&
      parameters.required_approving_review_count > 0 &&
      parameters.require_code_owner_review === true && parameters.dismiss_stale_reviews_on_push === true)) {
    throw new Error("main must require pull requests with at least one approval, code owner review and stale review dismissal.");
  }
}

export async function requireReleaseEnvironment(read) {
  const endpoint = "/environments/production-release";
  const env = await read(endpoint);
  if (env?.name !== "production-release" || !Number.isSafeInteger(env.id) || env.id <= 0 ||
      env.can_admins_bypass !== false ||
      env.deployment_branch_policy?.custom_branch_policies !== true ||
      !env.protection_rules?.some((rule) => rule.type === "required_reviewers" &&
        rule.prevent_self_review === true && rule.reviewers?.some((row) =>
          ["User", "Team"].includes(row.type) && Number.isSafeInteger(row.reviewer?.id) &&
          row.reviewer.id > 0))) {
    throw new Error("production-release must require independent review without administrator bypass");
  }
  const policies = await read(`${endpoint}/deployment-branch-policies?per_page=100`);
  const policy = exactlyOne(completeList(policies, "branch_policies"), "deployment branch policy");
  if (policy.name !== "main" || policy.type !== "branch") {
    throw new Error("production-release must be restricted to the main branch");
  }
  return env;
}

export async function requireReleaseApproval({ runId, actorId, environment, read }) {
  if (![runId, actorId].every((value) => typeof value === "string" && /^[1-9]\d*$/u.test(value))) {
    throw new Error("expected a release run ID and dispatching actor ID");
  }
  const approval = exactlyOne(await read(`/actions/runs/${runId}/approvals`), "release approval");
  const target = exactlyOne(approval?.environments, "reviewed release environment");
  const approver = approval?.user;
  if (approval.state !== "approved" || target?.name !== "production-release" || target.id !== environment.id ||
      approver?.type !== "User" || !Number.isSafeInteger(approver.id) || approver.id <= 0 ||
      String(approver.id) === actorId) {
    throw new Error("release run lacks independent production-release approval");
  }
  return String(approver.id);
}
