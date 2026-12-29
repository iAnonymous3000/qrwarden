import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import status from "../../release/data-status.json";
import {
  buildDomainNamesSnapshot,
  parseProjectDomains,
  parseSpecialUseDomains,
  verifyDomainReview,
  verifyDomainStatus,
} from "../../scripts/build-data/domain-names.mjs";
import {
  buildIanaSpecialPurposeSnapshot,
  parseCsv,
  parseRegistryUpdated,
  parseSpecialPurposeRegistry,
} from "../../scripts/build-data/iana-special-purpose.mjs";
import {
  buildPublicSuffixSnapshot,
  parsePublicSuffixList,
} from "../../scripts/build-data/public-suffix.mjs";
import { writeGeneratedFile } from "../../scripts/build-data/shared.mjs";
import { buildUnicodeSnapshot } from "../../scripts/build-data/unicode.mjs";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })),
  );
});

function pslFixture(privateRules = "private.test\n*.private.test\n!city.private.test") {
  return [
    "// VERSION: 2026-07-15_00-00-00_UTC",
    `// COMMIT: ${"a".repeat(40)}`,
    "// ===BEGIN ICANN DOMAINS===",
    "com",
    "*.ck",
    "!www.ck",
    "公司.cn",
    "// ===END ICANN DOMAINS===",
    "// ===BEGIN PRIVATE DOMAINS===",
    privateRules,
    "// ===END PRIVATE DOMAINS===",
    "",
  ].join("\n");
}

const specialHeader = [
  "Address Block",
  "Name",
  "RFC",
  "Allocation Date",
  "Termination Date",
  "Source",
  "Destination",
  "Forwardable",
  "Globally Reachable",
  "Reserved-by-Protocol",
].join(",");

describe("pinned data generation", () => {
  it("verifies the current generated snapshots without changing them", async () => {
    const pslUrl = new URL("../../src/data/publicSuffixSnapshot.ts", import.meta.url);
    const ianaUrl = new URL("../../src/data/ianaSpecialPurposeSnapshot.ts", import.meta.url);
    const domainsUrl = new URL("../../src/data/domainNamesSnapshot.ts", import.meta.url);
    const unicodeUrl = new URL("../../src/data/unicodeSnapshot.ts", import.meta.url);
    const before = await Promise.all([
      readFile(pslUrl),
      readFile(ianaUrl),
      readFile(domainsUrl),
      readFile(unicodeUrl),
    ]);

    const [psl, iana, domains, unicode] = await Promise.all([
      buildPublicSuffixSnapshot({ check: true }),
      buildIanaSpecialPurposeSnapshot({ check: true }),
      buildDomainNamesSnapshot({ check: true }),
      buildUnicodeSnapshot({ check: true }),
    ]);

    expect(psl).toMatchObject({
      sourceVersion: "2026-12-23_14-22-00_UTC",
      sourceCommit: "fb7b2f6c14cfb03225337305b59adbc9a0fadc1e",
    });
    expect(psl.provenance.license).toMatchObject({
      expression: "MPL-2.0",
      sha256: "66a3107d5ad6a058aab753eaac2047ccb2ed0e39465dd0fe5844da3e300d5172",
    });
    expect(iana.ipv4).toHaveLength(27);
    expect(iana.ipv6).toHaveLength(26);
    expect(iana.provenance).toMatchObject({
      sourceSetSha256: "3536a6212d53758b4f7cd3fc31f2166e4df2b72b23dd4e7a02de8dd83bcba635",
      license: {
        expression: "CC0-1.0",
        sha256: "a2010f343487d3f7618affe54f789f5487602331c0a8d03f49e9a7c547cf0499",
      },
    });
    expect(domains.iana).toMatchObject({
      captured: "2026-12-27",
      sourceLastModified: "2026-12-10",
      sha256: "f105b9578569ce66c363127a0a0cfe0caa838dbfe920441b82112c6c064f9e68",
      license: iana.provenance.license,
    });
    expect(domains.suffixes).toHaveLength(43);
    expect(domains.deprecated).toEqual(["eap-noob.arpa"]);
    expect(domains.project).toMatchObject({
      reviewed: "2026-12-27",
      sha256: "3f068603627576763183dd74b6ded214cb0e8ef8a2ec7fff36ba0a2bb32b262b",
      publishingHosts: { sha256: "0bc29152bdb8944387c290d51330d3b48af636765daaf4706ac0b9375ab3b831" },
    });
    expect(domains.shorteners).toHaveLength(23);
    expect(domains.publishingHosts).toEqual(["docs.google.com", "linktr.ee", "sharepoint.com", "sites.google.com"]);
    expect(unicode).toMatchObject({
      sourceSetSha256: "0b98ba743b2ad8b628ca0366802653154ecd7f528125641dadec73f6b0b4aa35",
      packedByteLength: 146_647,
    });
    const after = await Promise.all([
      readFile(pslUrl),
      readFile(ianaUrl),
      readFile(domainsUrl),
      readFile(unicodeUrl),
    ]);
    expect(after).toEqual(before);
  });

  it("makes check mode fail without rewriting a stale output", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "qrwarden-data-check-"));
    temporaryDirectories.push(directory);
    const output = pathToFileURL(path.join(directory, "snapshot.ts"));
    await writeFile(output, "stale\n");

    await expect(writeGeneratedFile(output, "expected\n", true)).rejects.toThrow(
      "is not the deterministic generated output",
    );
    await expect(readFile(output, "utf8")).resolves.toBe("stale\n");
  });

  it("binds the release dates and hashes to the domain registry and review evidence", async () => {
    const domains = await buildDomainNamesSnapshot({ check: true });
    expect(() => verifyDomainStatus(status, domains)).not.toThrow();
    for (const changed of [
      { ianaSpecialUseDomains: { ...status.ianaSpecialUseDomains, captured: "2026-12-28" } },
      { ianaSpecialUseDomains: { ...status.ianaSpecialUseDomains, sourceSha256: "1".repeat(64) } },
      { linkShorteners: { ...status.linkShorteners, reviewed: "2026-12-28" } },
      { linkShorteners: { ...status.linkShorteners, sourceSha256: "1".repeat(64) } },
      { linkShorteners: { ...status.linkShorteners, reviewSha256: "1".repeat(64) } },
    ]) {
      expect(() => verifyDomainStatus({ ...status, ...changed }, domains)).toThrow("does not match provenance");
    }
  });
});

