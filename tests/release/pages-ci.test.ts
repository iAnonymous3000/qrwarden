import { describe, expect, it, vi } from "vitest";
import { readTestedDistribution, requireSameEvidence } from "../../scripts/release/ci-evidence.mjs";
import { github, pagesBuild } from "../../scripts/release/pages-ci.mjs";
import {
  sha, digest, passed, run, job, validate, browser, shards, runs, jobs, ref, runPath, jobPath, refPath,
} from "./ci-fixture";

const env = { CF_PAGES: "1", CF_PAGES_BRANCH: "main", CF_PAGES_COMMIT_SHA: sha };

function fixture() {
  const replies = new Map<string, unknown>([[runPath, runs], [jobPath, jobs], [refPath, ref]]);
  let elapsed = 0;
  const read = vi.fn(async (url: string) => {
    if (!replies.has(url)) throw new Error("unexpected endpoint " + url);
    return replies.get(url);
  });
  const build = vi.fn(async (_commit: string) => digest);
  const options = {
    env: { ...env }, checkout: () => sha, read, build,
    now: () => elapsed, pause: vi.fn(async (ms: number) => { elapsed += ms; }), log: vi.fn(),
  };
  const release = () => readTestedDistribution(sha, (endpoint: string) => {
    const releaseQuery = runPath.replace("/actions/runs", "/actions/workflows/314134110/runs");
    return read(endpoint === releaseQuery ? runPath : endpoint);
  });
  return { replies, options, release, check: () => pagesBuild(options) };
}

