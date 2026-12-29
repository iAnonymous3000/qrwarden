import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FullConfig, FullResult, Suite, TestCase, TestResult } from "@playwright/test/reporter";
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

function smokeTrials(project: string, stalls: number) {
  return Array.from({ length: 5 }, (_, index) => {
    const annotations = metrics("browser", "starts");
    const finish = (start: number) => annotations.push(...(start < stalls
      ? metrics("browser", "firstStalls", "recoveryResumes", "recovered")
      : metrics("browser", "firstReady")));
    finish(index);
    if (index === 4) {
      annotations.push(...metrics("browser", "starts", "intentionalResumes"));
      finish(5);
    }
    return { project, id: String(index), annotations, retry: 0, status: "passed" as TestResult["status"] };
  });
}

async function runSmoke(
  trials: ReturnType<typeof smokeTrials>,
  selected = ["webkit"],
  options: { corpus?: string[] | null; ci?: boolean; sharded?: boolean } = {},
) {
  vi.stubEnv("QRWARDEN_CAMERA_COMPARISON", undefined);
  vi.stubEnv("BROWSER_SHARD", options.ci === false ? undefined : "2");
  const reporter = new CameraPreviewReporter();
  const test = (project: string, id: string, file = "stream.spec.ts") => ({
    parent: { project: () => ({ name: project }) }, id, location: { file: "/tests/browser/" + file },
  } as TestCase);
  let profiles = options.corpus ?? ["webkit", "ios"];
  const suite = { allTests: () => [
    ...profiles.map((project) => test(project, "0")), test("chromium", "0"), test("ios", "0", "other.spec.ts"),
  ] } as Suite;
  const config = {
    projects: [{ outputDir: "" }], workers: 2, shard: options.sharded === false ? null : { current: 2, total: 4 },
  } as FullConfig;
  if (options.corpus !== null) await reporter.preprocess({ config, suite });
  profiles = selected;
  reporter.onBegin(config, suite);
  for (const { project, id, annotations, retry, status } of trials) {
    reporter.onTestEnd(test(project, id), { status, annotations, retry } as TestResult);
  }
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    const outcome = await reporter.onEnd({ status: "passed" } as FullResult);
    return { outcome, failures: stderr.mock.calls.map(([message]) => String(message)) };
  } finally {
    stdout.mockRestore();
    stderr.mockRestore();
  }
}

describe("ordinary Linux browser shards", () => {
  it.each([
    { webkit: 4, ios: 4, failing: "" },
    { webkit: 5, ios: 0, failing: "webkit" },
    { webkit: 0, ios: 6, failing: "ios" },
  ])("checks each six-start sample independently with $webkit and $ios recovered stalls", async ({
    webkit, ios, failing,
  }) => {
    const trials = [...smokeTrials("webkit", webkit), ...smokeTrials("ios", ios)];
    const retries = smokeTrials("webkit", 0).map((trial) => ({ ...trial, retry: 1 }));
    const { outcome, failures } = await runSmoke([...trials, ...retries], ["webkit", "ios"]);
    expect(outcome).toEqual(failing ? { status: "failed" } : undefined);
    expect(failures).toEqual(failing ? [expect.stringContaining("five of six " + failing)] : []);
  });

  it("requires evidence only for profiles assigned to this shard", async () => {
    expect((await runSmoke([], [])).outcome).toBeUndefined();
    expect((await runSmoke(smokeTrials("webkit", 0))).outcome).toBeUndefined();
    expect((await runSmoke([], ["ios"])).outcome).toEqual({ status: "failed" });
  });

  it.each([["webkit", "ios"], ["ios", "webkit"]])(
    "detects a missing %s file before sharding even if %s has complete evidence", async (missing, present) => {
      const { outcome, failures } = await runSmoke(smokeTrials(present, 0), [present], { corpus: [present] });
      expect(outcome).toEqual({ status: "failed" });
      expect(failures).toEqual([expect.stringContaining(missing + " stream.spec.ts tests before sharding")]);
    },
  );

  it("rejects an absent file or missing hook even on a shard without preview annotations", async () => {
    for (const corpus of [[], null]) {
      const { outcome, failures } = await runSmoke([], [], { corpus });
      expect(outcome).toEqual({ status: "failed" });
      expect(failures).toHaveLength(2);
    }
  });

  it("leaves local and unsharded selections alone", async () => {
    for (const options of [{ ci: false }, { sharded: false }]) {
      const { outcome } = await runSmoke([], ["webkit"], { ...options, corpus: ["webkit"] });
      expect(outcome).toBeUndefined();
    }
  });

  it.each([
    { id: "1" }, { retry: 1 }, { status: "skipped" }, { annotations: [] },
    { annotations: metrics("browser", "starts", "firstStalls", "recovered") },
    { annotations: metrics("browser", "starts", "firstStalls", "exhausted") },
    { annotations: metrics("browser", "starts", "firstReady", "starts", "firstReady") },
  ])("rejects incomplete evidence %j", async (change) => {
    const trials = smokeTrials("webkit", 0);
    Object.assign(trials[0]!, change);
    const { outcome, failures } = await runSmoke(trials);
    expect(outcome).toEqual({ status: "failed" });
    expect(failures).toEqual([expect.stringContaining("six complete webkit")]);
  });
});

