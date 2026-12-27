import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { analyzeText } from "../../src/analyzer";
import { classifyIp, classifyLocalHostname } from "../../src/analyzer/ip";
import { IANA_SPECIAL_USE_DOMAINS } from "../../src/data/domainNamesSnapshot";
import { IANA_SPECIAL_PURPOSE_SNAPSHOT } from "../../src/data/ianaSpecialPurposeSnapshot";

describe("complete IANA special-purpose snapshot", () => {
  it("pins the complete IPv4 and IPv6 registries", () => {
    expect(IANA_SPECIAL_PURPOSE_SNAPSHOT).toMatchObject({
      sourceVersionV4: "2026-12-08",
      sourceVersionV6: "2025-10-09",
      sourceSha256V4: "eb6a86019369dfaa928ce6122a9ffa64a60478654ea3122efd146892695d955b",
      sourceSha256V6: "bf56772aef97fbf9b4a27c98b8511f2bb1ba96da4b9ccc12ab203a2496faba66",
      completeness: "complete",
    });
    expect(IANA_SPECIAL_PURPOSE_SNAPSHOT.ipv4).toHaveLength(27);
    expect(IANA_SPECIAL_PURPOSE_SNAPSHOT.ipv6).toHaveLength(26);
  });

  it.each([
    ["192.0.0.8", "IPv4 dummy address", false],
    ["192.0.0.9", "Port Control Protocol Anycast", true],
    ["192.0.0.171", "NAT64/DNS64 Discovery", false],
    ["192.31.196.1", "AS112-v4", true],
    ["100:0:0:1::1", "Dummy IPv6 Prefix", false],
    ["2001:30::1", "Drone Remote ID Protocol Entity Tags (DETs) Prefix", true],
    ["224.1.2.3", "Multicast", false],
    ["ff02::1", "Multicast", false],
  ] as const)("classifies %s using the longest matching pinned prefix", (address, category, reachable) => {
    expect(classifyIp(address)).toMatchObject({
      special: true,
      category,
      globallyReachable: reachable,
    });
  });

  it("leaves ordinary globally reachable addresses outside the special registries", () => {
    expect(classifyIp("8.8.8.8")).toMatchObject({
      special: false,
      globallyReachable: true,
    });
  });

  it("classifies the IPv4 address embedded in the NAT64 well-known prefix", () => {
    expect(classifyIp("[64:ff9b::a9fe:a9fe]")).toMatchObject({
      version: 6,
      special: true,
      globallyReachable: false,
      category: "NAT64: Link Local",
      mappedIpv4: {
        version: 4,
        canonical: "169.254.169.254",
        special: true,
        globallyReachable: false,
        category: "Link Local",
      },
    });

    expect(classifyIp("64:ff9b::808:808")).toMatchObject({
      special: true,
      globallyReachable: true,
      category: "IPv4-IPv6 Translat.",
      mappedIpv4: {
        canonical: "8.8.8.8",
        special: false,
        globallyReachable: true,
      },
    });
  });
});

describe("special-use hostname classification", () => {
  it("covers every vendored name and its subdomains without absorbing the separate ICANN rule", async () => {
    const csv = await readFile(new URL("../../data-src/iana/special-use-domain.csv", import.meta.url), "utf8");
    const names = csv.trimEnd().split("\r\n").slice(1).map((line) => line.split(/\.(?:,| )/u, 1)[0]!);
    expect(names).toHaveLength(43);
    expect([...IANA_SPECIAL_USE_DOMAINS.suffixes].sort()).toEqual(names.sort());
    expect(names).not.toContain("internal");
    for (const name of names) {
      const exact = classifyLocalHostname(name);
      expect(exact).not.toBeNull();
      expect(classifyLocalHostname("EXAMPLE." + name.toUpperCase() + ".")).toEqual(exact);
      expect(classifyLocalHostname(name + ".ordinary.org")).toBeNull();
      const report = analyzeText("https://service." + name + "/");
      expect(report.actionPolicy).toBe("confirm-web");
      expect(report.signals.map((signal) => signal.code)).toContain("local-or-special-destination");
    }
  });

  it("flags .internal names only on complete label boundaries", () => {
    for (const host of ["internal", "router.internal", "PRINTER.Internal."]) {
      const report = analyzeText("https://" + host + "/");
      expect(report.actionPolicy).toBe("confirm-web");
      expect(report.signals.map((s) => s.code)).toContain("local-or-special-destination");
      expect(report.displayFields.find((field) => field.id === "destination-category")?.value)
        .toBe("Private-use .internal (ICANN)");
    }
    expect(classifyLocalHostname("router.notinternal")).toBeNull();
    expect(classifyLocalHostname("router.internal.ordinary.org")).toBeNull();
  });

  it.each([
    ["router", "Dotless hostname"],
    ["service.onion", "IANA special-use onion"],
    ["name.test", "IANA special-use test"],
    ["resolver.arpa", "IANA special-use resolver.arpa"],
    ["9.3.3.3.3.eth-addr.arpa", "IANA special-use 9.3.3.3.3.eth-addr.arpa"],
    ["eap-noob.arpa", "IANA special-use eap-noob.arpa (deprecated)"],
    ["example.com.", "IANA special-use example.com"],
    ["printer.local", "Multicast DNS .local"],
    ["gateway.home.arpa", "Home network home.arpa"],
  ] as const)("classifies %s for explicit review", (hostname, category) => {
    expect(classifyLocalHostname(hostname)?.category).toBe(category);
  });

  it("leaves ordinary public hostnames and the DNS root outside special-use review", () => {
    expect(classifyLocalHostname("openai.com")).toBeNull();
    expect(classifyLocalHostname(".")).toBeNull();
  });
});
