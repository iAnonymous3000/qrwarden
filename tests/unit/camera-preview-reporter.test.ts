import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FullConfig, FullResult, TestCase, TestResult } from "@playwright/test/reporter";
import { describe, expect, it, vi } from "vitest";
import CameraPreviewReporter, {
  previewAnnotation, PreviewCounts, type PreviewArm, type PreviewMetric,
} from "../browser/cameraPreviewReporter";

function metrics(arm: PreviewArm, ...keys: PreviewMetric[]) {
  return keys.map((key) => previewAnnotation(arm, key));
}

describe("camera preview evidence", () => {
  it("separates retries, controls and deliberate resumes from first-preview stalls", () => {
    const counts = new PreviewCounts();
    counts.add("webkit", {
      status: "failed",
      retry: 0,
      annotations: [
        ...metrics("browser", "starts", "firstStalls", "recoveryResumes", "repeatStalls",
          "recoveryResumes", "recovered", "starts", "intentionalResumes", "firstReady"),
        { type: "note", description: "unrelated test metadata" },
        { type: "camera-preview:browser", description: "invalid counter" },
      ],
    });
    counts.add("webkit", { retry: 1, status: "passed", annotations: metrics("browser", "starts", "firstReady") });
    counts.add("webkit", { retry: 0, status: "passed", annotations: metrics("plain", "starts", "firstStalls") });
    counts.add("ios", { retry: 0, status: "skipped", annotations: metrics("browser", "starts") });
    expect(counts.rows).toEqual([
      {
        project: "webkit", arm: "browser", retry: 0, starts: 2, firstReady: 1, firstStalls: 1,
        recoveryResumes: 2, repeatStalls: 1, recovered: 1, exhausted: 0, intentionalResumes: 1,
        failedTests: 1, skippedTests: 0,
      },
      expect.objectContaining({ project: "webkit", arm: "browser", retry: 1, starts: 1, firstReady: 1 }),
      expect.objectContaining({ project: "webkit", arm: "plain", retry: 0, starts: 1, firstStalls: 1 }),
      expect.objectContaining({ project: "ios", arm: "browser", retry: 0, starts: 1, skippedTests: 1 }),
    ]);
  });

  it.each([
    { starts: 23, firstReady: 0, fails: false },
    { starts: 24, firstReady: 18, fails: false },
    { starts: 24, firstReady: 17, fails: true },
  ])("applies the sustained regression guard to $firstReady/$starts first previews", async ({
    starts, firstReady, fails,
  }) => {
    vi.stubEnv("QRWARDEN_CAMERA_COMPARISON", undefined);
    const reporter = new CameraPreviewReporter();
    const test = { parent: { project: () => ({ name: "webkit" }) } } as TestCase;
    for (let index = 0; index < starts; index++) {
      const annotations = index < firstReady
        ? metrics("scanner", "starts", "firstReady")
        : metrics("scanner", "starts", "firstStalls", "recoveryResumes", "recovered");
      reporter.onTestEnd(test, { retry: 0, status: "passed", annotations } as TestResult);
      // Green Playwright retries cannot improve the initial rate.
      reporter.onTestEnd(test, {
        retry: 1, status: "passed", annotations: metrics("scanner", "starts", "firstReady"),
      } as TestResult);
    }
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      const result = await reporter.onEnd({ status: "passed" } as FullResult);
      expect(result).toEqual(fails ? { status: "failed" } : undefined);
      expect(stderr).toHaveBeenCalledTimes(fails ? 1 : 0);
      await expect(reporter.onEnd({ status: "interrupted" } as FullResult)).resolves.toBeUndefined();
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
  });
});

type Trial = {
  project: string;
  repeat: number;
  annotations: TestResult["annotations"];
  status: TestResult["status"];
  retry: number;
  retries?: number;
};

