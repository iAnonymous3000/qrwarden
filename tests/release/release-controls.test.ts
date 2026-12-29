import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requireReleaseControls } from "../../scripts/release/ci-evidence.mjs";
import { verifyMaintainerSignature } from "../../scripts/release/commit-signers.mjs";
import { readReleaseEvidence, verifyReleaseContext } from "../../scripts/release/verify-release-context.mjs";
import { validateReleaseWorkflow } from "../../scripts/release/validate-workflows.mjs";
import { digest, jobPath, jobs, ref, refPath, runPath, runs, sha } from "./ci-fixture";

vi.mock("../../scripts/release/commit-signers.mjs", () => ({
  verifyMaintainerSignature: vi.fn(() => "SHA256:fixture"),
}));

vi.mock("node:child_process", () => ({
  execFileSync: (executable: string, args: string[]) => {
    if (executable === "git" && args.join(" ") === "rev-parse HEAD") return sha + "\n";
    if (executable === "git" && args.join(" ") === "status --porcelain=v1 --untracked-files=all") return "";
    throw new Error("unexpected release command");
  },
}));

function fixture() {
  const checks = ["validate", "browser"].map((context) => ({ context, integration_id: 15368 }));
  const status = { required_status_checks: checks, strict_required_status_checks_policy: true };
  const review = {
    required_approving_review_count: 1, require_code_owner_review: true, dismiss_stale_reviews_on_push: true,
  };
  const rules = [
    { type: "deletion" },
    { type: "non_fast_forward" },
    { type: "required_status_checks", parameters: status },
    { type: "pull_request", parameters: review },
  ];
  const reviewer = {
    type: "required_reviewers",
    prevent_self_review: true,
    reviewers: [{ type: "User", reviewer: { id: 12 } }],
  };
  const environment = {
    id: 1234,
    name: "production-release",
    can_admins_bypass: false,
    protection_rules: [reviewer],
    deployment_branch_policy: { custom_branch_policies: true },
  };
  const branch = { name: "main", type: "branch" };
  const policies = { total_count: 1, branch_policies: [branch] };
  const data = new Map<string, unknown>([
    ["/rules/branches/main", rules],
    ["/environments/production-release", environment],
    ["/environments/production-release/deployment-branch-policies?per_page=100", policies],
  ]);
  return {
    rules, status, review, checks, environment, reviewer, policies, branch, data,
    check: () => requireReleaseControls(async (endpoint: string) => data.get(endpoint)),
  };
}

