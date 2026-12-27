import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { assembleReleaseCandidate } from "../../scripts/release/assemble-release-candidate.mjs";
import { readDistFiles, verifyDistArchive } from "../../scripts/release/dist-archive.mjs";
import { locateArchiveTools, normalizedTarArguments } from "../../scripts/release/generate-archives.mjs";
import { renderHashManifest, sha256 } from "../../scripts/release/release-contract.mjs";
import { checksumHeader, distRoot, epoch, gzipTar, standardFiles, tarFixture } from "./dist-fixture";

const version = "0.1.0";
const archiveName = `${distRoot}.tar.gz`;
const manifestName = `${distRoot}-files.sha256`;
const directories: string[] = [];

async function temporary() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "qrwarden-dist-archive-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function manifestFor(files: Record<string, string | Buffer | null>) {
  return Buffer.from(renderHashManifest(Object.entries(files).flatMap(([name, bytes]) =>
    bytes === null ? [] : [{ name, digest: sha256(Buffer.from(bytes)) }],
  ), "dist"));
}

function pair(archive: Buffer, manifest = manifestFor(standardFiles)) {
  return new Map([[archiveName, archive], [manifestName, manifest]]);
}

// Directory traversal order differs from sorting the complete path when a
// sibling shares a prefix with a directory. Include hidden, empty, aligned,
// cross-block and binary files in the same archive.
const contents = {
  ".well-known/": null,
  ".well-known/security.txt": "",
  "_headers": "headers\n",
  "assets/": null,
  "assets/app.js": Buffer.alloc(512, 0x77),
  "assets/reader.wasm": Buffer.alloc(513, 0xff),
  "assets.txt": "other\n",
  "index.html": "index\n",
};

