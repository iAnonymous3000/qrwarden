import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { renderHashManifest } from "../../scripts/release/release-contract.mjs";
import { readKeyInput, validateKeyInput } from "../../scripts/validate-key-input.mjs";
import { readerFixture } from "./reader-fixture";

type Kind = "transition" | "recovery";
const run = promisify(execFile);
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const domain = "releases.qrwarden.org";
const owner = "_qrwarden-release-key." + domain;
const commit = "a".repeat(40);
const archive = "qrwarden-2.0.0-archive.sha256";
const reader = readerFixture("2.0.0");
const subjects = {
  "qrwarden-2.0.0-source.tar.gz": "source\n",
  "qrwarden-2.0.0-dist.tar.gz": reader.archive,
  "qrwarden-2.0.0-dist-files.sha256": reader.manifest,
  "qrwarden-2.0.0-sbom.cdx.json": reader.sbom,
  "qrwarden-2.0.0-licenses.txt": `QRWARDEN-LICENSE-REPORT-1\nrelease: v2.0.0\ncommit: ${commit}\n`,
  "qrwarden-2.0.0-changelog.md": "## [2.0.0] - 2026-12-27\n",
};
const manifest = renderHashManifest(Object.entries(subjects).map(([name, bytes]) => ({ name, digest: hash(bytes) })));
const temporary: string[] = [];

