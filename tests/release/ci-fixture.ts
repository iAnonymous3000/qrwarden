// One successful GitHub push and its browser-tested manifest.
export const sha = "a".repeat(40);
export const digest = "b".repeat(64);
export const passed = { status: "completed", conclusion: "success" };
export const run = {
  ...passed, id: 11, run_attempt: 2, head_branch: "main", event: "push", head_sha: sha,
  workflow_id: 314134110, path: ".github/workflows/ci.yml",
  repository: { id: 1302208593 }, head_repository: { id: 1302208593 },
};
export const job = { ...passed, run_id: run.id, run_attempt: run.run_attempt, head_sha: sha, head_branch: "main" };
export const validate = {
  ...job, name: "validate",
  steps: [
    { ...passed, name: "Audit the shipped dependency tree" },
    { ...passed, name: "Audit the build and test dependency tree" },
    { ...passed, name: "Validate source and unit/integration contracts" },
    { ...passed, name: "Build and verify the closed production artifact" },
    { ...passed, name: "Verify local byte reproducibility" },
    { ...passed, name: "Check the locked license inventory and CycloneDX JSON" },
    { ...passed, name: "Record the verified distribution" },
  ],
};
export const browser = {
  ...job, name: "browser",
  steps: [
    { ...passed, name: "Run production-serving browser checks" },
    { ...passed, name: "Verify Pages manifest " + digest },
    { ...passed, name: "Require successful prerequisites" },
    { ...passed, name: "Validate the pinned Playwright browser runtime" },
  ],
};
export const runs = { total_count: 1, workflow_runs: [run] };
export const shards = [1, 2, 3].map((index) => ({ ...browser, name: "browser-part-" + index }));
export const jobs = { total_count: 2 + shards.length, jobs: [validate, browser, ...shards] };
export const ref = { ref: "refs/heads/main", object: { type: "commit", sha } };
export const runPath = "/actions/runs?event=push&branch=main&head_sha=" + sha + "&per_page=100";
export const jobPath = "/actions/runs/11/attempts/2/jobs?per_page=100";
export const refPath = "/git/ref/heads/main";
