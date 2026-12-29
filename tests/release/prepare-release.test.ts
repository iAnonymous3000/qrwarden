import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

import { parseSpecialUseDomains } from "../../scripts/build-data/domain-names.mjs";
import { datedChangelog, prepareRelease } from "../../scripts/release/prepare-release.mjs";
import {
  checkKeyFile, DEVELOPMENT_KEY_FILE, releaseKeyOwner, signingFromPublicKey, validatePrivacyNotice, validateReleaseConstants,
} from "../../scripts/release/release-identity.mjs";

const run = promisify(execFile);
const prepare = path.resolve(import.meta.dirname, "../../scripts/release/prepare-release.mjs");
const roots: string[] = [];
const domain = "scan.qrw-fixture.demo";
const roster = [
  { name: "Test One", email: "one@qrw-fixture.demo" },
  { name: "Test Two", email: "two@qrw-fixture.demo" },
];
// Synthetic wire-format bytes, Ed followed by 0..39. No signing keys or signatures.
const line = "RWQAAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYn";
const publicFile = "untrusted comment: fixture\n" + line + "\n";
const digest = "b6173afd6da4c23116f70b50357fc37efd64121ae450a14b6cf8b6557737fe63";
const changelog = "# Changes\n\n## [0.1.0] - Unreleased\n\n### Fixed\n\n- Correction.\n";
const publicPath = "public/.well-known/qrwarden-release-key.pub";