async function workspace() {
  const directory = await mkdtemp(path.join(tmpdir(), "qrwarden-key-change-"));
  temporary.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

// Synthetic public file shapes only. No signing keys or signature generation.
function publicFixture(id: number, material = id) {
  const bytes = Buffer.concat([Buffer.from("Ed"), Buffer.alloc(8, id), Buffer.alloc(32, material)]);
  const line = bytes.toString("base64");
  const file = "untrusted comment: synthetic fixture\n" + line + "\n";
  return { line, file, digest: hash(bytes) };
}
const prior = publicFixture(1);
const next = publicFixture(2);

function input(kind: Kind): Record<string, string> {
  const common = {
    project: "qrwarden",
    "canonical-domain": domain,
    "fingerprint-scheme": "sha256-minisign-decoded-key-blob",
    "successor-key-sha256": next.digest,
    "successor-minisign-public-key": next.line,
    "dns-owner": owner + ".",
  };
  return kind === "transition"
    ? { ...common, "previous-key-sha256": prior.digest, "effective-tag": "v2.0.0" }
    : {
        ...common, "compromised-key-sha256": prior.digest, "recovery-tag": "v2.0.0",
        "last-trusted-tag": "v1.10.0", "last-trusted-commit": "b".repeat(40),
        "incident-url": "https://releases.qrwarden.org/advisories/1",
      };
}

describe("closed key-change input contracts", () => {
  it.each(["transition", "recovery"] as const)("enforces every required %s field and type", (kind) => {
    const value = input(kind);
    expect(() => validateKeyInput(kind, value)).not.toThrow();
    expect(() => validateKeyInput(kind, { ...value, extra: "" })).toThrow();
    for (const key of Object.keys(value)) {
      const missing = { ...value };
      delete missing[key];
      expect(() => validateKeyInput(kind, missing)).toThrow();
      expect(() => validateKeyInput(kind, { ...value, [key]: [value[key]] })).toThrow();
    }
  });

  it.each([
    { "canonical-domain": "api.pages.dev", "dns-owner": "_qrwarden-release-key.api.pages.dev." },
    { "dns-owner": owner },
    { "dns-owner": "_qrwarden-release-key.wrong.org." },
    { "successor-key-sha256": prior.digest },
    { "compromised-key-sha256": next.digest },
    { "last-trusted-tag": "none" },
    { "last-trusted-commit": "none" },
    { "recovery-tag": "v02.0.0" },
    { "incident-url": "https://user@releases.qrwarden.org/report" },
    { "incident-url": "https://@releases.qrwarden.org/report" },
    { "incident-url": "https://releases.qrwarden.org/path#" },
    { "incident-url": "https://releases.qrwarden.org/path with spaces" },
    { "incident-url": "https://releases.qrwarden.org\\archive" },
  ])("rejects mismatched or malformed recovery data %j", (change) => {
    expect(() => validateKeyInput("recovery", { ...input("recovery"), ...change })).toThrow();
  });

  it("rejects a non-Ed header even when its ASCII projection and fingerprint look right", () => {
    const bytes = Buffer.from(next.line, "base64");
    bytes[0] = 0xc5;
    expect(() => validateKeyInput("transition", {
      ...input("transition"), "successor-minisign-public-key": bytes.toString("base64"),
      "successor-key-sha256": hash(bytes),
    })).toThrow();
  });

  it("accepts the explicit no-trusted-release pair and rejects hidden duplicate fields", async () => {
    const file = path.join(await workspace(), "approved.json");
    const value = { ...input("recovery"), "last-trusted-tag": "none", "last-trusted-commit": "none" };
    await writeFile(file, JSON.stringify(value));
    await expect(readKeyInput("recovery", file)).resolves.toEqual(value);
    await writeFile(file, '{"\\u0070roject":null,' + JSON.stringify(value).slice(1));
    await expect(readKeyInput("recovery", file)).rejects.toThrow("duplicate");
    await writeFile(file, Buffer.from([0xff]));
    await expect(readKeyInput("recovery", file)).rejects.toThrow();
  });
});

async function fixture(kind: Kind) {
  const root = await workspace();
  const scripts = path.join(root, "scripts/release");
  const ordinary = path.join(root, "ordinary");
  const directory = path.join(root, "key change");
  const inputFile = path.join(root, "approval.json");
  const priorFile = path.join(root, "prior.pub");
  const constants = path.join(root, "release/constants.json");
  const keyPath = path.join(root, "public/.well-known/qrwarden-release-key.pub");
  const file = "qrwarden-2.0.0-key-" + kind + ".json";
  const statement = path.join(directory, file);
  await Promise.all([scripts, ordinary, path.dirname(constants), path.dirname(keyPath)]
    .map((directory) => mkdir(directory, { recursive: true })));
  for (const name of [
    "key-change", "verify-unsigned-set", "verify-signed-set", "compare-release-candidates", "assemble-release-candidate",
    "generate-archive-manifest", "release-contract", "release-identity", "dist-archive", "reader-inventory",
  ]) {
    await copyFile(new URL(`../../scripts/release/${name}.mjs`, import.meta.url), path.join(scripts, name + ".mjs"));
  }
  for (const relative of [
    "scripts/validate-key-input.mjs", "release/key-transition-input.schema.json", "release/key-recovery-input.schema.json",
  ]) {
    await copyFile(new URL("../../" + relative, import.meta.url), path.join(root, relative));
  }
  await writeFile(path.join(root, "package.json"), '{"version":"2.0.0"}');
  await writeFile(constants, JSON.stringify({
    production: { canonicalDomain: domain, dnsReleaseKeyOwner: owner },
    signing: { minisignPublicKey: next.file, sha256Fingerprint: next.digest },
  }));
  await writeFile(keyPath, next.file);
  await writeFile(inputFile, JSON.stringify(input(kind)));
  await writeFile(priorFile, prior.file);
  for (const [name, bytes] of Object.entries(subjects)) await writeFile(path.join(ordinary, name), bytes);
  await writeFile(path.join(ordinary, archive), manifest);

  // Model the process interface of the pinned CLI. The key line in fixture
  // signatures lets the double detect swapped roles. It provides no trust.
  const log = path.join(root, "calls");
  const tool = `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] === "-v") process.stdout.write("minisign 0.12\\n");
else {
  const lines = fs.readFileSync(args[5], "utf8").split("\\n");
  if (args[3] !== lines[1]) process.exit(2);
  if (process.env.BEHAVIOR === "change") {
    lines[3] = "changed";
    fs.writeFileSync(args[5], lines.join("\\n"));
  }
  if (process.env.BEHAVIOR === "manifest") fs.writeFileSync(${JSON.stringify(path.join(ordinary, archive))}, "changed");
  process.stdout.write((process.env.BEHAVIOR === "wrong" ? "wrong" : lines[2].slice(17)) + "\\n");
}
`;
  await writeFile(path.join(root, "minisign"), tool, { mode: 0o755 });
  await writeFile(log, "");
  const calls = async () => (await readFile(log, "utf8")).split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
  const options = [
    "--directory", directory, "--input", inputFile, "--commit", commit, "--release-directory", ordinary,
    "--archive-sha256", hash(manifest), "--prior-public-key", priorFile,
    "--rebuilt-dist-sha256", hash(reader.manifest),
  ];
  const cli = (command: string, flags = options, env: Record<string, string> = {}) =>
    run(process.execPath, [path.join(scripts, "key-change.mjs"), command, kind, ...flags], {
      cwd: root, env: { PATH: root, QRWARDEN_MINISIGN_SHA256: hash(tool), ...env },
    });
  const signature = (line: string, comment: string) =>
    `untrusted comment: QRWarden release signature\n${line}\ntrusted comment: ${comment}\nfixture\n`;
  const stage = async () => {
    const { stdout } = await cli("generate");
    const comment = stdout.trimEnd();
    await writeFile(statement + ".successor.minisig", signature(next.line, comment));
    if (kind === "transition") await writeFile(statement + ".previous.minisig", signature(prior.line, comment));
    // Companion verification must still work after the ordinary signing step.
    for (const suffix of ["source.tar.gz", "dist.tar.gz", "dist-files.sha256", "archive.sha256"]) {
      await writeFile(path.join(ordinary, `qrwarden-2.0.0-${suffix}.minisig`), "ordinary signature fixture\n");
    }
    return comment;
  };
  return { root, directory, ordinary, statement, file, inputFile, constants, keyPath, priorFile, options, cli, calls, stage };
}

async function rejects(command: Promise<unknown>, reason: string) {
  await expect(command).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(reason) });
}

