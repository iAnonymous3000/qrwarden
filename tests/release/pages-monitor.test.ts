import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { checkPagesMonitor } from "../../scripts/release/check-pages-monitor.mjs";
import { job as ciJob, passed, run as ciRun } from "./ci-fixture";

const workflow = {
  id: 470371913, state: "active", name: "Verify development deployment", path: ".github/workflows/pages-readback.yml",
};
const run = {
  ...ciRun, workflow_id: workflow.id, path: workflow.path, event: "schedule", created_at: "2026-12-28T06:17:00Z",
};
const pending = {
  ...run, id: run.id + 1, created_at: "2026-12-28T12:17:00Z", status: "in_progress", conclusion: null,
};
const steps = [
  "Check out the trusted main revision",
  "Install the locked Node runtime",
  "Require the browser-tested main revision before install",
  "Rebuild with the Pages install policy",
  "Verify the live distribution and missing paths",
].map((name) => ({ name, ...passed }));
const job = { ...ciJob, name: "readback", steps };
const workflowPath = "/actions/workflows/470371913";
const runsPath = workflowPath + "/runs?event=schedule&branch=main&per_page=2";
const jobsPath = "/actions/runs/11/attempts/2/jobs?per_page=100";
const deadline = Date.parse("2026-12-28T14:17:00Z");

function fixture() {
  const replies = new Map<string, unknown>([
    [workflowPath, workflow],
    [runsPath, { total_count: 1, workflow_runs: [run] }],
    [jobsPath, { total_count: 1, jobs: [job] }],
  ]);
  const read = vi.fn(async (path: string) => replies.get(path));
  const check = (time = deadline) => checkPagesMonitor({ read, now: () => time });
  return { replies, read, check };
}

describe("external Pages schedule monitor", () => {
  it("checks the actual workflow's steps on the precise scheduled run and attempt", async () => {
    const text = await readFile(new URL("../../" + workflow.path, import.meta.url), "utf8");
    expect(Array.from(text.matchAll(/^      - name: (.+)$/gmu), (match) => match[1])).toEqual(steps.map((s) => s.name));
    const { check, read } = fixture();
    await expect(check()).resolves.toEqual({ id: run.id, attempt: 2, createdAt: run.created_at, pendingId: null });
    expect(read.mock.calls.flat()).toEqual([workflowPath, runsPath, jobsPath]);
  });

  it.each(["queued", "in_progress", "waiting", "pending", "requested"])(
    "allows a %s run only while the previous scheduled success remains fresh", async (status) => {
      const { replies, check } = fixture();
      replies.set(runsPath, { total_count: 80, workflow_runs: [{ ...pending, status }, run] });
      await expect(check()).resolves.toMatchObject({ id: run.id, pendingId: pending.id });
      await expect(check(deadline + 1)).rejects.toThrow("older than eight hours");
    },
  );

  it("does not renew an old run on rerun or recent completion", async () => {
    const { replies, check } = fixture();
    const recent = new Date(deadline).toISOString();
    replies.set(runsPath, { total_count: 1, workflow_runs: [{ ...run, run_started_at: recent, updated_at: recent }] });
    await expect(check(deadline + 1)).rejects.toThrow("older than eight hours");
  });

  it.each(["cancelled", "failure", "skipped", "timed_out", "neutral", null])(
    "never falls back to an earlier success after a completed run with conclusion %s", async (conclusion) => {
      const { replies, check, read } = fixture();
      replies.set(runsPath, { total_count: 2, workflow_runs: [{ ...pending, status: "completed", conclusion }, run] });
      await expect(check()).rejects.toThrow("No successful");
      expect(read).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    { state: "disabled_inactivity" }, { state: "disabled_manually" }, { state: "deleted" },
    { id: 1 }, { path: ".github/workflows/ci.yml" }, { name: "CI" },
  ])("rejects a disabled or different workflow %j", async (change) => {
    const { replies, check, read } = fixture();
    replies.set(workflowPath, { ...workflow, ...change });
    await expect(check()).rejects.toThrow("workflow");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.each([
    { workflow_id: 1 }, { path: ".github/workflows/ci.yml" }, { id: 0 }, { run_attempt: 0 },
    { event: "workflow_run" }, { head_branch: "other" }, { head_sha: "" },
    { repository: { id: 1 } }, { head_repository: { id: 1 } }, { created_at: "bad" },
    { created_at: "2026-02-30T00:17:00Z" }, { created_at: "2026-12-28T14:17:01Z" },
  ])("rejects other or invalid schedule evidence %j", async (change) => {
    const { replies, check } = fixture();
    replies.set(runsPath, { total_count: 1, workflow_runs: [{ ...run, ...change }] });
    await expect(check()).rejects.toThrow();
  });

  it.each([
    { total_count: 0, workflow_runs: [] }, { total_count: 2, workflow_runs: [run] },
    { total_count: 1, workflow_runs: [pending] }, { total_count: 2, workflow_runs: [run, pending] },
    { total_count: 2, workflow_runs: [run, run] },
  ])("rejects missing, duplicate, partial or out-of-order history %#", async (response) => {
    const { replies, check } = fixture();
    replies.set(runsPath, response);
    await expect(check()).rejects.toThrow();
  });

  it.each([
    { total_count: 0, jobs: [] }, { total_count: 2, jobs: [job] }, { total_count: 2, jobs: [job, job] },
    ...[
      { run_id: 1 }, { run_attempt: 1 }, { name: "other" }, { head_sha: "c".repeat(40) },
      { head_branch: "test" }, { conclusion: "skipped" }, { status: "in_progress" },
      { steps: undefined }, { steps: steps.slice(0, -1) }, { steps: [...steps, steps[0]] },
      ...steps.map((step) => ({ steps: steps.map((s) => s === step ? { ...s, conclusion: "skipped" } : s) })),
    ].map((change) => ({ total_count: 1, jobs: [{ ...job, ...change }] })),
  ])("requires the matching successful readback job and every required step %#", async (response) => {
    const { replies, check } = fixture();
    replies.set(jobsPath, response);
    await expect(check()).rejects.toThrow("readback job or step");
  });

  it("propagates API errors", async () => {
    const { read, check } = fixture();
    read.mockRejectedValueOnce(new Error("GitHub returned HTTP 503"));
    await expect(check()).rejects.toThrow("HTTP 503");
  });
});