describe("distribution archive readback", () => {
  it("stops assembly before the outer manifest if the archived distribution is stale", async () => {
    const root = await temporary();
    const scripts = path.join(root, "scripts/release");
    const outputDirectory = path.join(root, "release-output");
    await mkdir(scripts, { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ version }));
    await writeFile(path.join(root, manifestName), manifestFor(standardFiles));
    await writeFile(path.join(root, archiveName), gzipTar(tarFixture({ ...standardFiles, "index.html": "stale\n" })));
    // Run the real coordinator with fixture producers and no Git or build steps.
    for (const name of ["version-changelog", "dist-files-manifest", "sbom", "license-report"]) {
      await writeFile(path.join(scripts, `generate-${name}.mjs`), "");
    }
    await writeFile(path.join(scripts, "generate-archives.mjs"), `
      import { copyFile, mkdir } from "node:fs/promises";
      await mkdir("release-output");
      await copyFile("${manifestName}", "release-output/${manifestName}");
      await copyFile("${archiveName}", "release-output/${archiveName}");
    `);
    await writeFile(path.join(scripts, "generate-archive-manifest.mjs"), 'throw new Error("unexpected outer manifest");');
    const mask = vi.spyOn(process, "umask").mockReturnValue(0o22);
    try {
      await expect(assembleReleaseCandidate({
        root, version, epoch, commit: "a".repeat(40), outputDirectory,
      })).rejects.toThrow("distribution archive bytes do not match");
    } finally {
      mask.mockRestore();
    }
  });

  it("accepts a normalized example that the system tar reader recognizes", () => {
    const archive = gzipTar(tarFixture(contents));
    verifyDistArchive(pair(archive, manifestFor(contents)), version, epoch);
    const listing = execFileSync("tar", ["-tzf", "-"], { input: archive, encoding: "utf8" });
    expect(listing.trimEnd().split("\n")).toEqual(["", ...Object.keys(contents)].map((name) => `${distRoot}/${name}`));
  });

  // Both ordinary CI and the release image run this round trip with GNU
  // tools. macOS provides BSD tar and can opt in with the documented tools.
  it.runIf(process.platform === "linux" || process.env.QRWARDEN_GNU_TAR !== undefined)(
    "verifies actual GNU tar and gzip output with the production arguments", async () => {
      const cwd = await temporary();
      const { tar, gzip } = locateArchiveTools();
      await mkdir(path.join(cwd, distRoot));
      for (const [name, bytes] of Object.entries(contents).reverse()) {
        if (bytes === null) continue;
        const file = path.join(cwd, distRoot, name);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, bytes);
      }
      const env = { ...process.env, TZ: "UTC", LC_ALL: "C", LANG: "C" };
      const raw = execFileSync(tar.command, normalizedTarArguments(distRoot, epoch, { distribution: true }), { cwd, env });
      const archive = execFileSync(gzip.command, ["-n", "-9"], { input: raw, env });
      await writeFile(path.join(cwd, archiveName), archive);
      await writeFile(path.join(cwd, manifestName), manifestFor(contents));
      verifyDistArchive(await readDistFiles(cwd, version), version, epoch);
    },
  );

  it.each([
    ["an extra directory", { ...standardFiles, "empty/": null }],
    ["a missing file", { _headers: "headers\n" }],
    ["reordered files", { "index.html": "index\n", _headers: "headers\n" }],
    ["different bytes", { ...standardFiles, _headers: "headers!" }],
  ] as const)("rejects %s with a matching gzip checksum", (_label, files) => {
    expect(() => verifyDistArchive(pair(gzipTar(tarFixture(files))), version)).toThrow();
  });

  it.each([
    ["symlink", 156, "2"], ["hard link", 156, "1"], ["device", 156, "3"], ["FIFO", 156, "6"],
    ["PAX override", 156, "x"], ["global PAX override", 156, "g"], ["GNU long name", 156, "L"],
    ["GNU sparse file", 156, "S"], ["traversal", 0, "../"], ["absolute path", 0, "/"],
    ["path prefix", 345, "elsewhere"], ["trailing path data", 99, "x"], ["link target", 157, "x"],
    ["different root", 9, "9"], ["named owner", 265, "root"], ["nonzero UID", 114, "1"],
    ["nonzero GID", 122, "1"], ["special mode", 100, "0004644"], ["timestamp drift", 136, "00000000000"],
    ["large size", 124, "77777777777"], ["invalid octal", 124, "8"], ["padding data", 511, "a"],
    ["nonzero device major", 335, "1"], ["nonzero device minor", 343, "1"],
  ] as const)("refuses a validly checksummed header containing %s", (_label, offset, replacement) => {
    const tar = tarFixture();
    const header = tar.subarray(512, 1024);
    header.write(replacement, offset);
    checksumHeader(header);
    expect(() => verifyDistArchive(pair(gzipTar(tar)), version)).toThrow();
  });

  it("accepts GNU tar 1.34 and 1.35 device field conventions but rejects a mixture", () => {
    const tar = tarFixture();
    const check = () => verifyDistArchive(pair(gzipTar(tar)), version);
    check();
    for (const index of [0, 512, 1536]) {
      const header = tar.subarray(index, index + 512);
      header.fill(0, 329, 345);
      checksumHeader(header);
      if (index !== 1536) expect(check).toThrow("header mismatch");
    }
    check();
  });

  it("rejects duplicated entries, even when the expected files are also present", () => {
    const tar = tarFixture();
    tar.copy(tar, 2560, 512, 1536);
    expect(() => verifyDistArchive(pair(gzipTar(tar)), version)).toThrow("unexpected distribution archive entries");
  });

  it.each([148, 1040, 2570, 10239])("rejects invalid checksum or hidden padding at byte %d", (offset) => {
    const tar = tarFixture();
    tar[offset] = 42;
    expect(() => verifyDistArchive(pair(gzipTar(tar)), version)).toThrow();
  });

  it("requires exactly one complete archive with normalized mtime and blocking", () => {
    const tar = tarFixture();
    const archive = gzipTar(tar);
    expect(() => verifyDistArchive(pair(archive), version, epoch + 1)).toThrow("header mismatch");
    for (const malformed of [
      archive.subarray(0, -1), Buffer.concat([archive, Buffer.alloc(1)]),
      Buffer.concat([archive, gzipTar(Buffer.alloc(0))]), gzipTar(tar.subarray(0, 3584)),
      gzipTar(Buffer.concat([tar, Buffer.alloc(10240)])),
    ]) {
      expect(() => verifyDistArchive(pair(malformed), version)).toThrow();
    }
    for (const offset of [3, 4, 8, archive.length - 8, archive.length - 4]) {
      const changed = Buffer.from(archive);
      changed[offset] = changed[offset]! ^ 1;
      expect(() => verifyDistArchive(pair(changed), version)).toThrow();
    }
  });

  it("rejects file/directory collisions, long names and non-ASCII names", () => {
    for (const files of [{ file: "x", "file/child": "x" }, { ["x".repeat(100)]: "x" }, { "café.js": "x" }]) {
      const manifest = manifestFor(files);
      expect(() => verifyDistArchive(pair(gzipTar(tarFixture()), manifest), version)).toThrow(/directory|ustar/u);
    }
  });

  it("limits inflation before processing any headers", () => {
    const oversized = gzipTar(Buffer.alloc(16 * 1024 * 1024 + 1));
    expect(oversized.length).toBeLessThan(20_000);
    expect(() => verifyDistArchive(pair(oversized), version)).toThrow(
      expect.objectContaining({ code: "ERR_BUFFER_TOO_LARGE" }),
    );
  });

  it("bounds both input files and does not follow links", async () => {
    const directory = await temporary();
    const archive = path.join(directory, archiveName);
    const manifest = path.join(directory, manifestName);
    await writeFile(archive, gzipTar(tarFixture()));
    await writeFile(manifest, manifestFor(standardFiles));
    verifyDistArchive(await readDistFiles(directory, version), version);
    await truncate(archive, 16 * 1024 * 1024 + 1);
    await expect(readDistFiles(directory, version)).rejects.toThrow("oversized");
    await writeFile(archive, gzipTar(tarFixture()));
    await truncate(manifest, 64 * 1024 + 1);
    await expect(readDistFiles(directory, version)).rejects.toThrow("oversized");
    await rm(manifest);
    await symlink(archive, manifest);
    await expect(readDistFiles(directory, version)).rejects.toThrow();
  });
});
