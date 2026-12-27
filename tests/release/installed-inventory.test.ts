import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, "../..");

// A fixture cannot detect changes in the generator's root reference or a
// stale native package override. Exercise the actual installed graph too.
it("builds both inventories from the lockfile and installed dependencies", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "qrwarden-inventory-"));
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const sbom = path.join(dir, "components.json");
  const licenses = path.join(dir, "licenses.txt");
  const options = { cwd: root, env: { ...process.env, npm_config_offline: "true" } };
  try {
    await run(process.execPath, [
      "scripts/release/generate-sbom.mjs", "--commit", commit,
      "--epoch", "1700000000", "--output", sbom,
    ], options);
    await run(process.execPath, [
      "scripts/release/generate-license-report.mjs", "--commit", commit, "--output", licenses,
    ], options);
    const bom = JSON.parse(await readFile(sbom, "utf8")) as {
      metadata: { component: { purl: string } };
      components: { purl: string }[];
      dependencies: { ref: string; dependsOn: string[] }[];
    };
    const application = bom.metadata.component.purl;
    const graph = new Map(bom.dependencies.map(({ ref, dependsOn }) => [ref, dependsOn]));
    const inventory = new Set([application, ...bom.components.map(({ purl }) => purl)]);
    expect(graph.size).toBe(bom.dependencies.length);
    expect(new Set(graph.keys())).toEqual(inventory);
    expect(graph.get(application)).toContain("pkg:npm/zxing-wasm@3.1.9");
    const reachable = new Set([application]);
    for (const id of reachable) {
      for (const child of graph.get(id) ?? []) reachable.add(child);
    }
    expect(reachable).toEqual(inventory);

    // The lock covers all platforms. The license list covers this install.
    const licenseFile = await readFile(licenses, "utf8");
    const report = licenseFile.split("\nLICENSE-TEXTS")[0]!;
    const installed = new Set([...report.matchAll(/^purl: (.+)$/gm)].map((match) => match[1]!));
    expect(report).toContain("dependency-count: " + installed.size + "\n");
    const reader = report.split("\n\n").find((entry) => entry.includes("purl: pkg:npm/zxing-wasm@3.1.9\n"));
    expect(reader).toMatch(/notice-sha256: [0-9a-f]{64}/);
    expect(licenseFile).toContain(await readFile(path.join(root, "release", "reader-NOTICE.txt"), "utf8"));
    expect([...installed].filter((id) => !inventory.has(id))).toEqual([]);
    expect(graph.get(application)?.filter((id) => !installed.has(id))).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);