function pending() {
  return {
    schemaVersion: 1,
    product: { workingName: "QRWarden", workerName: "qrwarden" },
    cloudflare: { accountId: "0".repeat(32) },
    github: { owner: "fixture", repository: "qrwarden" },
    production: {
      canonicalDomain: "<SET_CANONICAL_PRODUCTION_DOMAIN>",
      dnsReleaseKeyOwner: "<SET_DNS_RELEASE_KEY_OWNER>",
    },
    maintainers: [
      { name: "<SET_MAINTAINER_ONE_NAME>", email: "<SET_MAINTAINER_ONE_EMAIL>" },
      { name: "<SET_MAINTAINER_TWO_NAME>", email: "<SET_MAINTAINER_TWO_EMAIL>" },
    ],
    signing: {
      minisignPublicKey: "<SET_MINISIGN_PUBLIC_KEY>",
      sha256Fingerprint: "<SET_MINISIGN_KEY_FINGERPRINT>",
    },
  };
}

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "qrwarden-settings-"));
  roots.push(root);
  const file = (name: string) => path.join(root, name);
  const read = (name: string) => readFile(file(name), "utf8");
  const write = (name: string, body: string) => writeFile(file(name), body);
  await mkdir(file("release"));
  await mkdir(file("public/.well-known"), { recursive: true });
  await write("release/constants.json", JSON.stringify(pending(), null, 2) + "\n");
  await write("release/cloudflare-baseline.json", '{"compatibilityDate":"2026-07-15"}\n');
  await write("package.json", '{"version":"0.1.0"}\n');
  await write("CHANGELOG.md", changelog);
  await write(publicPath, DEVELOPMENT_KEY_FILE);
  await write("people.json", JSON.stringify(roster));
  await write("input.pub", publicFile.replaceAll("\n", "\r\n"));
  const input = { domain, maintainers: file("people.json"), "public-key": file("input.pub") };
  return { root, file, read, write, input };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("release identity", () => {
  it("permits the development markers only in pairs and only for development", () => {
    const constants = pending();
    expect(validateReleaseConstants(constants, { development: true })).toEqual([]);
    expect(validateReleaseConstants(constants)).toHaveLength(8);
    constants.production.canonicalDomain = domain;
    constants.signing.sha256Fingerprint = digest;
    expect(validateReleaseConstants(constants, { development: true })).toHaveLength(2);
  });

  it("reports malformed settings without losing errors from unrelated fields", () => {
    expect(validateReleaseConstants(null)).toEqual(["constants must be an object"]);
    const issues = validateReleaseConstants({
      ...pending(), signing: null, github: { repository: "a".repeat(101) }, maintainers: [null, {}],
    }) as string[];
    expect(issues).toContain("signing must be an object");
    expect(issues).toContain("maintainers[0] must be an object");
    expect(issues).toContainEqual(expect.stringContaining("github.owner"));
    expect(issues).toContainEqual(expect.stringContaining("github.repository"));
  });

  it("requires a DNS hostname and leaves room for the derived TXT owner", () => {
    expect(releaseKeyOwner(domain)).toBe("_qrwarden-release-key." + domain);
    for (const bad of [
      "https://host.demo", "host.demo.", "Host.demo", "localhost", "test.invalid", "qrwarden.pages.dev",
      "preview.workers.dev", "example.com", "bad..demo", "test.demo:44", "x.".repeat(118) + "demo",
    ]) expect(() => releaseKeyOwner(bad)).toThrow();
  });

  it("keeps special-use and infrastructure names out of production", async () => {
    const csv = await readFile(new URL("../../data-src/iana/special-use-domain.csv", import.meta.url), "utf8");
    const { suffixes } = parseSpecialUseDomains(csv);
    for (const suffix of [...suffixes, "internal", "arpa"]) {
      expect(() => releaseKeyOwner("scan." + suffix), suffix).toThrow("custom hostname");
    }
    for (const valid of ["scan.local.demo", "notlocal.demo", "production.internal.demo"]) {
      expect(releaseKeyOwner(valid)).toBe("_qrwarden-release-key." + valid);
    }
    const constants = pending();
    constants.production = { canonicalDomain: "scan.home.arpa", dnsReleaseKeyOwner: "_qrwarden-release-key.scan.home.arpa" };
    expect(validateReleaseConstants(constants, { development: true })).toContainEqual(expect.stringContaining("custom hostname"));
  });

  it("hashes all decoded public bytes and ignores the comment in the digest only", () => {
    const signing = signingFromPublicKey(publicFile);
    expect(signing).toEqual({ minisignPublicKey: publicFile, sha256Fingerprint: digest });
    const renamed = publicFile.replace("fixture", "other");
    expect(signingFromPublicKey(renamed).sha256Fingerprint).toBe(digest);
    expect(() => checkKeyFile(signing, renamed)).toThrow("byte-match");
    expect(() => checkKeyFile(signing, publicFile.trim())).toThrow("byte-match");
    expect(() => checkKeyFile({ ...signing, sha256Fingerprint: "0".repeat(64) }, publicFile)).toThrow("does not match");
  });

  it("requires the public file format read by Minisign -p", () => {
    for (const bad of [
      line, publicFile + "\n", publicFile + line, publicFile.replace("RWQ", "RUQ"),
      publicFile.replace("fixture", "x".repeat(1024)), publicFile.replace("untrusted", "trusted"),
      publicFile.replace(line, line.slice(1)), publicFile.replaceAll("\n", "\r\n"), "not a key",
    ]) expect(() => signingFromPublicKey(bad)).toThrow("two-line");
  });

  it("rejects invalid or repeated public contacts without echoing the input", () => {
    for (const people of [
      [], [roster[0]], [roster[0], { name: "TEST ONE", email: "other@qrw-fixture.demo" }],
      [roster[0], { name: "Test Two", email: "one@qrw-fixture.demo" }],
      [roster[0], { name: "Test Two", email: "placeholder@example.com" }],
      [roster[0], { name: "Test Two", email: "two@qrw-fixture..demo" }],
      [roster[0], { name: "Test Two", email: "two..name@qrw-fixture.demo" }],
      [roster[0], { name: "Test Two", email: "o'neil@qrw-fixture.demo" }],
      [roster[0], { name: "Test Two", email: "*@qrw-fixture.demo" }],
      [roster[0], { name: "Test Two", email: "PRIVATE" }],
      [roster[0], { name: "Test Two", email: "two@qrw-fixture.demo", extra: true }],
    ]) {
      const errors = validateReleaseConstants({ ...pending(), maintainers: people }, { development: true }) as string[];
      expect(errors.length).toBeGreaterThan(0);
      expect(errors.join(" ")).not.toContain("PRIVATE");
    }
  });
});

