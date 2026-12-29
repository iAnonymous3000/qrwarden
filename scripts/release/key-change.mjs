import { lstat, mkdir, readdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { readKeyInput } from "../validate-key-input.mjs";
import { readRegularFile } from "./dist-archive.mjs";
import {
  assertCommit, assertReleaseVersion, isReleaseCommand, optionsFromArgs, parseHashManifest, sha256, stableJson,
} from "./release-contract.mjs";
import { checkKeyFile, KEY_FILE, releaseKeyOwner, signingFromPublicKey } from "./release-identity.mjs";
import { bareMinisignKey, parseSignature, verifiedMinisign } from "./verify-signed-set.mjs";
import { requireIndependentRebuild, verifyUnsignedSet } from "./verify-unsigned-set.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const flags = new Set([
  "--input", "--directory", "--commit", "--release-directory", "--archive-sha256", "--prior-public-key",
  "--rebuilt-dist-sha256",
]);
const usage = "usage: node scripts/release/key-change.mjs generate|verify transition|recovery " +
  "--input <approved.json> --directory <companion> --commit <40hex> --release-directory <ordinary> " +
  "--archive-sha256 <approved-64hex> --rebuilt-dist-sha256 <rebuilt-64hex> --prior-public-key <independent.pub>";

async function readText(file) {
  return utf8.decode(await readRegularFile(file, 64 * 1024));
}

async function expectedChange(command, kind, options) {
  const { version } = JSON.parse(await readText(path.join(root, "package.json")));
  if (typeof version !== "string") throw new Error("missing package version");
  assertReleaseVersion(version);
  const commit = assertCommit(options["--commit"]);
  const input = await readKeyInput(kind, options["--input"]);
  const tag = kind === "transition" ? "effective-tag" : "recovery-tag";
  if (input[tag] !== "v" + version) throw new Error(`${tag} must match the release version`);
  if (kind === "recovery" && input["last-trusted-tag"] !== "none") {
    const prior = input["last-trusted-tag"].slice(1).split(".").map(BigInt);
    const next = version.split(".").map(BigInt);
    const first = next.findIndex((part, i) => part !== prior[i]);
    if (first < 0 || next[first] < prior[first] || input["last-trusted-commit"] === commit) {
      throw new Error("last trusted release must precede recovery and use a different commit");
    }
  }

  const { production, signing } = JSON.parse(await readText(path.join(root, "release/constants.json")));
  const domain = input["canonical-domain"];
  if (domain !== production.canonicalDomain || production.dnsReleaseKeyOwner !== releaseKeyOwner(domain)) {
    throw new Error("canonical domain or DNS key owner differs from release constants");
  }
  checkKeyFile(signing, await readText(path.join(root, KEY_FILE)));
  const successor = bareMinisignKey(signing.minisignPublicKey);
  if (successor !== input["successor-minisign-public-key"] ||
      signing.sha256Fingerprint !== input["successor-key-sha256"]) {
    throw new Error("successor key differs from release constants");
  }
  const prior = signingFromPublicKey(await readText(options["--prior-public-key"]));
  const fingerprint = kind === "transition" ? "previous-key-sha256" : "compromised-key-sha256";
  if (input[fingerprint] !== prior.sha256Fingerprint) throw new Error("prior key fingerprint differs from approval");
  const previous = bareMinisignKey(prior.minisignPublicKey);
  // A different 8-byte Minisign key ID is not a change of public key.
  if (Buffer.from(previous, "base64").subarray(10).equals(Buffer.from(successor, "base64").subarray(10))) {
    throw new Error("successor reuses the prior Ed25519 public key");
  }

  const manifest = `qrwarden-${version}-archive.sha256`;
  const approved = options["--archive-sha256"];
  const rebuiltDistSha256 = options["--rebuilt-dist-sha256"];
  const ordinary = path.resolve(options["--release-directory"]);
  if (command === "generate") {
    await verifyUnsignedSet({ directory: ordinary, version, commit, approvedManifestSha256: approved, rebuiltDistSha256 });
  } else {
    // The ordinary set now has four signatures and its own required verifier.
    // Verify the companion's binding to the same independently approved manifest.
    if (!(await lstat(ordinary)).isDirectory()) throw new Error("expected an ordinary release directory");
    const archiveBytes = await readRegularFile(path.join(ordinary, manifest), 64 * 1024);
    if (!/^[a-f0-9]{64}$/u.test(approved) || sha256(archiveBytes) !== approved) {
      throw new Error("ordinary archive manifest differs from the independently approved SHA-256");
    }
    const distName = `qrwarden-${version}-dist-files.sha256`;
    requireIndependentRebuild(await readRegularFile(path.join(ordinary, distName), 64 * 1024), rebuiltDistSha256);
    const distEntry = parseHashManifest(utf8.decode(archiveBytes)).find(({ name }) => name === distName);
    if (distEntry?.digest !== rebuiltDistSha256) {
      throw new Error("approved archive manifest does not cover the independent rebuild");
    }
  }
  const file = `qrwarden-${version}-key-${kind}.json`;
  const statement = Buffer.from(stableJson({
    ...input,
    format: "qrwarden-key-change-v1",
    change: kind,
    "release-commit": commit,
    "archive-manifest": manifest,
    "archive-manifest-sha256": approved,
  }));
  const digest = sha256(statement);
  const trusted = `QRWarden v${version} commit ${commit} file ${file} sha256 ${digest}`;
  const signers = kind === "transition" ? { previous, successor } : { successor };
  return { file, statement, trusted, signers };
}

