import { execFile } from "node:child_process";
import { constants as fs } from "node:fs";
import { access, lstat, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { releaseCandidateNames } from "./assemble-release-candidate.mjs";
import { verifyCandidateIdentity } from "./compare-release-candidates.mjs";
import { readDistFiles, readRegularFile, verifyDistArchive } from "./dist-archive.mjs";
import { ordinaryArtifactNames } from "./generate-archive-manifest.mjs";
import { assertCommit, isReleaseCommand, parseHashManifest, renderHashManifest, sha256 } from "./release-contract.mjs";
import { checkKeyFile, KEY_FILE } from "./release-identity.mjs";

const execFileAsync = promisify(execFile);

// SIGNING.md signs the source archive, the dist archive, the dist-files
// manifest, and the archive manifest. Everything else in the candidate is
// covered transitively by one of those manifests.
export function signedArtifactNames(version) {
  const base = `qrwarden-${version}`;
  return [
    `${base}-source.tar.gz`,
    `${base}-dist.tar.gz`,
    `${base}-dist-files.sha256`,
    `${base}-archive.sha256`,
  ];
}

export const TRUSTED_COMMENT =
  /^QRWarden v(?<version>\d+\.\d+\.\d+) commit (?<commit>[0-9a-f]{40}) file (?<file>[A-Za-z0-9._-]+) sha256 (?<digest>[0-9a-f]{64})$/u;

export const UNTRUSTED_COMMENT = "QRWarden release signature";

/**
 * A minisign signature file is four lines: an untrusted comment, the artifact
 * signature, a trusted comment, and a global signature that covers the
 * artifact signature and the trusted comment together. Only the trusted
 * comment is cryptographically bound, so it is the only comment whose contents
 * may be believed after verification succeeds.
 */
export function parseSignature(text, label) {
  const errors = [];
  const lines = text.slice(0, -1).split("\n");
  if (!text.endsWith("\n") || lines.length !== 4 || lines.some((line) => !line || line.includes("\r"))) {
    errors.push(`${label}: expected exactly four lines, each nonempty and LF-terminated`);
    return { errors, trusted: null };
  }
  const [untrusted, , trusted] = lines;
  if (untrusted !== `untrusted comment: ${UNTRUSTED_COMMENT}`) {
    errors.push(`${label}: untrusted comment must be exactly "${UNTRUSTED_COMMENT}"`);
  }
  if (!trusted.startsWith("trusted comment: ")) {
    errors.push(`${label}: missing trusted comment`);
    return { errors, trusted: null };
  }
  const value = trusted.slice("trusted comment: ".length);
  const match = TRUSTED_COMMENT.exec(value);
  if (match === null) {
    errors.push(`${label}: trusted comment does not match the signature contract`);
    return { errors, trusted: null };
  }
  return { errors, trusted: match.groups };
}

async function locateMinisign() {
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!path.isAbsolute(directory)) continue;
    try {
      const command = await realpath(path.join(directory, "minisign"));
      if (!(await lstat(command)).isFile()) continue;
      await access(command, fs.X_OK);
      return command;
    } catch (error) {
      if (!["ENOENT", "ENOTDIR", "EACCES"].includes(error.code)) throw error;
    }
  }
  throw new Error("minisign is not available on PATH. Follow SIGNING.md.");
}

export async function verifiedMinisign() {
  const command = await locateMinisign();
  const expected = process.env.QRWARDEN_MINISIGN_SHA256;
  if (!/^[0-9a-f]{64}$/.test(expected ?? "")) {
    throw new Error("set QRWARDEN_MINISIGN_SHA256 to the independently verified executable digest from SIGNING.md");
  }
  const run = async (args) => {
    // A version string is not evidence of provenance. Check the resolved
    // executable against the operator's independent pin before every use.
    if (sha256(await readRegularFile(command)) !== expected) {
      throw new Error("minisign executable differs from QRWARDEN_MINISIGN_SHA256");
    }
    const { stdout, stderr } = await execFileAsync(command, args, { timeout: 30_000, maxBuffer: 65_536 });
    if (stderr !== "") throw new Error("unexpected minisign diagnostic");
    return stdout;
  };
  // Upstream 0.12 src/minisign.c prints VERSION_STRING from src/minisign.h.
  if (await run(["-v"]) !== "minisign 0.12\n") throw new Error("expected exactly minisign 0.12");
  return run;
}