describe("local release preparation", () => {
  it("previews the nine local files without changing bytes or choosing a date", async () => {
    const { root, read, input } = await fixture();
    const before = await readdir(root);
    const original = await read("release/constants.json");
    const proposal = await prepareRelease(root, input);
    expect(proposal.files).toHaveLength(10);
    expect(await readdir(root)).toEqual(before);
    expect(await read("release/constants.json")).toBe(original);
    expect(await read(publicPath)).toContain("UNCONFIGURED");
    expect(await read("CHANGELOG.md")).toBe(changelog);
  });

  it("prepares all eight Wrangler profiles and the same key bytes on repeat runs", async () => {
    const { root, read, input } = await fixture();
    const options = { ...input, write: true, date: "2028-02-29" };
    const first = await prepareRelease(root, options);
    expect(first.files).toHaveLength(11);
    expect(validateReleaseConstants(JSON.parse(await read("release/constants.json")))).toEqual([]);
    expect(await read(publicPath)).toBe(publicFile);
    expect(await read("CHANGELOG.md")).toBe(changelog.replace("Unreleased", "2028-02-29"));
    const files = (await readdir(root)).filter((name) => name.startsWith("wrangler."));
    expect(files).toHaveLength(8);
    expect(files).toContain("wrangler.bootstrap.jsonc");
    for (const file of files) {
      const config = JSON.parse(await read(file)) as Record<string, unknown>;
      expect(config.workers_dev).toBe(false);
      expect("assets" in config).toBe(!file.includes("triggers"));
      expect(config.preview_urls).toBe(/preview|release/.test(file));
      if (/preview|closed|bootstrap/.test(file)) expect(config.routes).toBeUndefined();
      else expect(config.routes).toEqual([{ pattern: domain, custom_domain: true }]);
    }
    expect((await prepareRelease(root, options)).files).toEqual([]);
    expect(await readdir(root)).not.toContainEqual(expect.stringMatching(/^\.release-prepare-/));
  });

  it("allows separate decisions without inventing missing public values", async () => {
    const { root, read, input } = await fixture();
    const result = await prepareRelease(root, { domain, write: true });
    expect(result.files).toHaveLength(9);
    expect(result.constants.signing).toEqual(pending().signing);
    expect(result.constants.maintainers).toEqual(pending().maintainers);
    expect(validateReleaseConstants(result.constants)).toHaveLength(6);
    await prepareRelease(root, { "public-key": input["public-key"], write: true });
    await prepareRelease(root, { maintainers: input.maintainers, write: true });
    expect(validateReleaseConstants(JSON.parse(await read("release/constants.json")))).toEqual([]);
    expect(await read("CHANGELOG.md")).toBe(changelog);
  });

  it("refuses an incomplete public roster and invalid dates before writing anything", async () => {
    const { root, read, write, input } = await fixture();
    const before = await read("release/constants.json");
    await expect(prepareRelease(root, { ...input, date: "2026-13-09", write: true })).rejects.toThrow("invalid release date");
    await write("people.json", JSON.stringify(pending().maintainers));
    await expect(prepareRelease(root, { ...input, write: true })).rejects.toThrow("placeholder");
    expect(await read("release/constants.json")).toEqual(before);
    expect((await readdir(root)).some((p) => p.startsWith("wrangler."))).toBe(false);
    expect(await read(publicPath)).toContain("UNCONFIGURED");
  });

  it("cannot use initial setup to replace a previously configured public key", async () => {
    const { root, read, write, input } = await fixture();
    await prepareRelease(root, { ...input, write: true });
    const before = await read("release/constants.json");
    await write("input.pub", publicFile.replace(line, "RWQBAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4fICEiIyQlJico"));
    await expect(prepareRelease(root, { ...input, write: true })).rejects.toThrow("Rotation");
    expect(await read("release/constants.json")).toEqual(before);
    expect(await read(publicPath)).toBe(publicFile);
  });

  it("will not overwrite locally edited profiles or public key files", async () => {
    const { root, read, write, input } = await fixture();
    await prepareRelease(root, { ...input, write: true });
    const original = await read("release/constants.json");
    await write("wrangler.jsonc", "local edit");
    const options = { ...input, domain: "different.qrw-fixture.demo", write: true };
    await expect(prepareRelease(root, options)).rejects.toThrow("Review local changes");
    expect(await read("wrangler.jsonc")).toBe("local edit");
    await write(publicPath, "another edit");
    await expect(prepareRelease(root, options)).rejects.toThrow("Review local changes");
    expect(await read(publicPath)).toBe("another edit");
    expect(await read("release/constants.json")).toBe(original);
  });

  it("keeps the development key marker out of real releases", () => {
    const signing = pending().signing;
    expect(() => checkKeyFile(signing, DEVELOPMENT_KEY_FILE, { development: true })).not.toThrow();
    expect(() => checkKeyFile(signing, publicFile, { development: true })).toThrow("development key marker");
    expect(() => checkKeyFile(signing, DEVELOPMENT_KEY_FILE)).toThrow("two-line");
  });

  it("leaves the entire set alone if any planned output is a symbolic link", async () => {
    const { root, file, input, read } = await fixture();
    const before = await read("release/constants.json");
    await symlink(file("input.pub"), file("wrangler.triggers.closed.jsonc"));
    await expect(prepareRelease(root, { ...input, write: true })).rejects.toThrow("regular file");
    expect(await read("release/constants.json")).toBe(before);
    expect(await read(publicPath)).toContain("UNCONFIGURED");
  });

  it("only dates a unique matching pending heading or accepts the same reviewed date", () => {
    const date = "2028-02-29";
    const dated = datedChangelog(changelog, "0.1.0", date);
    expect(datedChangelog(dated, "0.1.0", date)).toBe(dated);
    expect(() => datedChangelog(dated, "0.1.0", "2028-03-01")).toThrow("existing release date");
    expect(() => datedChangelog(changelog, "0.1.0", "2026-02-29")).toThrow("invalid release date");
    expect(() => datedChangelog(changelog + changelog, "0.1.0", date)).toThrow("exactly one");
  });

  it("the CLI rejects missing or repeated flags and uses a dry run by default", async () => {
    await expect(run(process.execPath, [prepare, "--write"])).rejects.toThrow("release:prepare");
    await expect(run(process.execPath, [prepare, "--domain", domain, "--domain", domain])).rejects.toThrow("release:prepare");
    const preview = await run(process.execPath, [prepare, "--domain", domain]);
    expect(preview.stdout).toContain("Preview only. No files changed.");
  });
});