async function readCompanion(directory, { file, statement, trusted, signers }) {
  const names = [file, ...Object.keys(signers).map((role) => `${file}.${role}.minisig`)];
  if (!(await lstat(directory)).isDirectory()) throw new Error("expected a companion directory");
  const entries = await readdir(directory, { withFileTypes: true });
  if (entries.length !== names.length || entries.some((entry) => !entry.isFile() || !names.includes(entry.name))) {
    throw new Error("companion must contain exactly these regular files: " + names.join(", "));
  }
  if (!statement.equals(await readRegularFile(path.join(directory, file), statement.length))) {
    throw new Error("key change statement differs from the approved canonical bytes");
  }
  const signatures = new Map();
  for (const [role, key] of Object.entries(signers)) {
    const name = `${file}.${role}.minisig`;
    const signature = await readText(path.join(directory, name));
    const parsed = parseSignature(signature, name);
    if (parsed.errors.length || signature.split("\n")[2] !== "trusted comment: " + trusted) {
      throw new Error(`invalid ${role} signature or comment`);
    }
    signatures.set(name, { key, signature });
  }
  return signatures;
}

async function verifyCompanion(directory, change) {
  const signatures = await readCompanion(directory, change);
  const minisign = await verifiedMinisign();
  for (const [name, { key }] of signatures) {
    const authenticated = await minisign([
      "-V", "-Q", "-P", key, "-x", path.join(directory, name), "-m", path.join(directory, change.file),
    ]);
    if (authenticated !== change.trusted + "\n") throw new Error("unexpected authenticated comment for " + name);
  }
  // The external tool opens paths. Recheck membership and every byte.
  const final = await readCompanion(directory, change);
  for (const [name, { signature }] of signatures) {
    if (signature !== final.get(name).signature) throw new Error("companion changed during verification");
  }
}

export async function keyChange(args) {
  const [command, kind, ...flagsAndValues] = args;
  if (!["generate", "verify"].includes(command) || !["transition", "recovery"].includes(kind)) {
    throw new Error(usage);
  }
  const options = optionsFromArgs(flagsAndValues, flags);
  if (![...flags].every((flag) => options[flag])) throw new Error(usage);
  const directory = path.resolve(options["--directory"]);
  const ordinary = await realpath(path.resolve(options["--release-directory"]));
  const parent = await realpath(path.dirname(directory));
  if (parent === ordinary || parent.startsWith(ordinary + path.sep)) {
    throw new Error("keep the companion outside the ordinary release");
  }
  const change = await expectedChange(command, kind, options);
  if (command === "generate") {
    // A fresh directory and exclusive write keep existing artifacts intact.
    await mkdir(directory);
    await writeFile(path.join(directory, change.file), change.statement, { flag: "wx" });
    return change.trusted;
  }
  await verifyCompanion(directory, change);
  const checked = await expectedChange(command, kind, options);
  if (!change.statement.equals(checked.statement)) throw new Error("key change approvals changed during verification");
  return "verified key change companion for " + change.file;
}

if (isReleaseCommand(import.meta)) {
  try {
    process.stdout.write(await keyChange(process.argv.slice(2)) + "\n");
  } catch (error) {
    process.stderr.write("key change: " + error.message + "\n");
    process.exitCode = 1;
  }
}
