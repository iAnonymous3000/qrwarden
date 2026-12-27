import { lstat, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { ordinaryArtifactNames } from "./generate-archive-manifest.mjs";
import { releaseCandidateNames } from "./assemble-release-candidate.mjs";
import { readDistFiles, readRegularFile, verifyDistArchive } from "./dist-archive.mjs";
import {
  assertCommit,
  assertReleaseVersion,
  isReleaseCommand,
  optionsFromArgs,
  parseHashManifest,
  renderHashManifest,
  sha256,
} from "./release-contract.mjs";

function assertSeparate(first, second, output) {
  const values = [first, second, output].map((value) => path.resolve(value));
  if (new Set(values).size !== values.length) throw new Error("candidate and approved directories must be distinct");
  for (const parent of values) {
    for (const child of values) {
      if (parent !== child && child.startsWith(`${parent}${path.sep}`)) {
        throw new Error("candidate and approved directories must not contain one another");
      }
    }
  }
}

async function assertAbsent(target) {
  try {
    await lstat(target);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  throw new Error(`approved output already exists: ${target}`);
}

async function verifyCandidate(directory, version, commit) {
  if (!(await lstat(directory)).isDirectory()) throw new Error("candidate requires a real directory");
  const files = await readdir(directory, { withFileTypes: true });
  const actual = files.map(({ name }) => name).sort();
  const expected = releaseCandidateNames(version);
  if (!files.every((file) => file.isFile()) || actual.join("\0") !== expected.join("\0")) {
    throw new Error(`candidate file set differs from locked contract: ${actual.join(", ")}`);
  }

  // Check, compare and approve one snapshot. In particular, never reopen the
  // distribution by pathname after tying its contents to the tested digest.
  const contents = await readDistFiles(directory, version);
  verifyDistArchive(contents, version);
  for (const name of expected) {
    if (!contents.has(name)) contents.set(name, await readRegularFile(path.join(directory, name)));
  }
  const archiveName = `qrwarden-${version}-archive.sha256`;
  const regenerated = renderHashManifest(ordinaryArtifactNames(version).map((name) => ({
    name, digest: sha256(contents.get(name)),
  })));
  if (!contents.get(archiveName).equals(Buffer.from(regenerated, "utf8"))) {
    throw new Error("archive manifest does not authenticate the exact unsigned base set");
  }
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  await verifyCandidateIdentity({
    version, commit,
    readText: (name) => decoder.decode(contents.get(name)),
  });
  return contents;
}

// Both independent builds and downloaded signed sets must describe the same
// release. The caller supplies the exact candidate bytes, never a live build.
export async function verifyCandidateIdentity({ version, commit, readText }) {
  const distEntries = parseHashManifest(
    await readText(`qrwarden-${version}-dist-files.sha256`),
    "dist",
  );
  const distNames = new Set(distEntries.map(({ name }) => name));
  if (!distNames.has("dist/index.html") || !distNames.has("dist/_headers")) {
    throw new Error("dist manifest lacks the canonical document or deployment headers");
  }
  const sbom = JSON.parse(await readText(`qrwarden-${version}-sbom.cdx.json`));
  if (sbom?.bomFormat !== "CycloneDX" || sbom.specVersion !== "1.6" || sbom.metadata?.component?.version !== version) {
    throw new Error("SBOM identity differs from the release candidate");
  }
  const licenses = await readText(`qrwarden-${version}-licenses.txt`);
  if (!licenses.startsWith(`QRWARDEN-LICENSE-REPORT-1\nrelease: v${version}\ncommit: ${commit}\n`)) {
    throw new Error("license report identity differs from the release candidate");
  }
  const changelog = await readText(`qrwarden-${version}-changelog.md`);
  if (!changelog.startsWith(`## [${version}] - `)) throw new Error("version changelog identity mismatch");
}

export async function compareReleaseCandidates({ first, second, output, version, commit, testedDigest }) {
  assertReleaseVersion(version);
  assertCommit(commit);
  if (typeof testedDigest !== "string" || !/^[a-f0-9]{64}$/u.test(testedDigest)) {
    throw new Error("browser-tested distribution digest is required");
  }
  assertSeparate(first, second, output);
  await assertAbsent(output);
  const [firstFiles, secondFiles] = await Promise.all([
    verifyCandidate(first, version, commit),
    verifyCandidate(second, version, commit),
  ]);
  for (const name of releaseCandidateNames(version)) {
    const left = firstFiles.get(name);
    const right = secondFiles.get(name);
    if (!left.equals(right)) throw new Error(`independent release candidates differ: ${name}`);
    if (name === `qrwarden-${version}-dist-files.sha256` && sha256(left) !== testedDigest) {
      throw new Error("release candidates differ from the browser-tested distribution");
    }
  }

  const temporary = `${output}.tmp-${process.pid}`;
  await rm(temporary, { recursive: true, force: true });
  await mkdir(temporary, { recursive: true, mode: 0o755 });
  try {
    for (const name of releaseCandidateNames(version)) {
      await writeFile(path.join(temporary, name), firstFiles.get(name), { flag: "wx", mode: 0o644 });
    }
    await rename(temporary, output);
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
  return releaseCandidateNames(version);
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const options = optionsFromArgs(
    process.argv.slice(2),
    new Set(["--first", "--second", "--output", "--version", "--commit", "--tested-digest"]),
  );
  for (const required of ["--first", "--second", "--output", "--version", "--commit", "--tested-digest"]) {
    if (options[required] === undefined) throw new Error(`missing required option: ${required}`);
  }
  const names = await compareReleaseCandidates({
    first: path.resolve(root, options["--first"]),
    second: path.resolve(root, options["--second"]),
    output: path.resolve(root, options["--output"]),
    version: options["--version"],
    commit: options["--commit"],
    testedDigest: options["--tested-digest"],
  });
  process.stdout.write(`approved ${names.length} byte-identical unsigned release files\n`);
}

if (isReleaseCommand(import.meta)) await main();
