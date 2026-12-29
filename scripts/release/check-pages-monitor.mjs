// Run from an independent scheduler. A disabled Actions schedule cannot
// report its own absence. Only the public GitHub API and Node are needed.
import process from "node:process";
import { github } from "./pages-ci.mjs";
import { isReleaseCommand } from "./release-contract.mjs";

const repositoryId = 1302208593;
const workflowId = 470371913;
const workflowPath = ".github/workflows/pages-readback.yml";
const endpoint = "/actions/workflows/" + workflowId;
const maxAge = 8 * 60 * 60 * 1000; // Six-hour cadence plus two hours of slack.
const requiredSteps = [
  "Check out the trusted main revision",
  "Install the locked Node runtime",
  "Require the browser-tested main revision before install",
  "Rebuild with the Pages install policy",
  "Verify the live distribution and missing paths",
];

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function succeeded(item) {
  return item?.status === "completed" && item.conclusion === "success";
}

function creationTime(run) {
  if (run?.repository?.id !== repositoryId || run.head_repository?.id !== repositoryId ||
      run.workflow_id !== workflowId || run.path !== workflowPath || run.event !== "schedule" ||
      run.head_branch !== "main" || typeof run.head_sha !== "string" || !/^[a-f0-9]{40}$/u.test(run.head_sha) ||
      !positiveInteger(run.id) || !positiveInteger(run.run_attempt)) {
    throw new Error("Unexpected scheduled Pages run");
  }
  // Rerunning an old schedule changes run_started_at and updated_at.
  const time = Date.parse(run.created_at);
  const iso = Number.isFinite(time) ? new Date(time).toISOString() : "";
  if (!iso || (run.created_at !== iso && run.created_at !== iso.replace(".000Z", "Z"))) {
    throw new Error("Invalid Pages schedule creation time");
  }
  return time;
}

export async function checkPagesMonitor({ read = github, now = Date.now } = {}) {
  const workflow = await read(endpoint);
  if (workflow?.id !== workflowId || workflow.path !== workflowPath || workflow.name !== "Verify development deployment") {
    throw new Error("Unexpected Pages workflow");
  }
  if (workflow.state !== "active") throw new Error("Pages workflow is not active");

  const response = await read(endpoint + "/runs?event=schedule&branch=main&per_page=2");
  const runs = response?.workflow_runs;
  if (!positiveInteger(response?.total_count) || !Array.isArray(runs) ||
      runs.length !== Math.min(response.total_count, 2)) {
    throw new Error("Missing or incomplete Pages schedule history");
  }
  const created = runs.map(creationTime);
  const [latest, previous] = runs;
  const checked = now();
  if (!Number.isFinite(checked) || created[0] > checked ||
      (previous && (previous.id === latest.id || created[1] >= created[0]))) {
    throw new Error("Inconsistent Pages schedule history");
  }
  // During the next scheduled check, the prior success remains valid only
  // until its own deadline. Never look past a failed or skipped run.
  const pending = ["queued", "requested", "waiting", "pending", "in_progress"].includes(latest.status) &&
    latest.conclusion === null;
  const run = pending ? previous : latest;
  if (!succeeded(run)) throw new Error("No successful Pages readback for schedule " + (run?.id ?? latest.id));
  if (checked - created[pending ? 1 : 0] > maxAge) {
    throw new Error("Last successful Pages schedule is older than eight hours (" + run.created_at + ")");
  }

  const jobs = await read(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
  const job = jobs?.jobs?.[0];
  if (jobs?.total_count !== 1 || !Array.isArray(jobs.jobs) || jobs.jobs.length !== 1 || !succeeded(job) ||
      job.name !== "readback" || job.run_id !== run.id || job.run_attempt !== run.run_attempt ||
      job.head_sha !== run.head_sha || job.head_branch !== "main" || !Array.isArray(job.steps) ||
      !job.steps.every(succeeded) || !requiredSteps.every((name) =>
        job.steps.filter((step) => step.name === name).length === 1)) {
    throw new Error(`Missing, skipped or unsuccessful Pages readback job or step for ${run.id}/${run.run_attempt}`);
  }
  return { id: run.id, attempt: run.run_attempt, createdAt: run.created_at, pendingId: pending ? latest.id : null };
}

if (isReleaseCommand(import.meta)) {
  try {
    if (process.argv.length !== 2) throw new Error("Usage: node scripts/release/check-pages-monitor.mjs");
    const { id, attempt, createdAt, pendingId } = await checkPagesMonitor();
    const pending = pendingId ? ` Newer schedule ${pendingId} is pending.` : "";
    process.stdout.write(`Scheduled Pages readback ${id}/${attempt} created ${createdAt} succeeded.${pending}\n`);
  } catch (error) {
    process.stderr.write(`Pages monitor failed. ${error.message}\n`);
    process.exitCode = 1;
  }
}
