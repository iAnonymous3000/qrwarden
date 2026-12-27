import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
export const samplePeriodMs = 100;

// Numeric columns only. Sum the browser launched by this test and its
// descendants. Neither the process table nor any PID goes into evidence.
async function browserRssKiB(root: number): Promise<number | null> {
  if (process.platform !== "darwin" && process.platform !== "linux") return null;
  try {
    const { stdout } = await run("ps", ["-A", "-o", "pid=,ppid=,rss="], {
      timeout: 1_500, maxBuffer: 2 * 1024 * 1024,
    });
    const rows = stdout.trim().split("\n").map((line) => {
      const [pid, parent, rss] = line.trim().split(/\s+/u).map(Number);
      return { pid: pid!, parent: parent!, rss: rss! };
    });
    if (!rows.some(({ pid }) => pid === root)) return null;
    const tree = new Set([root]);
    let previous = 0;
    while (tree.size > previous) {
      previous = tree.size;
      for (const { pid, parent } of rows) if (tree.has(parent)) tree.add(pid);
    }
    const total = rows.reduce((sum, { pid, rss }) => sum + (tree.has(pid) ? rss : 0), 0);
    return Number.isSafeInteger(total) && total > 0 ? total : null;
  } catch {
    // Some sandboxes and systems do not expose process statistics.
    return null;
  }
}

export async function sampleMemory<T>(pid: number, operation: () => Promise<T>) {
  const baselineKiB = await browserRssKiB(pid);
  let peakKiB: number | null = null;
  let samples = 0;
  let pending: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (baselineKiB === null || pending) return;
    pending = browserRssKiB(pid).then((value) => {
      if (value !== null) {
        samples++;
        peakKiB = Math.max(peakKiB ?? 0, value);
      }
      pending = undefined;
    });
  }, samplePeriodMs);
  try {
    const result = await operation();
    clearInterval(timer);
    await pending;
    return { result, rss: { baselineKiB, peakKiB, samples } };
  } finally {
    clearInterval(timer);
  }
}