function matchedTrials(webkit = 0, ios = 0, control = 0): Trial[] {
  const trials: Trial[] = [];
  for (const project of ["webkit", "ios"]) {
    for (const arm of ["scanner", "worker", "plain"] as const) {
      for (let repeat = 0; repeat < 100; repeat++) {
        const stalls = arm !== "scanner" ? control : project === "webkit" ? webkit : ios;
        const annotations = repeat >= stalls
          ? metrics(arm, "starts", "firstReady")
          : arm !== "scanner" ? metrics(arm, "starts", "firstStalls")
          : metrics(arm, "starts", "firstStalls", "recoveryResumes", "recovered");
        trials.push({ project, repeat, annotations, retry: 0, status: "passed" });
      }
    }
  }
  return trials;
}

async function compare(trials: Trial[], workers = 1) {
  vi.stubEnv("QRWARDEN_CAMERA_COMPARISON", "1");
  const outputDir = await mkdtemp(join(tmpdir(), "qrwarden-preview-"));
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    const reporter = new CameraPreviewReporter();
    reporter.onBegin({ projects: [{ outputDir }], workers } as FullConfig);
    for (const { project, repeat, retries = 0, ...result } of trials) {
      reporter.onTestEnd({
        parent: { project: () => ({ name: project }) },
        repeatEachIndex: repeat, retries,
      } as TestCase, result as TestResult);
    }
    const outcome = await reporter.onEnd({ status: "passed" } as FullResult);
    const record = JSON.parse(await readFile(join(outputDir, "camera-preview.json"), "utf8"));
    return { outcome, record };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
    await rm(outputDir, { recursive: true, force: true });
  }
}

describe("serial camera comparison", () => {
  it.each([
    { webkit: 12, ios: 6, control: 25, fails: false },
    { webkit: 13, ios: 0, control: 0, fails: true },
    { webkit: 0, ios: 13, control: 0, fails: true },
    { webkit: 9, ios: 10, control: 0, fails: true },
    { webkit: 0, ios: 0, control: 26, fails: true },
  ])("checks $webkit and $ios recovered starts separately from $control control stalls", async ({
    webkit, ios, control, fails,
  }) => {
    const { record, outcome } = await compare(matchedTrials(webkit, ios, control));
    expect(outcome).toEqual(fails ? { status: "failed" } : undefined);
    expect(record.comparison).toEqual({
      workers: 1, repeats: 100, expected: 600, completed: 600, rejected: 0,
      scannerFirstStalls: webkit + ios, failAt: { perProject: 13, combined: 19 },
    });
    expect(record.failures).toHaveLength(fails ? 1 : 0);
  });

  it("counts two recovery attempts as one stalled start", async () => {
    const trials = matchedTrials();
    trials[0]!.annotations = metrics("scanner", "starts", "firstStalls", "recoveryResumes",
      "repeatStalls", "recoveryResumes", "recovered");
    const { record, outcome } = await compare(trials);
    expect(outcome).toBeUndefined();
    expect(record.comparison.scannerFirstStalls).toBe(1);
    expect(record.rows[0]).toMatchObject({ recoveryResumes: 2, recovered: 1, repeatStalls: 1 });
  });

  it.each([
    { repeat: 1 }, { repeat: 100 }, { project: "other" }, { retry: 1 }, { retries: 1 },
    { status: "skipped" }, { status: "failed" }, { annotations: [] },
    { annotations: metrics("scanner", "starts", "firstStalls", "exhausted") },
    { annotations: metrics("scanner", "starts", "firstReady", "starts", "firstReady") },
    { annotations: metrics("scanner", "starts", "firstStalls", "recovered") },
    { annotations: [...metrics("scanner", "starts", "firstReady"), ...metrics("worker", "starts", "firstReady")] },
  ] satisfies Partial<Trial>[])("rejects incomplete or duplicated evidence %j", async (change) => {
    const trials = matchedTrials();
    Object.assign(trials[0]!, change);
    const { outcome, record } = await compare(trials);
    expect(outcome).toEqual({ status: "failed" });
    expect(record.comparison).toMatchObject({ completed: 599, rejected: 1 });
  });

  it("rejects an empty, truncated or parallel run", async () => {
    for (const result of [await compare([]), await compare(matchedTrials().slice(1)), await compare(matchedTrials(), 2)]) {
      expect(result.outcome).toEqual({ status: "failed" });
    }
  });
});
