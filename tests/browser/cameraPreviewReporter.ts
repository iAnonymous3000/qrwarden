import { mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from "@playwright/test/reporter";

// "browser" covers the usual scanner tests. The opt-in comparison keeps
// the scanner and both plain-player controls in separate populations.
export const comparisonArms = ["plain", "worker", "scanner"] as const;
const comparisonRepeats = 100;
const comparisonProjects = ["webkit", "ios"];
export function comparisonWorkers(): 0 | 1 | 2 {
  switch (process.env.QRWARDEN_CAMERA_COMPARISON) {
    case undefined: return 0;
    case "1": return 1;
    case "2": return 2;
    default: throw new Error("Set QRWARDEN_CAMERA_COMPARISON to 1 or 2, or leave it unset.");
  }
}

const arms = ["browser", ...comparisonArms] as const;
export type PreviewArm = typeof arms[number];
const empty = {
  starts: 0, firstReady: 0, firstStalls: 0, repeatStalls: 0,
  recoveryResumes: 0, recovered: 0, exhausted: 0, intentionalResumes: 0,
};
export type PreviewMetric = keyof typeof empty;
const prefix = "camera-preview:";

export function previewAnnotation(arm: PreviewArm, metric: PreviewMetric) {
  return { type: prefix + arm, description: metric };
}

type Counts = typeof empty & {
  readonly project: string;
  readonly arm: PreviewArm;
  readonly retry: number;
  failedTests: number;
  skippedTests: number;
};

// Smoke runs are too small to infer a stable rate. Keep a sustained loss
// of more than one in four initial previews visible even when Resume works.
export function belowPreviewTarget(counts: Counts): boolean {
  return counts.retry === 0 && counts.starts >= 24 && counts.firstReady * 4 < counts.starts * 3;
}

export class PreviewCounts {
  readonly rows: Counts[] = [];

  add(project: string, { retry, annotations, status }: Pick<TestResult, "retry" | "annotations" | "status">) {
    const recorded = new Map<Counts, PreviewMetric[]>();
    for (const { type, description } of annotations) {
      const arm = arms.find((name) => type === prefix + name);
      if (!arm || !description || !Object.hasOwn(empty, description)) continue;
      let counts = this.rows.find((row) => row.project === project && row.arm === arm && row.retry === retry);
      if (!counts) {
        counts = { project, arm, retry, ...empty, failedTests: 0, skippedTests: 0 };
        this.rows.push(counts);
      }
      const metric = description as PreviewMetric;
      counts[metric]++;
      const sequence = recorded.get(counts) ?? [];
      sequence.push(metric);
      recorded.set(counts, sequence);
    }
    for (const counts of recorded.keys()) {
      if (status === "skipped") counts.skippedTests++;
      else if (status !== "passed") counts.failedTests++;
    }
    return recorded;
  }
}

function completeScannerStart(path: string): boolean {
  return path === "starts,firstReady" ||
    path === "starts,firstStalls,recoveryResumes,recovered" ||
    path === "starts,firstStalls,recoveryResumes,repeatStalls,recoveryResumes,recovered";
}

// The ordinary Linux suite has five camera tests. One deliberately resumes
// a frozen stream, starting a second, independently measured preview.
function completeSmokeTest(recorded: Map<Counts, PreviewMetric[]>): boolean {
  if (recorded.size !== 1) return false;
  const [row, sequence] = recorded.entries().next().value!;
  const [first, resumed, extra] = sequence.join(",").split(",starts,intentionalResumes,");
  return row.arm === "browser" && completeScannerStart(first!) && extra === undefined &&
    (resumed === undefined || completeScannerStart("starts," + resumed));
}

function streamProfiles(suite: Suite): Set<string> {
  const profiles = new Set<string>();
  for (const test of suite.allTests()) {
    if (basename(test.location.file) !== "stream.spec.ts") continue;
    const project = test.parent.project()?.name;
    if (project && comparisonProjects.includes(project)) profiles.add(project);
  }
  return profiles;
}

// Each fresh context must contribute one complete trial. Check the sequence
// before pooling counts so two starts in one test cannot hide a skipped test.
function comparisonSlot(recorded: Map<Counts, PreviewMetric[]>, repeat: number): string | null {
  if (recorded.size !== 1) return null;
  const [row, sequence] = recorded.entries().next().value!;
  if (row.arm === "browser" ||
      !comparisonProjects.includes(row.project) || !Number.isInteger(repeat) ||
      repeat < 0 || repeat >= comparisonRepeats) return null;
  const path = sequence.join(",");
  const complete = row.arm === "scanner" ? completeScannerStart(path)
    : path === "starts,firstReady" || path === "starts,firstStalls";
  if (!complete) return null;
  return [row.project, row.arm, repeat].join("/");
}

type ParallelTrial = {
  project: string;
  arm: PreviewArm;
  worker: number;
  start: number;
  end: number;
};

// A limit of two workers alone would also accept a serial run. Compare
// Playwright test intervals on the same runner, separately for each profile.
function concurrencyEvidence(trials: ParallelTrial[], failures: string[]) {
  return comparisonProjects.map((project) => {
    const group = trials.filter((trial) => trial.project === project);
    const workerStarts = [0, 1].map((worker) => group.filter((trial) => trial.worker === worker).length);
    const overlappingScannerTrials = group.filter((trial) =>
      trial.arm === "scanner" && group.some((other) =>
        other.worker !== trial.worker && trial.start < other.end && other.start < trial.end)).length;
    if (overlappingScannerTrials < 90) {
      failures.push(`Fewer than 90 ${project} scanner trials overlapped a second worker's test.`);
    }
    return { project, workerStarts, overlappingScannerTrials };
  });
}

export default class CameraPreviewReporter implements Reporter {
  readonly #counts = new PreviewCounts();
  readonly #comparison = comparisonWorkers();
  readonly #completed = new Set<string>();
  readonly #parallelTrials: ParallelTrial[] = [];
  readonly #smoke = new Map<string, Set<string>>();
  #missingProfiles: string[] | undefined;
  #rejected = 0;
  #workers = 0;
  #outputDir: string | undefined;

  #checkSmoke(config: FullConfig): boolean {
    return !this.#comparison && Boolean(config.shard && process.env.BROWSER_SHARD);
  }

  async preprocess({ config, suite }: { config: FullConfig; suite: Suite }): Promise<void> {
    if (!this.#checkSmoke(config)) return;
    // Snapshot the selected projects now. Playwright mutates this same
    // suite when it removes other shards before onBegin.
    const profiles = streamProfiles(suite);
    this.#missingProfiles = comparisonProjects.filter((project) => !profiles.has(project));
  }

  onBegin(config: FullConfig, suite: Suite): void {
    this.#outputDir = config.projects[0]?.outputDir;
    this.#workers = config.workers;
    // CI runs the entire file for each profile, but shard assignments can
    // move. A filtered local run need not exercise all six starts.
    if (!this.#checkSmoke(config)) return;
    // Missing preprocess evidence must also fail on shards with no camera tests.
    this.#missingProfiles ??= comparisonProjects;
    for (const project of streamProfiles(suite)) this.#smoke.set(project, new Set());
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const project = test.parent.project()?.name ?? "default";
    const recorded = this.#counts.add(project, result);
    if (!this.#comparison) {
      const smoke = this.#smoke.get(project);
      if (smoke && result.retry === 0 && basename(test.location.file) === "stream.spec.ts" &&
          completeSmokeTest(recorded)) smoke.add(test.id);
      return;
    }
    const slot = comparisonSlot(recorded, test.repeatEachIndex);
    if (slot === null || this.#completed.has(slot) || result.status !== "passed" ||
        result.retry !== 0 || test.retries !== 0) {
      this.#rejected++;
      return;
    }
    if (this.#comparison === 2) {
      const worker = result.parallelIndex;
      const start = result.startTime?.getTime();
      if ((worker !== 0 && worker !== 1) || !Number.isFinite(start) ||
          !Number.isFinite(result.duration) || result.duration <= 0) {
        this.#rejected++;
        return;
      }
      const { arm } = recorded.keys().next().value!;
      this.#parallelTrials.push({ project, arm, worker, start, end: start + result.duration });
    }
    this.#completed.add(slot);
  }

  #comparisonReport(rows: readonly Counts[], failures: string[]) {
    const expected = comparisonProjects.length * comparisonArms.length * comparisonRepeats;
    if (this.#workers !== this.#comparison || this.#completed.size !== expected || this.#rejected) {
      failures.push(`Camera comparison requires ${expected} complete, distinct trials with ${this.#comparison} worker(s) and no retries.`);
    }
    const parallel = this.#comparison === 2;
    const concurrency = parallel ? concurrencyEvidence(this.#parallelTrials, failures) : undefined;
    const scanners = rows.filter((row) => row.arm === "scanner" && row.retry === 0);
    const stalls = scanners.reduce((sum, row) => sum + row.firstStalls, 0);
    // Count the initial stall even if pressing Resume succeeds. Keep both
    // controls out of the scanner rate and guard each project separately.
    const failAt = parallel ? { perProject: 26, combined: 44 } : { perProject: 13, combined: 19 };
    if (stalls >= failAt.combined || scanners.some((row) => row.firstStalls >= failAt.perProject)) {
      failures.push(`First scanner previews stalled at least ${failAt.perProject} times in one project or ${failAt.combined} times overall.`);
    }
    return {
      workers: this.#workers, repeats: comparisonRepeats, expected, completed: this.#completed.size,
      rejected: this.#rejected, scannerFirstStalls: stalls, failAt, concurrency,
    };
  }

  async onEnd(result: FullResult): Promise<{ status: "failed" } | void> {
    const { rows } = this.#counts;
    const failures = (this.#missingProfiles ?? []).map((project) =>
      `Expected ${project} stream.spec.ts tests before sharding.`);
    if (!failures.length && !rows.length && !this.#comparison && !this.#smoke.size) return;
    for (const [project, tests] of this.#smoke) {
      const row = rows.find((row) => row.project === project && row.arm === "browser" && row.retry === 0);
      if (tests.size !== 5 || row?.starts !== 6 || row.intentionalResumes !== 1 ||
          row.firstReady + row.firstStalls !== 6 || row.firstStalls !== row.recovered ||
          row.recoveryResumes !== row.recovered + row.repeatStalls || row.exhausted || row.skippedTests) {
        failures.push(`Expected six complete ${project} camera starts in five tests, including one deliberate resume.`);
      }
    }
    for (const row of rows) {
      if (row.arm === "browser" && row.retry === 0 && row.starts === 6 && row.firstStalls >= 5) {
        failures.push(`At least five of six ${row.project} camera starts stalled before recovery.`);
      }
    }
    if (rows.some((row) => (!this.#comparison || row.arm !== "scanner") && belowPreviewTarget(row))) {
      failures.push("Fewer than 75% of at least 24 first camera previews succeeded.");
    }
    const comparison = this.#comparison ? this.#comparisonReport(rows, failures) : undefined;
    const report = JSON.stringify({ platform: process.platform, rows, comparison, failures });
    process.stdout.write("Camera preview counts " + report + "\n");
    for (const failure of failures) process.stderr.write(failure + "\n");
    let failed = failures.length > 0;
    if (this.#outputDir) {
      try {
        await mkdir(this.#outputDir, { recursive: true });
        await writeFile(join(this.#outputDir, "camera-preview.json"), report + "\n");
      } catch {
        process.stderr.write("Could not save camera preview counts.\n");
        failed = true;
      }
    }
    if (failed && result.status === "passed") return { status: "failed" };
  }
}
