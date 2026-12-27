import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FullConfig, FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";

// "browser" covers the usual scanner tests. The opt-in comparison keeps
// the scanner and both plain-player controls in separate populations.
const arms = ["browser", "scanner", "plain", "worker"] as const;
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

  add(project: string, { retry, annotations, status }: Pick<TestResult, "retry" | "annotations" | "status">): void {
    const recorded = new Set<Counts>();
    for (const { type, description } of annotations) {
      const arm = arms.find((name) => type === prefix + name);
      if (!arm || !description || !Object.hasOwn(empty, description)) continue;
      let counts = this.rows.find((row) => row.project === project && row.arm === arm && row.retry === retry);
      if (!counts) {
        counts = { project, arm, retry, ...empty, failedTests: 0, skippedTests: 0 };
        this.rows.push(counts);
      }
      counts[description as PreviewMetric]++;
      recorded.add(counts);
    }
    for (const counts of recorded) {
      if (status === "skipped") counts.skippedTests++;
      else if (status !== "passed") counts.failedTests++;
    }
  }
}

export default class CameraPreviewReporter implements Reporter {
  readonly #counts = new PreviewCounts();
  #outputDir: string | undefined;

  onBegin(config: FullConfig): void {
    this.#outputDir = config.projects[0]?.outputDir;
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    this.#counts.add(test.parent.project()?.name ?? "default", result);
  }

  async onEnd(result: FullResult): Promise<{ status: "failed" } | void> {
    const { rows } = this.#counts;
    if (!rows.length) return;
    const report = JSON.stringify({ platform: process.platform, rows });
    process.stdout.write("Camera preview counts " + report + "\n");
    let failed = rows.some(belowPreviewTarget);
    if (failed) process.stderr.write("Fewer than 75% of at least 24 first camera previews succeeded.\n");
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
