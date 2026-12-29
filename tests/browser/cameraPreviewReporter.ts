import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FullConfig, FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";

// "browser" covers the usual scanner tests. The opt-in comparison keeps
// the scanner and both plain-player controls in separate populations.
export const comparisonArms = ["plain", "worker", "scanner"] as const;
const comparisonRepeats = 100;
const comparisonProjects = ["webkit", "ios"];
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

// Each fresh context must contribute one complete trial. Check the sequence
// before pooling counts so two starts in one test cannot hide a skipped test.
function comparisonSlot(recorded: Map<Counts, PreviewMetric[]>, repeat: number): string | null {
  if (recorded.size !== 1) return null;
  const [row, sequence] = recorded.entries().next().value!;
  if (row.arm === "browser" ||
      !comparisonProjects.includes(row.project) || !Number.isInteger(repeat) ||
      repeat < 0 || repeat >= comparisonRepeats) return null;
  const path = sequence.join(",");
  const stalled = row.arm === "scanner"
    ? path === "starts,firstStalls,recoveryResumes,recovered" ||
      path === "starts,firstStalls,recoveryResumes,repeatStalls,recoveryResumes,recovered"
    : path === "starts,firstStalls";
  if (path !== "starts,firstReady" && !stalled) return null;
  return [row.project, row.arm, repeat].join("/");
}

export default class CameraPreviewReporter implements Reporter {
  readonly #counts = new PreviewCounts();
  readonly #comparison = process.env.QRWARDEN_CAMERA_COMPARISON === "1";
  readonly #completed = new Set<string>();
  #rejected = 0;
  #workers = 0;
  #outputDir: string | undefined;

  onBegin(config: FullConfig): void {
    this.#outputDir = config.projects[0]?.outputDir;
    this.#workers = config.workers;
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const recorded = this.#counts.add(test.parent.project()?.name ?? "default", result);
    if (!this.#comparison) return;
    const slot = comparisonSlot(recorded, test.repeatEachIndex);
    if (slot === null || this.#completed.has(slot) || result.status !== "passed" ||
        result.retry !== 0 || test.retries !== 0) this.#rejected++;
    else this.#completed.add(slot);
  }

  #comparisonReport(rows: readonly Counts[], failures: string[]) {
    const expected = comparisonProjects.length * comparisonArms.length * comparisonRepeats;
    if (this.#workers !== 1 || this.#completed.size !== expected || this.#rejected) {
      failures.push(`Camera comparison requires ${expected} complete, distinct serial trials with no retries.`);
    }
    const scanners = rows.filter((row) => row.arm === "scanner" && row.retry === 0);
    const stalls = scanners.reduce((sum, row) => sum + row.firstStalls, 0);
    // Count the initial stall even if pressing Resume succeeds. Keep both
    // controls out of the scanner rate and guard each project separately.
    const failAt = { perProject: 13, combined: 19 };
    if (stalls >= failAt.combined || scanners.some((row) => row.firstStalls >= failAt.perProject)) {
      failures.push("First scanner previews stalled at least 13 times in one project or 19 times overall.");
    }
    return {
      workers: this.#workers, repeats: comparisonRepeats, expected, completed: this.#completed.size,
      rejected: this.#rejected, scannerFirstStalls: stalls, failAt,
    };
  }

  async onEnd(result: FullResult): Promise<{ status: "failed" } | void> {
    const { rows } = this.#counts;
    if (!rows.length && !this.#comparison) return;
    const failures: string[] = [];
    if (rows.some(belowPreviewTarget)) {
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