describe("automatic Pages production builds", () => {
  it.each(validate.steps)("refuses release evidence if $name was skipped", async (gate) => {
    const { release, replies } = fixture();
    const steps = validate.steps.map((step) =>
      step.name === gate.name ? { ...step, conclusion: "skipped" } : step,
    );
    replies.set(jobPath, { ...jobs, jobs: [{ ...validate, steps }, browser, ...shards] });
    await expect(release()).rejects.toThrow(gate.name);
  });

  it.each(shards)("requires a complete and matching $name for release evidence", async (part) => {
    const { release, replies, check, options } = fixture();
    const other = jobs.jobs.filter((item) => item.name !== part.name);
    replies.set(jobPath, { total_count: other.length, jobs: other });
    await expect(release()).rejects.toThrow(part.name);
    replies.set(jobPath, { total_count: jobs.total_count + 1, jobs: [...jobs.jobs, part] });
    await expect(release()).rejects.toThrow(part.name);
    for (const step of part.steps) {
      const steps = part.steps.map((entry) => entry === step ? { ...entry, conclusion: "skipped" } : entry);
      replies.set(jobPath, { ...jobs, jobs: [...other, { ...part, steps }] });
      await expect(release()).rejects.toThrow();
    }
    const steps = part.steps.map((entry) => ({ ...entry, name: entry.name.replace(digest, "c".repeat(64)) }));
    replies.set(jobPath, { ...jobs, jobs: [...other, { ...part, steps }] });
    await expect(release()).rejects.toThrow("different distributions");
    replies.set(jobPath, { ...jobs, jobs: [...other, { ...part, conclusion: "failure" }] });
    await expect(release()).rejects.toThrow("unsuccessful CI job");
    await expect(check()).rejects.toThrow("unsuccessful job");
    expect(options.build).not.toHaveBeenCalled();
  });

  it("binds release approval to the same push, attempt and manifest as Pages", async () => {
    const { release, replies } = fixture();
    const evidence = await release();
    expect(evidence).toEqual({ attempt: "11/2", digest });
    expect(() => requireSameEvidence(evidence, evidence)).not.toThrow();
    for (const change of [{ attempt: "11/1" }, { attempt: "12/2" }, { digest: "f".repeat(64) }]) {
      expect(() => requireSameEvidence(evidence, { ...evidence, ...change })).toThrow("changed");
    }
    for (const change of [{ run_attempt: 0 }, { workflow_id: 1 }, { id: -1 }, { status: "queued" }]) {
      replies.set(runPath, { ...runs, workflow_runs: [{ ...run, ...change }] });
      await expect(release()).rejects.toThrow("main push CI run");
    }
    replies.set(runPath, runs);
    replies.set(refPath, { ...ref, object: { type: "commit", sha: "c".repeat(40) } });
    await expect(release()).rejects.toThrow("main no longer points");
  });

  it("waits for the exact push and verifies the jobs, output and current branch", async () => {
    const { check, options } = fixture();
    options.read.mockResolvedValueOnce({ total_count: 0, workflow_runs: [] })
      .mockResolvedValueOnce({ ...runs, workflow_runs: [{ ...run, status: "in_progress", conclusion: null }] });
    await check();
    expect(options.read.mock.calls.flat()).toEqual([runPath, runPath, runPath, jobPath, refPath, runPath, refPath]);
    expect(options.pause).toHaveBeenCalledTimes(2);
    expect(options.build).toHaveBeenCalledExactlyOnceWith(sha);
    expect(options.build.mock.invocationCallOrder[0]).toBeGreaterThan(options.read.mock.invocationCallOrder[4]!);
    expect(options.log).toHaveBeenLastCalledWith("Verified Pages manifest " + digest + " for " + sha);
  });

  it.each([
    { CF_PAGES: "" }, { CF_PAGES_BRANCH: "preview" }, { CF_PAGES_COMMIT_SHA: "" },
    { CF_PAGES_COMMIT_SHA: "a".repeat(39) }, { CF_PAGES_COMMIT_SHA: "c".repeat(40) },
  ])("refuses a different checkout before network access %o", async (change) => {
    const { check, options } = fixture();
    Object.assign(options.env, change);
    await expect(check()).rejects.toThrow("main checkout");
    expect(options.read).not.toHaveBeenCalled();
    expect(options.build).not.toHaveBeenCalled();
  });

  it.each([
    { event: "pull_request" }, { event: "workflow_dispatch" }, { head_branch: "test" },
    { head_sha: "c".repeat(40) }, { head_repository: { id: 1 } }, { repository: { id: 1 } },
    { path: ".github/workflows/other.yml" }, { conclusion: "cancelled" },
    { conclusion: "failure" }, { conclusion: "skipped" }, { conclusion: "timed_out" },
  ])("refuses an unrelated or unsuccessful run %o", async (change) => {
    const { check, options, replies, release } = fixture();
    replies.set(runPath, { ...runs, workflow_runs: [{ ...run, ...change }] });
    await expect(check()).rejects.toThrow("Pages deployment blocked");
    await expect(release()).rejects.toThrow();
    expect(options.build).not.toHaveBeenCalled();
  });

  it.each([
    { ...jobs, total_count: 101 },
    { ...jobs, jobs: [{ ...validate, steps: [] }, browser, ...shards] },
    { total_count: 1, jobs: [validate] },
    { total_count: 2, jobs: [browser, browser] },
    { ...jobs, jobs: [validate, { ...browser, run_attempt: 1 }, ...shards] },
    { ...jobs, jobs: [validate, { ...browser, run_id: 10 }, ...shards] },
    { ...jobs, jobs: [validate, { ...browser, head_sha: "c".repeat(40) }, ...shards] },
    { ...jobs, jobs: [validate, { ...browser, status: "in_progress" }, ...shards] },
    { ...jobs, jobs: [validate, { ...browser, conclusion: "skipped" }, ...shards] },
    { ...jobs, jobs: [{ ...validate, conclusion: "failure" }, browser, ...shards] },
    { total_count: 3, jobs: [validate, browser, { ...job, name: "extra", conclusion: "failure" }] },
  ])("requires every job in the same attempt to pass %#", async (response) => {
    const { check, options, replies, release } = fixture();
    replies.set(jobPath, response);
    await expect(check()).rejects.toThrow("Pages deployment blocked");
    await expect(release()).rejects.toThrow();
    expect(options.build).not.toHaveBeenCalled();
  });

  it.each([
    { ...runs, total_count: 101 },
    { total_count: 2, workflow_runs: [run, { ...run, id: 12 }] },
    { total_count: 2, workflow_runs: [run, { ...run, workflow_id: 1, id: 12, conclusion: "failure" }] },
  ])("rejects incomplete, duplicate or failed push results %#", async (response) => {
    const { check, options, replies, release } = fixture();
    replies.set(runPath, response);
    await expect(check()).rejects.toThrow("Pages deployment blocked");
    await expect(release()).rejects.toThrow();
    expect(options.build).not.toHaveBeenCalled();
  });

  it("checks additional push workflows even after the expected CI jobs pass", async () => {
    const { check, options, replies } = fixture();
    const extra = { ...run, id: 12, workflow_id: 1, path: ".github/workflows/extra.yml" };
    replies.set(runPath, { total_count: 2, workflow_runs: [run, extra] });
    replies.set("/actions/runs/12/attempts/2/jobs?per_page=100", {
      total_count: 1, jobs: [{ ...job, run_id: 12, name: "extra", conclusion: "skipped" }],
    });
    await expect(check()).rejects.toThrow("unsuccessful job");
    expect(options.build).not.toHaveBeenCalled();
  });

  it.each([
    [browser.steps[0]], [browser.steps[1]], [browser.steps[0], browser.steps[1], browser.steps[1]],
    [browser.steps[0], { ...browser.steps[1], conclusion: "skipped" }],
    [{ ...browser.steps[0], conclusion: "skipped" }, browser.steps[1]],
    [browser.steps[0], { ...passed, name: "Verify Pages manifest short" }],
  ])("requires a single successful browser comparison %#", async (...steps) => {
    const { check, options, replies, release } = fixture();
    replies.set(jobPath, { ...jobs, jobs: [validate, { ...browser, steps: [...browser.steps.slice(2), ...steps] }, ...shards] });
    await expect(check()).rejects.toThrow("Pages deployment blocked");
    await expect(release()).rejects.toThrow();
    expect(options.build).not.toHaveBeenCalled();
  });

  it("stops on a missing CI workflow instead of accepting an unrelated success", async () => {
    const { check, options, replies } = fixture();
    replies.set(runPath, { ...runs, workflow_runs: [{ ...run, workflow_id: 2 }] });
    await expect(check()).rejects.toThrow("timed out");
    expect(options.pause).toHaveBeenCalledTimes(16);
    expect(options.build).not.toHaveBeenCalled();
  });

  it("stops when the commit is superseded before installation", async () => {
    const { check, options, replies } = fixture();
    replies.set(refPath, { ...ref, object: { ...ref.object, sha: "c".repeat(40) } });
    await expect(check()).rejects.toThrow("main no longer points");
    expect(options.build).not.toHaveBeenCalled();
  });

  it("rejects a different distribution even after successful CI", async () => {
    const { check, options } = fixture();
    options.build.mockResolvedValueOnce("c".repeat(64));
    await expect(check()).rejects.toThrow("distribution differs");
  });

  it.each(["main", "attempt", "pending"])("checks for a changed %s after the build", async (kind) => {
    const { check, options, replies } = fixture();
    options.build.mockImplementationOnce(async () => {
      if (kind === "main") replies.set(refPath, { ...ref, object: { ...ref.object, sha: "c".repeat(40) } });
      else replies.set(runPath, { ...runs, workflow_runs: [
        kind === "pending" ? { ...run, status: "queued" } : { ...run, run_attempt: 3 },
      ] });
      return digest;
    });
    await expect(check()).rejects.toThrow(/main no longer points|CI changed/u);
  });

  it("fails closed on unavailable GitHub data and sends no credentials", async () => {
    const { check, options } = fixture();
    const request = vi.fn().mockResolvedValue(new Response("", { status: 403 }));
    vi.stubGlobal("fetch", request);
    try {
      options.read.mockImplementation(github);
      await expect(check()).rejects.toThrow("HTTP 403");
      expect(options.build).not.toHaveBeenCalled();
      const [url, init] = request.mock.calls[0]!;
      expect(url).toBe("https://api.github.com/repos/iAnonymous3000/qrwarden" + runPath);
      expect(init.redirect).toBe("error");
      expect(new Headers(init.headers).has("authorization")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
