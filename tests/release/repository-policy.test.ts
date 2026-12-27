import { describe, expect, it, vi } from "vitest";

import { verifyRepositoryPolicy } from "../../scripts/release/verify-repository-policy.mjs";

const gh = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFileSync: gh }));

const repository = "iAnonymous3000/qrwarden";
const base = "/repos/" + repository;
const environmentPath = base + "/environments/production-release";

function fixture() {
  const source = { ruleset_id: 31, ruleset_source_type: "Repository", ruleset_source: repository };
  const checks = ["validate", "browser"].map((context) => ({ context, integration_id: 15368 }));
  const status = { required_status_checks: checks, strict_required_status_checks_policy: true };
  const review = {
    required_approving_review_count: 1, require_code_owner_review: true, dismiss_stale_reviews_on_push: true,
  };
  const rules = [
    { ...source, type: "deletion" }, { ...source, type: "non_fast_forward" },
    { ...source, type: "required_status_checks", parameters: status },
    { ...source, ruleset_id: 32, type: "pull_request", parameters: review },
  ];
  const set = {
    id: 31, source: repository, source_type: "Repository", target: "branch", enforcement: "active", bypass_actors: [],
  };
  const reviewer = { type: "User", reviewer: { id: 12, type: "User" } };
  const required = { type: "required_reviewers", prevent_self_review: true, reviewers: [reviewer] };
  const environment = {
    id: 123, name: "production-release", can_admins_bypass: false, protection_rules: [required],
    deployment_branch_policy: { custom_branch_policies: true },
  };
  const policy = { name: "main", type: "branch" };
  const replies = new Map<string, unknown>([
    ["/user", { id: 7, type: "User" }],
    [base + "/immutable-releases", { enabled: true, enforced_by_owner: false }],
    [base + "/rules/branches/main", rules],
    [base + "/rulesets/31", set], [base + "/rulesets/32", { ...set, id: 32 }],
    [environmentPath, environment],
    [environmentPath + "/deployment-branch-policies?per_page=100", { total_count: 1, branch_policies: [policy] }],
  ]);
  const requests: string[][] = [];
  gh.mockImplementation((file: string, args: string[]) => {
    requests.push([file, ...args]);
    const path = args.at(-1)!;
    if (!replies.has(path)) throw new Error("unexpected endpoint");
    return JSON.stringify(replies.get(path));
  });
  return { requests, replies, set, rules, review, status, checks, reviewer, required, environment, policy };
}

describe("operator release checklist", () => {
  it("uses only github.com GETs and reads each effective repository ruleset once", async () => {
    const { replies, requests } = fixture();
    await expect(verifyRepositoryPolicy()).resolves.toBeUndefined();
    expect(requests).toEqual([...replies.keys()].map((endpoint) => [
      "gh", "api", "--hostname", "github.com", "--method", "GET",
      "-H", "Accept: application/vnd.github+json", "-H", "X-GitHub-Api-Version: 2026-03-10",
      "-H", "Cache-Control: no-cache", endpoint,
    ]));
  });

  it("reports disabled immutability, missing pull request review and a sole self-reviewer together", async () => {
    const { replies, rules, reviewer } = fixture();
    replies.set(base + "/immutable-releases", { enabled: false, enforced_by_owner: true });
    rules.pop();
    reviewer.reviewer.id = 7;
    await expect(verifyRepositoryPolicy()).rejects.toThrow(/immutable releases.*pull requests.*different from/su);
  });

  it.each([
    { required_approving_review_count: 0 }, { required_approving_review_count: "1" },
    { require_code_owner_review: false }, { dismiss_stale_reviews_on_push: false },
  ])("requires all review conditions on an effective main rule (%j)", async (change) => {
    Object.assign(fixture().review, change);
    await expect(verifyRepositoryPolicy()).rejects.toThrow("pull requests");
  });

  it.each([
    { id: 31 }, { source_type: "Organization" }, { source: "other/project" }, { enforcement: "evaluate" },
    { target: "tag" }, { bypass_actors: undefined }, { bypass_actors: [{ actor_type: "RepositoryRole" }] },
  ])("rejects a mismatched, inactive or bypassable review ruleset (%j)", async (change) => {
    const { set, replies } = fixture();
    replies.set(base + "/rulesets/32", { ...set, id: 32, ...change });
    await expect(verifyRepositoryPolicy()).rejects.toThrow("Ruleset 32");
  });

  it.each([
    { ruleset_id: undefined }, { ruleset_id: "41/extra" }, { ruleset_id: -1 },
    { ruleset_source_type: "Organization" }, { ruleset_source: "other/project" },
  ])("does not trust a mismatched or unusable effective rule source (%j)", async (change) => {
    const { rules, requests, replies } = fixture();
    Object.assign(rules[2]!, change);
    await expect(verifyRepositoryPolicy()).rejects.toThrow("repository ruleset");
    expect(requests.every((request) => replies.has(request.at(-1)!))).toBe(true);
  });

  it.each(["history", "app", "strict", "admin", "prevent", "tag", "branch"])("shares the hosted %s check", async (kind) => {
    const { rules, status, checks, required, environment, policy } = fixture();
    if (kind === "history") rules.shift();
    if (kind === "app") checks[0]!.integration_id = 1;
    if (kind === "strict") status.strict_required_status_checks_policy = false;
    if (kind === "admin") environment.can_admins_bypass = true;
    if (kind === "prevent") required.prevent_self_review = false;
    if (kind === "tag") policy.type = "tag";
    if (kind === "branch") policy.name = "*";
    await expect(verifyRepositoryPolicy()).rejects.toThrow(/main must|independent review|main branch/u);
  });

  it.each([{ type: "Team" }, { reviewer: { id: 12, type: "Bot" } }])(
    "needs an identifiable separate user reviewer (%j)", async (change) => {
      Object.assign(fixture().reviewer, change);
      await expect(verifyRepositoryPolicy()).rejects.toThrow("different from");
    },
  );

  it("does not infer independence from missing operator details", async () => {
    fixture().replies.set("/user", { type: "User" });
    await expect(verifyRepositoryPolicy()).rejects.toThrow("GitHub operator");
  });

  it.each(["unreadable", "malformed"])("keeps %s CLI output out of the report", async (kind) => {
    gh.mockImplementation(() => {
      if (kind === "unreadable") throw new Error("untrusted diagnostic");
      return "untrusted body";
    });
    await expect(verifyRepositoryPolicy()).rejects.toThrow(/^Cannot read \/user\. Check GitHub CLI authentication and repository access\.$/u);
  });
});
