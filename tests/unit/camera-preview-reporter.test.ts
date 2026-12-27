import type { FullResult, TestCase, TestResult } from "@playwright/test/reporter";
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
