import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gzipTar, tarFixture } from "./dist-fixture";
import { readerFiles, readerFixture } from "./reader-fixture";

import { ordinaryArtifactNames } from "../../scripts/release/generate-archive-manifest.mjs";
import { parseHashManifest, renderHashManifest } from "../../scripts/release/release-contract.mjs";
import { verifyUnsignedSet } from "../../scripts/release/verify-unsigned-set.mjs";
import {
  parseSignature,
  signedArtifactNames,
  bareMinisignKey,
  verifySignedSet,
} from "../../scripts/release/verify-signed-set.mjs";

const version = "0.1.0";
const fixture = readerFixture(version);
const commit = "0123456789abcdef0123456789abcdef01234567";
const publicKey = Buffer.concat([Buffer.from("Ed"), Buffer.alloc(40, 0x42)]).toString("base64");
const directories: string[] = [];
const base = `qrwarden-${version}`;
const manifestName = `${base}-archive.sha256`;

async function temporaryDirectory() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "qrwarden-signed-set-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function signature(file: string, digest: string, overrides: Partial<Record<"comment", string>> = {}): string {
  const trusted =
    overrides.comment ??
    `QRWarden v${version} commit ${commit} file ${file} sha256 ${digest}`;
  return [
    "untrusted comment: QRWarden release signature",
    "RWQf6LRCGA9i5ZJhc2lnbmF0dXJl",
    `trusted comment: ${trusted}`,
    "Z2xvYmFsc2lnbmF0dXJl",
    "",
  ].join("\n");
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

function artifactContents(name: string) {
  switch (name) {
    case `${base}-dist.tar.gz`: return fixture.archive;
    case `${base}-dist-files.sha256`: return fixture.manifest;
    case `${base}-sbom.cdx.json`: return fixture.sbom;
    case `${base}-licenses.txt`: return `QRWARDEN-LICENSE-REPORT-1\nrelease: v${version}\ncommit: ${commit}\n`;
    case `${base}-changelog.md`: return `## [${version}] - 2026-12-27\n`;
    default: return `contents of ${name}\n`;
  }
}

/** Builds a complete, internally consistent candidate directory. */
async function unsignedCandidate(overrides: Readonly<Record<string, string | Buffer>> = {}) {
  const directory = await temporaryDirectory();
  const ordinary = ordinaryArtifactNames(version);

  const covered: { name: string; digest: string }[] = [];
  for (const name of ordinary) {
    const bytes = Buffer.from(overrides[name] ?? artifactContents(name));
    await writeFile(path.join(directory, name), bytes);
    covered.push({ name, digest: sha256(bytes) });
  }
  // The archive manifest is what transitively covers the unsigned artifacts,
  // so the fixture has to be a real manifest over real bytes.
  const manifest = Buffer.from(renderHashManifest(covered));
  await writeFile(path.join(directory, manifestName), manifest);
  return { directory, files: [...covered, { name: manifestName, digest: sha256(manifest) }] };
}

async function candidate(overrides: Readonly<Record<string, string | Buffer>> = {}): Promise<string> {
  const { directory, files } = await unsignedCandidate(overrides);
  const signed = new Set(signedArtifactNames(version));
  for (const { name, digest } of files) {
    if (!signed.has(name)) continue;
    await writeFile(path.join(directory, `${name}.minisig`), signature(name, digest));
  }
  return directory;
}

async function replaceManifest(directory: string, manifest: string) {
  await writeFile(path.join(directory, manifestName), manifest);
  await writeFile(path.join(directory, `${manifestName}.minisig`), signature(manifestName, sha256(Buffer.from(manifest))));
}

