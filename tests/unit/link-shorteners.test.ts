import { describe, expect, it } from "vitest";

import { analyzeText } from "../../src/analyzer";
import { matchLinkShortener } from "../../src/analyzer/linkShorteners";
import { LINK_SHORTENERS } from "../../src/data/domainNamesSnapshot";

describe("link shortener matching", () => {
  it("keeps every reviewed service within its domain boundary, including legacy shorteners", () => {
    for (const domain of LINK_SHORTENERS) {
      expect(matchLinkShortener(domain)).toBe(domain);
      expect(matchLinkShortener("www." + domain + ".")).toBe(domain);
      expect(matchLinkShortener(domain + ".example.org")).toBeNull();
      const report = analyzeText("https://" + domain + "/abc");
      expect(report.actionPolicy).toBe("confirm-web");
      const detail = report.signals.find((item) => item.code === "link-shortener")?.detail;
      expect(detail).toContain("cannot tell whether this address redirects");
    }
  });
  it("matches exact hosts, subdomains, trailing dots, and mixed case", () => {
    expect(matchLinkShortener("bit.ly")).toBe("bit.ly");
    expect(matchLinkShortener("www.bit.ly")).toBe("bit.ly");
    expect(matchLinkShortener("BIT.LY.")).toBe("bit.ly");
    expect(matchLinkShortener("tinyurl.com")).toBe("tinyurl.com");
  });

  it("never matches lookalike or unrelated hosts", () => {
    expect(matchLinkShortener("bit.ly.example.com")).toBeNull();
    expect(matchLinkShortener("notbit.ly")).toBeNull();
    expect(matchLinkShortener("example.com")).toBeNull();
    expect(matchLinkShortener("")).toBeNull();
  });

  it.each(["t.co", "qrco.de"])("requires confirmation and names the shortening service %s", (host) => {
    const report = analyzeText(`https://${host}/AbCdEf`);
    const shortener = report.signals.find((item) => item.code === "link-shortener");
    expect(shortener?.level).toBe("review");
    expect(shortener?.detail).toContain(host);
    expect(report.actionPolicy).toBe("confirm-web");
  });

  it("does not classify IP destinations as shorteners", () => {
    const report = analyzeText("http://127.0.0.1/abc");
    expect(report.signals.some((item) => item.code === "link-shortener")).toBe(false);
  });
});