describe("Public Suffix List parser", () => {
  it("separates ICANN and PRIVATE exact, wildcard, and exception rules", () => {
    const parsed = parsePublicSuffixList(pslFixture());

    expect(parsed.icannRules).toEqual(["com", "xn--55qx5d.cn"]);
    expect(parsed.wildcardRules).toEqual(["*.ck"]);
    expect(parsed.exceptionRules).toEqual(["!www.ck"]);
    expect(parsed.privateRules).toEqual(["private.test"]);
    expect(parsed.privateWildcardRules).toEqual(["*.private.test"]);
    expect(parsed.privateExceptionRules).toEqual(["!city.private.test"]);
  });

  it("fails closed on duplicate, malformed, or truncated source data", () => {
    expect(() => parsePublicSuffixList(pslFixture("private.test\nprivate.test"))).toThrow(
      "duplicates private.test",
    );
    expect(() => parsePublicSuffixList(pslFixture("bad domain"))).toThrow(
      "invalid rule syntax",
    );
    expect(() => parsePublicSuffixList(pslFixture("_bad.private.test"))).toThrow(
      "invalid label",
    );
    expect(() => parsePublicSuffixList(pslFixture(" private.test"))).toThrow(
      "surrounding whitespace",
    );
    expect(() => parsePublicSuffixList(pslFixture("!orphan.private.test"))).toThrow(
      "has no matching wildcard rule",
    );
    expect(() =>
      parsePublicSuffixList(pslFixture().replace("// ===END PRIVATE DOMAINS===\n", "")),
    ).toThrow("missing or truncates a required section");
  });
});