// Simulates the pinned CLI's process contract without a private key. The
// production verifier has no flag for skipping cryptographic verification.
async function fixtureTool({
  versionOutput = "minisign 0.12\n",
  behavior = "return-comment",
}: {
  versionOutput?: string;
  behavior?: "return-comment" | "fail" | "silent" | "wrong-comment" | "change-set" | "change-tool";
} = {}) {
  const directory = await temporaryDirectory();
  const command = path.join(directory, "minisign");
  const log = path.join(directory, "calls.jsonl");
  const script = Buffer.from(`#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const behavior = ${JSON.stringify(behavior)};
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
if (args[0] === "-v") {
  process.stdout.write(${JSON.stringify(versionOutput)});
  if (behavior === "change-tool") fs.appendFileSync(__filename, "\\n");
} else if (behavior === "fail") {
  process.exitCode = 1;
} else if (behavior !== "silent") {
  const comment = fs.readFileSync(args[5], "utf8").split("\\n")[2].slice("trusted comment: ".length);
  process.stdout.write((behavior === "wrong-comment" ? "other release" : comment) + "\\n");
  if (behavior === "change-set") fs.appendFileSync(args[5], "\\n");
}
`);
  await writeFile(log, "");
  await writeFile(command, script, { mode: 0o755 });
  vi.stubEnv("PATH", directory);
  vi.stubEnv("QRWARDEN_MINISIGN_SHA256", sha256(script));
  return async () => (await readFile(log, "utf8")).trim().split("\n")
    .filter(Boolean).map((line) => JSON.parse(line) as string[]);
}

// A fixed reference derived from fixture definitions, never the directory
// handed to the verifier.
const approvedManifestSha256 = sha256(Buffer.from(renderHashManifest(
  ordinaryArtifactNames(version).map((name: string) => ({
    name, digest: sha256(Buffer.from(artifactContents(name))),
  })),
)));
const rebuiltDistSha256 = sha256(Buffer.from(fixture.manifest));
const options = { version, commit, publicKey, approvedManifestSha256, rebuiltDistSha256 } as const;

describe("before signing", () => {
  it("checks all seven files without accepting an unsigned set as signed", async () => {
    const calls = await fixtureTool();
    const { directory, files } = await unsignedCandidate();
    await expect(verifyUnsignedSet({ directory, ...options })).resolves.toBeUndefined();
    expect(await verifySignedSet({ directory, ...options })).toHaveLength(4);
    for (const { name } of files) {
      const file = path.join(directory, name);
      const original = await readFile(file);
      await writeFile(file, Buffer.concat([original, Buffer.from("changed")]));
      await expect(verifyUnsignedSet({ directory, ...options })).rejects.toThrow();
      await writeFile(file, original);
    }
    await expect(verifyUnsignedSet({ directory: await candidate(), ...options })).rejects.toThrow("candidate file set");
    expect(await calls()).toEqual([]);
  });

  it("binds a consistent set to the separate approval and the expected commit", async () => {
    const { directory } = await unsignedCandidate();
    await expect(verifyUnsignedSet({ directory, ...options, commit: "a".repeat(40) })).rejects.toThrow("license report identity");
    for (const approval of [undefined, "A".repeat(64), "0".repeat(64)]) {
      await expect(verifyUnsignedSet({ directory, ...options, approvedManifestSha256: approval }))
        .rejects.toThrow("independently approved");
    }
    const changed = await unsignedCandidate({ [`${base}-source.tar.gz`]: "different build" });
    await expect(verifyUnsignedSet({ directory: changed.directory, ...options })).rejects.toThrow("independently approved");
  });

  it("rejects changed distribution members even with a matching outer manifest", async () => {
    const { directory } = await unsignedCandidate({
      [`${base}-dist.tar.gz`]: gzipTar(tarFixture({ ...readerFiles, "index.html": "changed" })),
    });
    await expect(verifyUnsignedSet({ directory, ...options })).rejects.toThrow("distribution archive");
  });

  it.each([undefined, "", "B".repeat(64), "1".repeat(64), approvedManifestSha256])(
    "refuses a missing, malformed or unrelated independent rebuild even with valid GitHub approval (%#)",
    async (rebuild) => {
      const { directory } = await unsignedCandidate();
      await expect(verifyUnsignedSet({ directory, ...options, rebuiltDistSha256: rebuild }))
        .rejects.toThrow("independent rebuild outside GitHub");
    },
  );
});