it.each(["transition", "recovery"] as const)("requires matching independent dist evidence through %s", async (kind) => {
  const { cli, options, stage, calls } = await fixture(kind);
  const wrong = options.map((value) => value === hash(reader.manifest) ? hash("different") : value);
  await rejects(cli("generate", wrong), "independent rebuild");
  await stage();
  await rejects(cli("verify", wrong), "independent rebuild");
  expect(await calls()).toEqual([]);
});

describe("offline key change companion CLI", () => {
  it.each(["transition", "recovery"] as const)("rejects a matching rebuild from a different %s candidate", async (kind) => {
    const { cli, options, stage, ordinary, calls } = await fixture(kind);
    await stage();
    const other = reader.manifest.replace(/^[a-f0-9]{64}/u, hash("different headers"));
    await writeFile(path.join(ordinary, "qrwarden-2.0.0-dist-files.sha256"), other);
    const mixed = options.map((value) => value === hash(reader.manifest) ? hash(other) : value);
    await rejects(cli("verify", mixed), "approved archive manifest does not cover the independent rebuild");
    expect(await calls()).toEqual([]);
  });

  it.each(["transition", "recovery"] as const)("checks the unsigned set before generating a %s", async (kind) => {
    const { cli, ordinary, directory, calls } = await fixture(kind);
    const name = "qrwarden-2.0.0-source.tar.gz";
    const source = path.join(ordinary, name);
    await writeFile(source, "changed\n");
    await rejects(cli("generate"), "archive manifest does not authenticate");
    await rm(source);
    await rejects(cli("generate"), "candidate file set");
    await writeFile(source, subjects[name]);
    await writeFile(source + ".minisig", "unexpected signature");
    await rejects(cli("generate"), "candidate file set");
    await expect(readdir(directory)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await calls()).toEqual([]);
  });

  it.each(["transition", "recovery"] as const)("binds the exact %s bytes and checks only the required signer roles", async (kind) => {
    const { root, inputFile, file, directory, statement, stage, calls, cli } = await fixture(kind);
    const validate = [path.join(root, "scripts/validate-key-input.mjs"), kind, inputFile];
    await expect(run(process.execPath, validate)).resolves.toMatchObject({ stdout: "key " + kind + " input is valid\n" });
    await rejects(run(process.execPath, [...validate, "--extra"]), "usage:");
    const comment = await stage();
    const expected = {
      ...input(kind),
      change: kind, format: "qrwarden-key-change-v1", "release-commit": commit,
      "archive-manifest": archive, "archive-manifest-sha256": hash(manifest),
    };
    const bytes = JSON.stringify(expected, Object.keys(expected).sort(), 2) + "\n";
    expect(await readFile(statement, "utf8")).toBe(bytes);
    expect(comment).toBe(`QRWarden v2.0.0 commit ${commit} file ${file} sha256 ${hash(bytes)}`);
    const roles = kind === "transition" ? [["previous", prior.line], ["successor", next.line]] : [["successor", next.line]];
    expect((await readdir(directory)).sort()).toEqual([file, ...roles.map(([role]) => file + "." + role + ".minisig")]);
    await writeFile(inputFile, JSON.stringify(input(kind), Object.keys(input(kind)).reverse(), 4));
    await expect(cli("verify")).resolves.toMatchObject({ stdout: "verified key change companion for " + file + "\n" });
    expect(await calls()).toEqual([["-v"], ...roles.map(([role, key]) =>
      ["-V", "-Q", "-P", key, "-x", statement + "." + role + ".minisig", "-m", statement])]);
  });

  it("rejects ambiguous flags, nested output, and overwrites", async () => {
    const { options, cli, ordinary, statement } = await fixture("transition");
    await rejects(cli("generate", options.slice(0, -2)), "usage:");
    await rejects(cli("generate", [...options, "--commit", commit]), "duplicate option");
    await rejects(cli("verify", [...options, "--skip-signatures", "true"]), "unknown option");
    await rejects(cli("generate", ["--directory", path.join(ordinary, "output"), ...options.slice(2)]), "outside");
    await cli("generate");
    const before = await readFile(statement, "utf8");
    await rejects(cli("generate"), "EEXIST");
    expect(await readFile(statement, "utf8")).toBe(before);
  });

  it("requires independent matching pins, input and ordinary archive bytes", async () => {
    const { options, cli, ordinary, inputFile, stage, calls } = await fixture("recovery");
    await stage();
    await rejects(cli("verify", options.map((arg) => arg === commit ? "other" : arg)), "release commit");
    await rejects(cli("verify", options.map((arg) => arg === commit ? "c".repeat(40) : arg)), "canonical bytes");
    await rejects(cli("verify", options.map((arg) => arg === hash(manifest) ? hash("other") : arg)), "independently approved");
    await writeFile(inputFile, JSON.stringify({ ...input("recovery"), "incident-url": "https://" + domain + "/advisories/2" }));
    await rejects(cli("verify"), "canonical bytes");
    await writeFile(path.join(ordinary, archive), "changed");
    await rejects(cli("verify"), "independently approved");
    expect(await calls()).toEqual([]);
  });

  it("binds the operator's prior record and the reviewed release constants and key file", async () => {
    const { cli, inputFile, constants, keyPath, priorFile } = await fixture("transition");
    const value = input("transition");
    await writeFile(inputFile, JSON.stringify({ ...value, "effective-tag": "v1.0.0" }));
    await rejects(cli("generate"), "effective-tag");
    await writeFile(inputFile, JSON.stringify(value));
    await writeFile(priorFile, publicFixture(3).file);
    await rejects(cli("generate"), "prior key fingerprint");
    const same = publicFixture(3, 2);
    await writeFile(priorFile, same.file);
    await writeFile(inputFile, JSON.stringify({ ...value, "previous-key-sha256": same.digest }));
    await rejects(cli("generate"), "reuses the prior");
    await writeFile(inputFile, JSON.stringify({
      ...value, "successor-minisign-public-key": same.line, "successor-key-sha256": same.digest,
    }));
    await rejects(cli("generate"), "successor key differs");
    await writeFile(keyPath, prior.file);
    await rejects(cli("generate"), "well-known public key");
    await writeFile(constants, (await readFile(constants, "utf8")).replace(domain, "other.org"));
    await rejects(cli("generate"), "canonical domain");
  });

  it("checks numeric prior release order, distinguishes commits, and permits an explicit lack of prior trust", async () => {
    const { cli, inputFile, stage } = await fixture("recovery");
    for (const change of [{ "last-trusted-tag": "v2.0.0" }, { "last-trusted-tag": "v10.0.0" }, { "last-trusted-commit": commit }]) {
      await writeFile(inputFile, JSON.stringify({ ...input("recovery"), ...change }));
      await rejects(cli("generate"), "last trusted release");
    }
    await writeFile(inputFile, JSON.stringify({ ...input("recovery"), "last-trusted-tag": "none", "last-trusted-commit": "none" }));
    await stage();
    await cli("verify");
  });

  it("requires both correct signatures for a transition", async () => {
    const { cli, stage, statement } = await fixture("transition");
    await stage();
    const previous = statement + ".previous.minisig";
    await rm(previous);
    await rejects(cli("verify"), "exactly these regular files");
    await copyFile(statement + ".successor.minisig", previous);
    await rejects(cli("verify"), "Command failed");
  });

  it("refuses an extra compromised signature, directory, symlink, or noncanonical statement", async () => {
    const { cli, stage, calls, statement } = await fixture("recovery");
    await stage();
    const extra = statement + ".previous.minisig";
    const signature = statement + ".successor.minisig";
    await copyFile(signature, extra);
    await rejects(cli("verify"), "exactly these regular files");
    await rm(extra);
    await mkdir(extra);
    await rejects(cli("verify"), "exactly these regular files");
    await rm(extra, { recursive: true });
    await writeFile(statement, JSON.stringify(JSON.parse(await readFile(statement, "utf8"))));
    await rejects(cli("verify"), "canonical bytes");
    await rm(signature);
    await symlink(statement, signature);
    await rejects(cli("verify"), "exactly these regular files");
    expect(await calls()).toEqual([]);
  });

  it("rejects incorrect executable pins and raw or authenticated comment mismatches", async () => {
    const { cli, stage, calls, statement } = await fixture("recovery");
    const comment = await stage();
    await rejects(cli("verify", undefined, { QRWARDEN_MINISIGN_SHA256: hash("other") }), "executable differs");
    const signature = statement + ".successor.minisig";
    const text = await readFile(signature, "utf8");
    for (const changed of [text.replace(comment, comment.replace(commit, "c".repeat(40))), text.replace("signature", "other")]) {
      await writeFile(signature, changed);
      await rejects(cli("verify"), "invalid successor signature");
    }
    expect(await calls()).toEqual([]);
    await writeFile(signature, text);
    await rejects(cli("verify", undefined, { BEHAVIOR: "wrong" }), "authenticated comment");
    await rejects(cli("verify", undefined, { BEHAVIOR: "change" }), "companion changed");
  });

  it("rechecks the approved archive manifest after signature verification", async () => {
    const { cli, stage } = await fixture("recovery");
    await stage();
    await rejects(cli("verify", undefined, { BEHAVIOR: "manifest" }), "independently approved");
  });
});