describe("candidate preflight and final approval", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  async function dispatch() {
    const root = new URL("../../", import.meta.url);
    const { version } = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
    const repository = "iAnonymous3000/qrwarden";
    const base = "https://api.github.com/repos/" + repository;
    const token = "workflow-fixture";
    const env = {
      QRWARDEN_RELEASE_COMMIT: sha, QRWARDEN_RELEASE_VERSION: version,
      GITHUB_REF: "refs/heads/main", GITHUB_REF_PROTECTED: "true",
      GITHUB_RUN_ID: "31", GITHUB_RUN_ATTEMPT: "1", GITHUB_ACTOR_ID: "7",
      GITHUB_SHA: sha, GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REPOSITORY: repository,
      GITHUB_API_URL: "https://api.github.com", GITHUB_TOKEN: token, GITHUB_JOB: "preflight",
    };
    const { data, reviewer } = fixture();
    const verification = { verified: true, signature: "signature", payload: "commit" };
    const approval = {
      state: "approved", environments: [{ name: "production-release", id: 1234 }], user: { type: "User", id: 12 },
    };
    const existing = new Map<string, unknown>([
      ["/actions/runs/31/approvals", [approval]],
      ["/commits/" + sha, { sha, commit: { verification } }],
      [runPath.replace("/actions/runs", "/actions/workflows/314134110/runs"), runs],
      [jobPath, jobs], [refPath, ref],
    ]);
    const absent = new Set(["/git/ref/tags/v" + version, "/releases/tags/v" + version]);
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      expect(url.startsWith(base + "/")).toBe(true);
      expect(init.redirect).toBe("error");
      const route = url.slice(base.length);
      const auth = new Headers(init.headers).get("authorization");
      if (data.has(route)) {
        expect(auth).toBeNull();
        return Response.json(data.get(route));
      }
      expect(auth).toBe("Bearer " + token);
      if (existing.has(route)) return Response.json(existing.get(route));
      if (absent.has(route)) return new Response(null, { status: 404 });
      throw new Error("unexpected GitHub request");
    });
    const check = (overrides = {}) => verifyReleaseContext({
      root: fileURLToPath(root), environment: { ...env, ...overrides },
    });
    return { check, verification, existing, absent, reviewer, version, approval };
  }

  it("rechecks the same CI attempt, digest and reviewer policy without privileged policy reads", async () => {
    const { check, reviewer } = await dispatch();
    const preflight = await check();
    expect(preflight.evidence).toEqual({ attempt: "11/2", digest });
    expect(preflight.signer).toBe("SHA256:fixture");
    const approval = {
      GITHUB_JOB: "finalize", EXPECTED_CI_ATTEMPT: "11/2", EXPECTED_CI_DIGEST: digest, EXPECTED_APPROVER: "12",
    };
    expect(preflight.approver).toBe("12");
    await expect(check({ ...approval, EXPECTED_APPROVER: "15" })).rejects.toThrow("approver changed");
    await expect(check(approval)).resolves.toEqual(preflight);
    await expect(check({ ...approval, EXPECTED_CI_ATTEMPT: "11/1" })).rejects.toThrow("changed");
    await expect(check({ ...approval, EXPECTED_CI_DIGEST: "c".repeat(64) })).rejects.toThrow("changed");
    reviewer.prevent_self_review = false;
    await expect(check(approval)).rejects.toThrow("independent review");
  });

  it.each(["preflight", "finalize"])("rejects a verified but unauthorized signer at %s", async (job) => {
    const { check } = await dispatch();
    vi.mocked(verifyMaintainerSignature).mockImplementationOnce(() => { throw new Error("unapproved key"); });
    await expect(check({ GITHUB_JOB: job })).rejects.toThrow("unapproved key");
    expect(verifyMaintainerSignature).toHaveBeenCalledWith(expect.any(String), sha);
  });

  it.each(["0", "01", "2", "100"])("requires a fresh dispatch, refusing attempt %s", async (attempt) => {
    const { check } = await dispatch();
    for (const job of ["preflight", "finalize"]) {
      await expect(check({ GITHUB_RUN_ATTEMPT: attempt, GITHUB_JOB: job })).rejects.toThrow("fresh dispatch");
    }
  });

  it("requires an unambiguous independent human decision on this exact run and environment", async () => {
    const { check, existing, approval } = await dispatch();
    for (const value of [[], [approval, approval], [{ ...approval, state: "rejected" }],
      [{ ...approval, environments: [] }], [{ ...approval, environments: [{ name: "production-release", id: 9 }] }],
      [{ ...approval, environments: [{ name: "another", id: 1234 }] }],
      ...[0, 7, "12", null].map((id) => [{ ...approval, user: { id, type: "User" } }]),
      [{ ...approval, user: { id: 12, type: "Bot" } }]]) {
      existing.set("/actions/runs/31/approvals", value);
      await expect(check()).rejects.toThrow(/approval|reviewed release environment/u);
    }
    await expect(check({ GITHUB_RUN_ID: "12/3" })).rejects.toThrow("run ID");
    await expect(check({ GITHUB_ACTOR_ID: "0" })).rejects.toThrow("actor ID");
  });

  it("refuses an unsigned commit, an existing identity or a moved tip", async () => {
    const { check, verification, existing, absent } = await dispatch();
    verification.verified = false;
    await expect(check()).rejects.toThrow("signature");
    verification.verified = true;
    for (const route of absent) {
      existing.set(route, {});
      await expect(check()).rejects.toThrow("expected 404");
      existing.delete(route);
    }
    existing.set(refPath, { ...ref, object: { type: "commit", sha: "c".repeat(40) } });
    await expect(check()).rejects.toThrow("main no longer points");
  });
});