describe("signed release set", () => {
  it("locks six archive subjects and four directly signed files", () => {
    expect(ordinaryArtifactNames(version).sort()).toEqual([
      `${base}-source.tar.gz`, `${base}-dist.tar.gz`, `${base}-dist-files.sha256`,
      `${base}-sbom.cdx.json`, `${base}-licenses.txt`, `${base}-changelog.md`,
    ].sort());
    expect(signedArtifactNames(version)).toEqual([
      `${base}-source.tar.gz`, `${base}-dist.tar.gz`, `${base}-dist-files.sha256`, manifestName,
    ]);
  });

  it("requires the pinned verifier's authenticated comment for each of four signatures", async () => {
    const calls = await fixtureTool();
    const directory = await candidate();
    expect(await verifySignedSet({ directory, ...options })).toEqual([]);
    expect(await calls()).toEqual([
      ["-v"],
      ...signedArtifactNames(version).map((name: string) => [
        "-V", "-Q", "-P", publicKey, "-x", path.join(directory, name + ".minisig"), "-m", path.join(directory, name),
      ]),
    ]);
  });

  it("rejects a swapped artifact whose signature still names the old digest", async () => {
    const directory = await candidate();
    const target = `qrwarden-${version}-dist.tar.gz`;
    await writeFile(path.join(directory, target), Buffer.from("substituted payload\n"));

    expect(await verifySignedSet({ directory, ...options })).toContainEqual(
      expect.stringContaining("does not match the artifact's sha256"),
    );
  });

  it("requires external approval even for a consistently re-signed set of the same commit", async () => {
    const calls = await fixtureTool();
    const directory = await candidate({ [`${base}-source.tar.gz`]: "another build" });
    expect(await verifySignedSet({ directory, ...options })).toContainEqual(
      expect.stringContaining("differs from the independently approved"),
    );
    expect(await calls()).toEqual([]);
  });

  it.each([undefined, "", "A".repeat(64), "f".repeat(63)])(
    "refuses an absent or malformed approval digest (%s)", async (approval) => {
      const calls = await fixtureTool();
      const directory = await candidate();
      expect(await verifySignedSet({ directory, ...options, approvedManifestSha256: approval })).toContainEqual(
        expect.stringContaining("independently approved archive manifest"),
      );
      expect(await calls()).toEqual([]);
    },
  );

  it.each([
    ["an extra member", { ...readerFiles, "unexpected.js": "extra" }],
    ["a changed member", { ...readerFiles, "index.html": "stale\n" }],
  ] as const)("rejects a consistently rewrapped dist archive with %s", async (_label, files) => {
    const calls = await fixtureTool();
    const directory = await candidate({ [`${base}-dist.tar.gz`]: gzipTar(tarFixture(files)) });
    expect(await verifySignedSet({ directory, ...options })).toContainEqual(
      expect.stringContaining("distribution archive"),
    );
    expect(await calls()).toEqual([]);
  });

  it("rejects a signature carried over from another release or commit", async () => {
    const directory = await candidate();
    const target = `qrwarden-${version}-source.tar.gz`;
    const digest = sha256(await readFile(path.join(directory, target)));
    await writeFile(
      path.join(directory, `${target}.minisig`),
      signature(target, digest, {
        comment: `QRWarden v${version} commit ${"f".repeat(40)} file ${target} sha256 ${digest}`,
      }),
    );

    expect(await verifySignedSet({ directory, ...options })).toContainEqual(
      expect.stringContaining("trusted comment names commit"),
    );
  });

  it("rejects a signature that names a different file than it signs", async () => {
    const directory = await candidate();
    const target = `qrwarden-${version}-dist-files.sha256`;
    const digest = sha256(await readFile(path.join(directory, target)));
    await writeFile(
      path.join(directory, `${target}.minisig`),
      signature(`qrwarden-${version}-licenses.txt`, digest),
    );

    expect(await verifySignedSet({ directory, ...options })).toContainEqual(
      expect.stringContaining("trusted comment names file"),
    );
  });

  it("rejects an incomplete set and an unexpected extra signature", async () => {
    const directory = await candidate();
    await rm(path.join(directory, `qrwarden-${version}-archive.sha256.minisig`));
    await writeFile(
      path.join(directory, `qrwarden-${version}-licenses.txt.minisig`),
      signature(`qrwarden-${version}-licenses.txt`, "0".repeat(64)),
    );

    const errors = await verifySignedSet({ directory, ...options });
    expect(errors).toContainEqual(expect.stringContaining("missing signature"));
    expect(errors).toContainEqual(expect.stringContaining("unexpected signature not in the signed set"));
  });

  it("rejects unexpected ordinary files and empty directories before running any tool", async () => {
    const calls = await fixtureTool();
    const directory = await candidate();
    await writeFile(path.join(directory, ".DS_Store"), "unexpected");
    await mkdir(path.join(directory, "empty"));
    const errors = await verifySignedSet({ directory, ...options });
    expect(errors).toContainEqual(expect.stringContaining('unexpected release entry: ".DS_Store"'));
    expect(errors).toContainEqual(expect.stringContaining('unexpected release entry: "empty"'));
    expect(await calls()).toEqual([]);
  });

  it.each([
    `${base}-source.tar.gz`, `${base}-sbom.cdx.json`, manifestName, `${manifestName}.minisig`,
  ])("rejects a link to otherwise matching %s", async (name) => {
    const directory = await candidate();
    const original = path.join(directory, name);
    const external = path.join(await temporaryDirectory(), name);
    await rename(original, external);
    await symlink(external, original);
    expect(await verifySignedSet({ directory, ...options })).toContainEqual(
      expect.stringContaining("signed set requires regular files"),
    );
  });

  it("rejects a linked artifact directory even with a trailing separator", async () => {
    const directory = path.join(await temporaryDirectory(), "link");
    await symlink(await candidate(), directory, "dir");
    expect(await verifySignedSet({ directory: directory + path.sep, ...options })).toContainEqual(
      expect.stringContaining("symbolic link"),
    );
  });

  it("rejects a swapped artifact that carries no signature of its own", async () => {
    // The SBOM, the license report and the changelog are unsigned; only the
    // signed archive manifest's digests stand between them and substitution.
    for (const name of [
      `qrwarden-${version}-sbom.cdx.json`,
      `qrwarden-${version}-licenses.txt`,
      `qrwarden-${version}-changelog.md`,
    ]) {
      const directory = await candidate();
      await writeFile(path.join(directory, name), Buffer.from("substituted\n"));

      expect(await verifySignedSet({ directory, ...options })).toContainEqual(
        expect.stringContaining(`lists ${name} as`),
      );
    }
  });

  it("rejects an archive manifest that does not cover every required artifact", async () => {
    const directory = await candidate();
    const dropped = `qrwarden-${version}-licenses.txt`;
    const kept = (ordinaryArtifactNames(version) as string[])
      .filter((name: string) => name !== dropped)
      .map((name: string) => ({
        name,
        digest: sha256(Buffer.from(artifactContents(name))),
      }));
    await replaceManifest(directory, renderHashManifest(kept));

    expect(await verifySignedSet({ directory, ...options })).toContainEqual(
      expect.stringContaining(`does not cover required artifact ${dropped}`),
    );
  });

  it("rejects an extra digest naming an existing detached signature", async () => {
    const directory = await candidate();
    const manifest = parseHashManifest(await readFile(path.join(directory, manifestName), "utf8"));
    const name = `${base}-source.tar.gz.minisig`;
    const digest = sha256(await readFile(path.join(directory, name)));
    await replaceManifest(directory, renderHashManifest([...manifest, { name, digest }]));
    expect(await verifySignedSet({ directory, ...options })).toContainEqual(
      expect.stringContaining("unexpected archive entry"),
    );
  });

  it.each([
    ["wrong order", (text: string) => text.trimEnd().split("\n").reverse().join("\n") + "\n", "bytewise sorted"],
    ["duplicate", (text: string) => text.split("\n")[0] + "\n" + text, "unique"],
    ["uppercase hash", (text: string) => "A" + text.slice(1), "invalid manifest line"],
    ["traversal", (text: string) => text.replace("  qrwarden-", "  ../qrwarden-"), "non-normalized release path"],
    ["Windows newlines", (text: string) => text.replaceAll("\n", "\r\n"), "BOM-free LF"],
    ["no final newline", (text: string) => text.trimEnd(), "BOM-free LF"],
    ["BOM", (text: string) => "\ufeff" + text, "BOM-free LF"],
  ] as const)("rejects a freshly wrapped noncanonical archive manifest with %s", async (_label, change, reason) => {
    const directory = await candidate();
    await replaceManifest(directory, change(await readFile(path.join(directory, manifestName), "utf8")));
    expect(await verifySignedSet({ directory, ...options })).toContainEqual(expect.stringContaining(reason));
  });

  it.each([
    ["sbom.cdx.json", '{"bomFormat":"CycloneDX","specVersion":"1.6","metadata":{"component":{"version":"9.0.0"}}}', "SBOM identity"],
    ["sbom.cdx.json", fixture.sbom.replace('"libzueci"', '"other"'), "SBOM reader component differs"],
    ["changelog.md", "## [9.0.0] - 2026-12-27\n", "version changelog identity"],
    ["licenses.txt", `QRWARDEN-LICENSE-REPORT-1\nrelease: v${version}\ncommit: ${"f".repeat(40)}\n`, "license report identity"],
    ["dist-files.sha256", `${"f".repeat(64)}  dist/index.html\n`, "deployment headers"],
  ])("checks %s against the unsigned release identity even when every digest matches", async (suffix, value, reason) => {
    const directory = await candidate({ [`${base}-${suffix}`]: value });
    expect(await verifySignedSet({ directory, ...options })).toContainEqual(expect.stringContaining(reason));
  });

  it("rejects a candidate missing an unsigned but required artifact", async () => {
    const directory = await candidate();
    await rm(path.join(directory, `qrwarden-${version}-sbom.cdx.json`));

    expect(await verifySignedSet({ directory, ...options })).toContainEqual(
      expect.stringContaining("missing release artifact"),
    );
  });

  it("requires minisign before it will report a set as verified", async () => {
    const directory = await candidate();
    // Exercise the missing-binary branch even on a maintainer's signing machine.
    vi.stubEnv("PATH", directory);
    const errors = await verifySignedSet({ directory, ...options, verifySignatures: false });
    expect(errors).toContainEqual(expect.stringContaining("minisign is not available"));
  });

  it("rejects a malformed or re-commented signature file", async () => {
    const valid = signature("a", "0".repeat(64));
    const lines = valid.split("\n");
    for (const malformed of [
      valid.trimEnd(),
      valid + "\n",
      ...[0, 1, 2, 3].map((index) => lines.toSpliced(index, 0, "").join("\n")),
      lines.join("\r\n"),
    ]) {
      expect(parseSignature(malformed, "a.minisig").errors).toContainEqual(
        expect.stringContaining("expected exactly four lines"),
      );
    }
    expect(parseSignature("untrusted comment: x\nsig\n", "a.minisig").errors).toContainEqual(
      expect.stringContaining("expected exactly four lines"),
    );
    const wrongUntrusted = parseSignature(
      [
        "untrusted comment: signed by someone else",
        "c2ln",
        `trusted comment: QRWarden v${version} commit ${commit} file a sha256 ${"0".repeat(64)}`,
        "Z2xvYmFs",
        "",
      ].join("\n"),
      "a.minisig",
    );
    expect(wrongUntrusted.errors).toContainEqual(
      expect.stringContaining("untrusted comment must be exactly"),
    );
    expect(
      parseSignature(
        [
          "untrusted comment: QRWarden release signature",
          "c2ln",
          "trusted comment: release 0.1.0",
          "Z2xvYmFs",
          "",
        ].join("\n"),
        "a.minisig",
      ).errors,
    ).toContainEqual(expect.stringContaining("does not match the signature contract"));
  });
});