// Minisign -P takes just the Base64 line. The reviewed .pub file used by
// -p includes an untrusted comment above that line.
export function bareMinisignKey(publicKey) {
  const line = publicKey
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "" && !entry.startsWith("untrusted comment:"))
    .at(-1);
  return line ?? publicKey.trim();
}

async function readSet(directory, version) {
  const signatures = signedArtifactNames(version).map((name) => `${name}.minisig`);
  const expected = new Set([...releaseCandidateNames(version), ...signatures]);
  const errors = [];
  const digests = new Map();
  const text = new Map();
  if (!(await lstat(directory)).isDirectory()) {
    throw new Error("signed set requires a directory and forbids a symbolic link");
  }

  // Reject all extra entries, including empty directories. Enumerate the
  // flat set before opening anything and only open contract-owned names.
  const entries = await readdir(directory, { withFileTypes: true });
  const present = new Set(entries.map(({ name }) => name));
  for (const name of expected) {
    if (present.has(name)) continue;
    errors.push(name.endsWith(".minisig") ? `missing signature: ${name}` : `missing release artifact: ${name}`);
  }
  for (const entry of entries) {
    const name = JSON.stringify(entry.name);
    if (!expected.has(entry.name)) {
      errors.push(entry.name.endsWith(".minisig")
        ? `unexpected signature not in the signed set: ${name}`
        : `unexpected release entry: ${name}`);
    }
    if (!entry.isFile()) errors.push(`signed set requires regular files: ${name}`);
  }
  if (errors.length) return { errors };
  const dist = await readDistFiles(directory, version);
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const name of expected) {
    const bytes = dist.get(name) ?? await readRegularFile(path.join(directory, name));
    digests.set(name, sha256(bytes));
    if (!name.endsWith(".tar.gz")) text.set(name, decoder.decode(bytes));
  }
  return { errors, digests, text, dist };
}

function checkArchiveManifest(version, { text, digests }) {
  const label = `qrwarden-${version}-archive.sha256`;
  const entries = ordinaryArtifactNames(version).map((name) => ({ name, digest: digests.get(name) }));
  // Regenerate the exact bytes using the same six inputs as the unsigned
  // candidate. Never open a path taken from a downloaded manifest.
  const manifest = text.get(label);
  if (manifest === renderHashManifest(entries)) return [];
  const errors = [];
  const listed = new Map(parseHashManifest(manifest).map(({ name, digest }) => [name, digest]));
  for (const { name, digest } of entries) {
    if (!listed.has(name)) {
      errors.push(`${label}: does not cover required artifact ${name}`);
    } else if (listed.get(name) !== digest) {
      errors.push(`${label}: lists ${name} as ${listed.get(name)}, but its actual sha256 is ${digest}`);
    }
    listed.delete(name);
  }
  for (const name of listed.keys()) {
    errors.push(`${label}: unexpected archive entry ${JSON.stringify(name)}`);
  }
  return errors.length ? errors : [`${label}: archive manifest is not canonical`];
}

function checkSignatureComments(version, commit, { text, digests }) {
  const errors = [];
  for (const name of signedArtifactNames(version)) {
    const signature = `${name}.minisig`;
    const parsed = parseSignature(text.get(signature), signature);
    errors.push(...parsed.errors);
    const trusted = parsed.trusted;
    if (trusted === null) continue;
    for (const [field, expected] of Object.entries({ version, commit, file: name })) {
      if (trusted[field] !== expected) {
        errors.push(`${signature}: trusted comment names ${field} ${trusted[field]}, expected ${expected}`);
      }
    }
    if (trusted.digest !== digests.get(name)) {
      errors.push(`${signature}: trusted comment digest does not match the artifact's sha256`);
    }
  }
  return errors;
}