type Trial = {
  project: string;
  repeat: number;
  annotations: TestResult["annotations"];
  status: TestResult["status"];
  retry: number;
  retries?: number;
  parallelIndex?: number;
  startTime?: Date;
  duration?: number;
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

async function compare(trials: Trial[], workers = 1, mode: 1 | 2 = 1) {
  vi.stubEnv("QRWARDEN_CAMERA_COMPARISON", String(mode));
  vi.stubEnv("BROWSER_SHARD", "4");
  const outputDir = await mkdtemp(join(tmpdir(), "qrwarden-preview-"));
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    const reporter = new CameraPreviewReporter();
    const config = { projects: [{ outputDir }], workers, shard: { current: 4, total: 4 } } as FullConfig;
    const suite = { allTests: (): TestCase[] => [] } as Suite;
    await reporter.preprocess({ config, suite });
    reporter.onBegin(config, suite);
    for (const [index, { project, repeat, retries = 0, ...result }] of trials.entries()) {
      reporter.onTestEnd({
        parent: { project: () => ({ name: project }) },
        repeatEachIndex: repeat, retries,
      } as TestCase, {
        startTime: new Date(Math.floor(index / workers) * 200), duration: 100, parallelIndex: index % workers, ...result,
      } as TestResult);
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

describe("two-worker camera comparison", () => {
  it.each([
    { webkit: 25, ios: 18, control: 25, fails: false },
    { webkit: 26, ios: 0, control: 0, fails: true },
    { webkit: 0, ios: 26, control: 0, fails: true },
    { webkit: 22, ios: 22, control: 0, fails: true },
    { webkit: 0, ios: 0, control: 26, fails: true },
  ])("isolates $webkit and $ios recovered starts from $control control stalls", async ({
    webkit, ios, control, fails,
  }) => {
    const { record, outcome } = await compare(matchedTrials(webkit, ios, control), 2, 2);
    expect(outcome).toEqual(fails ? { status: "failed" } : undefined);
    expect(record.comparison).toEqual({
      workers: 2, repeats: 100, expected: 600, completed: 600, rejected: 0,
      scannerFirstStalls: webkit + ios, failAt: { perProject: 26, combined: 44 },
      concurrency: ["webkit", "ios"].map((project) => ({
        project, workerStarts: [150, 150], overlappingScannerTrials: 100,
      })),
    });
    expect(record.failures).toHaveLength(fails ? 1 : 0);
  });

  it("requires concurrent work in each profile, even when both worker slots run", async () => {
    const trials = matchedTrials();
    // Adjacent half-open intervals only touch. Move the first five pairs
    // apart, leaving 90 scanner tests with another worker active.
    for (let index = 1; index < 10; index += 2) trials[index]!.startTime = new Date(index * 100);
    const { outcome, record } = await compare(trials, 2, 2);
    expect(outcome).toBeUndefined();
    expect(record.comparison.concurrency[0].overlappingScannerTrials).toBe(90);
    trials[11]!.startTime = new Date(1_100);
    const separated = await compare(trials, 2, 2);
    expect(separated.outcome).toEqual({ status: "failed" });
    expect(separated.record.failures).toEqual([expect.stringContaining("webkit scanner trials")]);
  });

  it("rejects a serial execution, an absent worker or incomplete trial evidence", async () => {
    const trials = matchedTrials();
    expect((await compare(trials, 1, 2)).outcome).toEqual({ status: "failed" });
    const serial = trials.map((trial) => ({ ...trial, parallelIndex: 0 }));
    expect((await compare(serial, 2, 2)).outcome).toEqual({ status: "failed" });
    for (const change of [
      { repeat: 1 }, { retry: 1 }, { duration: 0 }, { startTime: new Date(NaN) }, { parallelIndex: 2 },
    ]) {
      const modified = [{ ...trials[0]!, ...change }, ...trials.slice(1)];
      const { outcome, record } = await compare(modified, 2, 2);
      expect(outcome).toEqual({ status: "failed" });
      expect(record.comparison).toMatchObject({ completed: 599, rejected: 1 });
    }
  });

  it("rejects an invalid comparison opt-in", () => {
    vi.stubEnv("QRWARDEN_CAMERA_COMPARISON", "3");
    expect(() => new CameraPreviewReporter()).toThrow("QRWARDEN_CAMERA_COMPARISON");
  });
});