describe("read-only release evidence requests", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("permits two bounded retries for timed out requests and upstream gateway errors", async () => {
    const pause = vi.fn();
    const fetch = vi.fn().mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"))
      .mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetch);
    expect(await readReleaseEvidence("/commits/main", { pause })).toEqual({ ok: true });
    expect(pause.mock.calls).toEqual([[500], [1000]]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([502, 503, 504])("stops after three HTTP %s responses", async (status) => {
    const fetch = vi.fn(async () => new Response(null, { status }));
    vi.stubGlobal("fetch", fetch);
    await expect(readReleaseEvidence("/commits/main", { pause: vi.fn() })).rejects.toThrow("expected 200");
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([200, 301, 401, 403, 404, 429, 500])("does not retry invalid JSON or HTTP %s", async (status) => {
    const fetch = vi.fn(async () => new Response("invalid evidence", { status }));
    vi.stubGlobal("fetch", fetch);
    await expect(readReleaseEvidence("/commits/main", { pause: vi.fn() })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("effective GitHub release controls", () => {
  it("requires the signature tool even in the dependency-free jobs", async () => {
    const content = await readFile(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8");
    expect(validateReleaseWorkflow(content.replace(" openssh-client=1:9.2p1-2+deb12u10", "")))
      .toContainEqual(expect.stringContaining("pinned SSH signature verifier"));
  });
  it.each([
    'echo "$QRWARDEN_GH_SHA256  $archive" | sha256sum --check --strict',
    'echo "$bin" >> "$GITHUB_PATH"',
  ])("requires the CLI verification step despite separate manifest checks (%s)", async (line) => {
    const content = await readFile(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8");
    expect(content).toContain(line);
    expect(validateReleaseWorkflow(content.replace(line, "true"))).toContain(
      "GitHub CLI must be verified before extraction and selected for attestation readback",
    );
  });

  it("requires both effective checks, history protection and independent main-only approval", async () => {
    await expect(fixture().check()).resolves.toMatchObject({ id: 1234, name: "production-release" });
  });

  it.each(["deletion", "non_fast_forward", "required_status_checks", "pull_request"])("requires the %s rule", async (type) => {
    const { rules, check } = fixture();
    rules.splice(rules.findIndex((rule) => rule.type === type), 1);
    await expect(check()).rejects.toThrow("main must");
  });

  it("requires strict CI checks", async () => {
    const { status, check } = fixture();
    status.strict_required_status_checks_policy = false;
    await expect(check()).rejects.toThrow("GitHub Actions");
  });

  it.each([
    { required_approving_review_count: 0 }, { required_approving_review_count: "1" },
    { required_approving_review_count: 1.5 }, { required_approving_review_count: null },
    { require_code_owner_review: false }, { dismiss_stale_reviews_on_push: false },
  ])("checks the effective main review policy on the runner (%j)", async (change) => {
    const { review, check } = fixture();
    Object.assign(review, change);
    await expect(check()).rejects.toThrow("pull requests");
  });

  it("requires one complete review rule even when other partial rules exist", async () => {
    const { rules, review, check } = fixture();
    rules.push({ type: "pull_request", parameters: { ...review, require_code_owner_review: false } });
    review.dismiss_stale_reviews_on_push = false;
    await expect(check()).rejects.toThrow("pull requests");
  });

  it.each(["validate", "browser"])("requires the GitHub Actions identity for %s", async (context) => {
    const { checks, check } = fixture();
    checks.find((item) => item.context === context)!.integration_id = 1;
    await expect(check()).rejects.toThrow("GitHub Actions");
  });

  it.each(["admin", "self", "missing", "empty", "unrestricted"])("rejects %s review", async (kind) => {
    const { reviewer, environment, check } = fixture();
    if (kind === "admin") environment.can_admins_bypass = true;
    if (kind === "self") reviewer.prevent_self_review = false;
    if (kind === "missing") environment.protection_rules.length = 0;
    if (kind === "empty") reviewer.reviewers.length = 0;
    if (kind === "unrestricted") environment.deployment_branch_policy.custom_branch_policies = false;
    await expect(check()).rejects.toThrow("independent review");
  });

  it.each(["tag", "wildcard", "extra", "partial"])("rejects a %s ref policy", async (kind) => {
    const { branch, policies, check } = fixture();
    if (kind === "tag") branch.type = "tag";
    if (kind === "wildcard") branch.name = "*";
    if (kind === "extra") policies.branch_policies.push({ type: "branch", name: "release" });
    if (kind === "partial" || kind === "extra") policies.total_count = 2;
    await expect(check()).rejects.toThrow(/policy|policies|main branch/u);
  });
});