describe("IANA registry parser", () => {
  it("preserves deprecated domains and orders exact suffixes most specific first", () => {
    const csv = "Name,Reference\r\nexample.,[RFC 1]\r\nold.example. (DEPRECATED),[RFC 2]\r\n";
    expect(parseSpecialUseDomains(csv)).toEqual({
      suffixes: ["old.example", "example"], deprecated: ["old.example"],
    });
  });

  it.each([
    "Domain,Reference\nexample.,[RFC 1]\n",
    "\uFEFFName,Reference\nexample.,[RFC 1]\n",
    "Name,Reference\nexample.,[RFC 1]\nexample. (DEPRECATED),[RFC 2]\n",
    "Name,Reference\nexample,[RFC 1]\n",
    "Name,Reference\nexam..ple.,[RFC 1]\n",
    "Name,Reference\nexample. (unknown),[RFC 1]\n",
    "Name,Reference\nexample.,\n",
  ])("declines an ambiguous or invalid special-use table %s", (csv) => {
    expect(() => parseSpecialUseDomains(csv)).toThrow();
  });

  it("parses quoted commas/newlines and rejects malformed CSV quoting", () => {
    expect(parseCsv('one,two\r\n"a,b","line 1\r\nline 2"\r\n')).toEqual([
      ["one", "two"],
      ["a,b", "line 1\nline 2"],
    ]);
    expect(() => parseCsv('one,two\r\n"unterminated,value\r\n')).toThrow(
      "ends inside a quoted field",
    );
    expect(() => parseCsv("one,two\rbare")).toThrow("bare carriage return");
  });

  it("expands multi-prefix rows and preserves the registry name and reachability", () => {
    const source = [
      specialHeader,
      '"192.0.0.170/32, 192.0.0.171/32",NAT64/DNS64 Discovery,[RFC7050],2013-02,N/A,True,True,False,False [1],False',
      "",
    ].join("\r\n");

    expect(parseSpecialPurposeRegistry(source, 4)).toEqual([
      {
        prefix: "192.0.0.170",
        bits: 32,
        numeric: 3_221_225_642n,
        category: "NAT64/DNS64 Discovery",
        globallyReachable: false,
      },
      {
        prefix: "192.0.0.171",
        bits: 32,
        numeric: 3_221_225_643n,
        category: "NAT64/DNS64 Discovery",
        globallyReachable: false,
      },
    ]);
  });

  it("fails closed on invalid booleans, unaligned prefixes, and ambiguous XML versions", () => {
    const invalidBoolean = [
      specialHeader,
      "192.0.2.0/24,Documentation,[RFC5737],2010-01,N/A,True,True,True,Maybe,False",
      "",
    ].join("\r\n");
    expect(() => parseSpecialPurposeRegistry(invalidBoolean, 4)).toThrow(
      "invalid boolean value",
    );

    const unaligned = [
      specialHeader,
      "192.0.2.1/24,Documentation,[RFC5737],2010-01,N/A,True,True,True,False,False",
      "",
    ].join("\r\n");
    expect(() => parseSpecialPurposeRegistry(unaligned, 4)).toThrow("not network-aligned");
    expect(() =>
      parseRegistryUpdated(
        "<registry><updated>2025-01-01</updated><updated>2025-01-02</updated></registry>",
        "fixture",
      ),
    ).toThrow("exactly one updated date");
  });
});

describe("project link service lists", () => {
  it.each(["example.org\nexample.org\n", "z.org\na.org\n", "https://example.org/\n",
    "org\n", ".example.org\n", "Example.org\n", "example.org\r\n", "example.org"])(
    "requires a canonical sorted set of domain names in %s",
    (text) => expect(() => parseProjectDomains(text)).toThrow(),
  );

  it("requires the review date and separate, complete evidence for both sets", () => {
    const review = "Reviewed 2026-12-27 UTC.\n| `a.org` | [Source](https://a.org/) |\n" +
      "## Shared publishing hosts\n| `b.org` | [Source](https://b.org/) |\n";
    const date = "2026-12-27";
    expect(() => verifyDomainReview(review, date, ["a.org"], ["b.org"])).not.toThrow();
    expect(() => verifyDomainReview(review, "2026-12-28", ["a.org"], ["b.org"])).toThrow("date");
    expect(() => verifyDomainReview(review, date, ["a.org", "b.org"], [])).toThrow("evidence");
    expect(() => verifyDomainReview(review, date, ["a.org"], ["b.org", "c.org"])).toThrow("evidence");
    expect(() => verifyDomainReview(review.replace("https://", ""), date, ["a.org"], ["b.org"])).toThrow("evidence");
    expect(() => verifyDomainReview(review.replaceAll("b.org", "a.org"), date, ["a.org"], ["a.org"])).toThrow("both");
  });
});
