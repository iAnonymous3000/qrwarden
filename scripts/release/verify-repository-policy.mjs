import { execFileSync } from "node:child_process";
import process from "node:process";

import { REPOSITORY, requireReleaseControls } from "./ci-evidence.mjs";
import { isReleaseCommand } from "./release-contract.mjs";

const MAIN = "/rules/branches/main";
const REQUIRED_RULES = new Set(["deletion", "non_fast_forward", "required_status_checks", "pull_request"]);

// Operator-only readback. Let gh use its configured account. Neither its
// diagnostics nor an unexpected response body belong in a release record.
function get(endpoint) {
  try {
    return JSON.parse(execFileSync("gh", [
      "api", "--hostname", "github.com", "--method", "GET",
      "-H", "Accept: application/vnd.github+json", "-H", "X-GitHub-Api-Version: 2026-03-10",
      "-H", "Cache-Control: no-cache", endpoint,
    ], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000,
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
    }));
  } catch {
    throw new Error(`Cannot read ${endpoint}. Check GitHub CLI authentication and repository access.`);
  }
}

const repository = (path) => get(`/repos/${REPOSITORY}${path}`);
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;

function checkRulesets(rules, failures) {
  const ids = new Set();
  for (const rule of rules) {
    if (!REQUIRED_RULES.has(rule?.type)) continue;
    if (!positiveInteger(rule.ruleset_id) || rule.ruleset_source_type !== "Repository" ||
        rule.ruleset_source !== REPOSITORY) {
      failures.push(`Cannot identify the repository ruleset for main's ${rule.type} rule.`);
      continue;
    }
    ids.add(rule.ruleset_id);
  }
  for (const id of ids) {
    const set = repository(`/rulesets/${id}`);
    if (set?.id !== id || set.source_type !== "Repository" || set.source !== REPOSITORY ||
        set.target !== "branch" || set.enforcement !== "active" ||
        !Array.isArray(set.bypass_actors) || set.bypass_actors.length !== 0) {
      failures.push(`Ruleset ${id} must be active for this repository's branches and show an empty bypass list.`);
    }
  }
}

export async function verifyRepositoryPolicy() {
  const operator = get("/user");
  if (operator?.type !== "User" || !positiveInteger(operator.id)) throw new Error("Cannot identify the GitHub operator.");
  const failures = [];
  if (repository("/immutable-releases")?.enabled !== true) {
    failures.push("Enable immutable releases.");
  }
  const rules = repository(MAIN);
  if (!Array.isArray(rules) || rules.some((rule) => typeof rule?.type !== "string")) {
    throw new Error("Cannot read effective main rules.");
  }
  checkRulesets(rules, failures);
  if (!rules.some(({ type, parameters }) => type === "pull_request" &&
      positiveInteger(parameters?.required_approving_review_count) &&
      parameters.require_code_owner_review === true && parameters.dismiss_stale_reviews_on_push === true)) {
    failures.push("Require pull requests on main with at least one approval, code owner review and stale review dismissal.");
  }
  try {
    const environment = await requireReleaseControls((path) => path === MAIN ? rules : repository(path));
    if (!environment.protection_rules.some((rule) => rule.type === "required_reviewers" &&
        rule.prevent_self_review === true && rule.reviewers.some(({ type, reviewer }) =>
          type === "User" && reviewer?.type === "User" && positiveInteger(reviewer.id) && reviewer.id !== operator.id))) {
      failures.push("Name a production-release user reviewer different from the current GitHub operator.");
    }
  } catch (error) {
    failures.push(error.message);
  }
  if (failures.length) throw new Error(failures.join("\n"));
}

if (isReleaseCommand(import.meta)) {
  try {
    if (process.argv.length !== 2) throw new Error("The repository policy check takes no arguments.");
    await verifyRepositoryPolicy();
    process.stdout.write(`Release settings verified for ${REPOSITORY}. Confirm reviewer independence and consent separately.\n`);
  } catch (error) {
    process.stderr.write(`Release policy check failed.\n${error.message}\n`);
    process.exitCode = 1;
  }
}