describe("canonical privacy disclosures", () => {
  const notice = [
    "## Canonical service", "", "| Disclosure | Details |", "| --- | --- |",
    "| Effective date | 2028-02-29 |",
    "| Responsible operator or controller | Test operator |",
    "| Hosting provider | Test provider |",
    "| Request metadata handling and retention | Test retention |",
    "| Privacy rights and requests | Test process |",
    "| Privacy contact | [Form](https://example.org/contact) |",
    "", "## Boundaries",
  ].join("\n");

  it("requires a single completed notice and a real calendar date", () => {
    expect(validatePrivacyNotice(notice)).toEqual([]);
    expect(validatePrivacyNotice(notice.replaceAll("\n", "\r\n"))).toEqual([]);
    expect(validatePrivacyNotice(notice.replace("2028", "2027"))).toHaveLength(1);
    expect(validatePrivacyNotice(notice + "\n" + notice)).toHaveLength(1);
    expect(validatePrivacyNotice(notice.replace("## Canonical service", "## Development"))).toHaveLength(1);
  });

  it.each(["", "Pending", "TBD", "<SET_OPERATOR>", "TODO"])("rejects an incomplete row %s", (value) => {
    expect(validatePrivacyNotice(notice.replace("Test operator", value))).toHaveLength(1);
  });

  it("does not accept unrelated or duplicate rows as a disclosure", () => {
    const row = "| Hosting provider | Test provider |";
    expect(validatePrivacyNotice(notice.replace(row, "") + "\n" + row)).toHaveLength(1);
    expect(validatePrivacyNotice(notice.replace(row, row + "\n" + row))).toHaveLength(1);
  });
});