export async function verifySignedSet({ directory, version, commit, publicKey, approvedManifestSha256 }) {
  try {
    assertCommit(commit);
    if (typeof approvedManifestSha256 !== "string" || !/^[0-9a-f]{64}$/u.test(approvedManifestSha256)) {
      throw new Error("provide the independently approved archive manifest SHA-256");
    }
    const root = path.resolve(directory);
    const input = await readSet(root, version);
    if (input.errors.length) return input.errors;
    const errors = [
      ...checkSignatureComments(version, commit, input),
      ...checkArchiveManifest(version, input),
    ];
    if (errors.length) return errors;
    await verifyCandidateIdentity({ version, commit, readText: (name) => input.text.get(name) });
    verifyDistArchive(input.dist, version);
    // Even a complete set with authentic signatures can be for a different
    // build of this commit. The approval record lives outside the download.
    if (input.digests.get(`qrwarden-${version}-archive.sha256`) !== approvedManifestSha256) {
      throw new Error("archive manifest differs from the independently approved SHA-256");
    }

    const minisign = await verifiedMinisign();
    for (const name of signedArtifactNames(version)) {
      const file = path.join(root, name);
      const expected = `QRWarden v${version} commit ${commit} file ${name} sha256 ${input.digests.get(name)}`;
      try {
        // -Q returns only the authenticated comment. Require the exact
        // statement computed independently from these artifact bytes.
        const output = await minisign([
          "-V", "-Q", "-P", bareMinisignKey(publicKey), "-x", `${file}.minisig`, "-m", file,
        ]);
        if (output !== `${expected}\n`) throw new Error("unexpected authenticated comment");
      } catch (error) {
        return [`${name}.minisig: minisign verification failed: ${error.message}`];
      }
    }

    // Minisign opens files by pathname. Reject a directory whose membership
    // or bytes no longer match the inputs after those subprocesses finish.
    const final = await readSet(root, version);
    if (final.errors.length) return final.errors;
    for (const [name, digest] of input.digests) {
      if (final.digests.get(name) !== digest) return [`release file changed during verification: ${name}`];
    }
    return [];
  } catch (error) {
    return [error.message];
  }
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const [directory, commit, approvedManifestSha256, extra] = process.argv.slice(2);
  if (!directory || !commit || !/^[0-9a-f]{64}$/u.test(approvedManifestSha256 ?? "") || extra !== undefined) {
    process.stderr.write(
      "usage: QRWARDEN_MINISIGN_SHA256=<verified-executable-sha256> node scripts/release/verify-signed-set.mjs <signed-artifact-directory> <release-commit-sha> <independently-approved-archive-manifest-sha256>\n",
    );
    process.exitCode = 2;
    return;
  }
  if (!/^[0-9a-f]{40}$/u.test(commit)) {
    process.stderr.write("signed-set verification: release commit must be 40 lowercase hex characters\n");
    process.exitCode = 2;
    return;
  }

  const packageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const constants = JSON.parse(await readFile(path.join(root, "release/constants.json"), "utf8"));
  try {
    checkKeyFile(constants.signing, await readFile(path.join(root, KEY_FILE), "utf8"));
  } catch (error) {
    process.stderr.write("signed-set verification: " + error.message + "\n");
    process.exitCode = 1;
    return;
  }
  const publicKey = constants.signing.minisignPublicKey;

  const errors = await verifySignedSet({
    directory,
    version: packageJson.version,
    commit,
    publicKey,
    approvedManifestSha256,
  });
  if (errors.length > 0) {
    errors.forEach((error) => process.stderr.write(`signed-set verification: ${error}\n`));
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `verified the complete signed set for v${packageJson.version} at commit ${commit}\n`,
  );
}

if (isReleaseCommand(import.meta)) await main();