describe("Minisign executable and process checks", () => {
  it("checks a downloaded directory from a separate trusted checkout through the CLI", async () => {
    const calls = await fixtureTool();
    const checkout = await temporaryDirectory();
    const scripts = path.join(checkout, "scripts", "release");
    await mkdir(scripts, { recursive: true });
    for (const name of [
      "verify-unsigned-set", "verify-signed-set", "compare-release-candidates", "assemble-release-candidate",
      "generate-archive-manifest", "release-contract", "release-identity", "dist-archive", "reader-inventory",
    ]) {
      await copyFile(new URL(`../../scripts/release/${name}.mjs`, import.meta.url), path.join(scripts, name + ".mjs"));
    }
    await mkdir(path.join(checkout, "release"));
    await mkdir(path.join(checkout, "public", ".well-known"), { recursive: true });
    const signing = {
      minisignPublicKey: `untrusted comment: fixture only\n${publicKey}\n`,
      sha256Fingerprint: sha256(Buffer.from(publicKey, "base64")),
    };
    await writeFile(path.join(checkout, "package.json"), JSON.stringify({ version }));
    await writeFile(path.join(checkout, "release", "constants.json"), JSON.stringify({ signing }));
    await writeFile(path.join(checkout, "public", ".well-known", "qrwarden-release-key.pub"), signing.minisignPublicKey);

    // The trusted checkout can be reached through a symlinked ancestor.
    // A path-string entry-point guard would silently skip the entire check.
    const linkedScripts = path.join(checkout, "linked-scripts");
    await symlink(scripts, linkedScripts, "dir");
    const invoke = promisify(execFile);
    const { directory } = await unsignedCandidate();
    const unsigned = [path.join(linkedScripts, "verify-unsigned-set.mjs"), directory, commit, approvedManifestSha256, rebuiltDistSha256];
    await expect(invoke(process.execPath, unsigned, { cwd: checkout })).resolves.toMatchObject({
      stdout: `verified seven unsigned files for v${version} at commit ${commit}\n`,
    });
    await expect(invoke(process.execPath, [...unsigned.slice(0, -1), "0".repeat(64)], { cwd: checkout }))
      .rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("independent rebuild") });
    await expect(invoke(process.execPath, [...unsigned.slice(0, -2), "0".repeat(64), rebuiltDistSha256], { cwd: checkout }))
      .rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("independently approved") });
    expect(await calls()).toEqual([]);
    const args = [path.join(linkedScripts, "verify-signed-set.mjs"), await candidate(), commit, approvedManifestSha256];
    const result = await invoke(process.execPath, args, { cwd: checkout });
    expect(result.stdout).toBe(`verified the complete signed set for v${version} at commit ${commit}\n`);
    expect((await calls()).slice(1).every((args) => args[3] === publicKey)).toBe(true);
    await expect(invoke(process.execPath, [...args, "--skip-verification"], { cwd: checkout }))
      .rejects.toMatchObject({ code: 2, stderr: expect.stringContaining("QRWARDEN_MINISIGN_SHA256") });
    await expect(invoke(process.execPath, args.slice(0, -1), { cwd: checkout }))
      .rejects.toMatchObject({ code: 2, stderr: expect.stringContaining("independently-approved") });
    expect(await calls()).toHaveLength(5);
  });

  it.each([undefined, "A".repeat(64), "0".repeat(64)])(
    "rejects missing, malformed or mismatched executable pins before running the tool (%s)", async (digest) => {
      const calls = await fixtureTool();
      vi.stubEnv("QRWARDEN_MINISIGN_SHA256", digest);
      const errors = await verifySignedSet({ directory: await candidate(), ...options });
      expect(errors).toContainEqual(expect.stringContaining("QRWARDEN_MINISIGN_SHA256"));
      expect(await calls()).toEqual([]);
    },
  );

  it.each(["", "0.12\n", "minisign 0.11\n", "minisign 0.120\n", "minisign 0.12\nextra\n"])(
    "accepts no other version response (%j)", async (versionOutput) => {
      const calls = await fixtureTool({ versionOutput });
      const errors = await verifySignedSet({ directory: await candidate(), ...options });
      expect(errors).toContainEqual(expect.stringContaining("expected exactly minisign 0.12"));
      expect(await calls()).toEqual([["-v"]]);
    },
  );

  it.each([
    ["fail", "verification failed"],
    ["silent", "unexpected authenticated comment"],
    ["wrong-comment", "unexpected authenticated comment"],
    ["change-set", "release file changed during verification"],
    ["change-tool", "executable differs"],
  ] as const)("fails closed on %s", async (behavior, reason) => {
    await fixtureTool({ behavior });
    const errors = await verifySignedSet({ directory: await candidate(), ...options });
    expect(errors).toContainEqual(expect.stringContaining(reason));
  });
});

describe("minisign public-key argument", () => {
  const key = "RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3";

  it("strips the untrusted comment line the constants file carries", () => {
    // release/constants.json holds the public-key FILE body, comment included:
    // validate-release-constants.mjs tolerates the comment line and
    // validate-release-readiness.mjs byte-matches it against
    // .well-known/qrwarden-release-key.pub. `minisign -P` takes a bare key.
    expect(
      bareMinisignKey(`untrusted comment: QRWarden release key\n${key}\n`),
    ).toBe(key);
    expect(bareMinisignKey(`untrusted comment: x\r\n${key}\r\n`)).toBe(key);
  });

  it("passes a bare key through unchanged", () => {
    expect(bareMinisignKey(key)).toBe(key);
    expect(bareMinisignKey(`${key}\n`)).toBe(key);
  });
});
