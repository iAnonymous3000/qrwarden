import { describe, expect, it } from "vitest";
import { analyzeText, type AnalysisReport } from "../../src/analyzer";
import { reportAsText } from "../../src/render/reportText";

function summary(report: AnalysisReport): string {
  return reportAsText({ report, statusHeading: "Review", kindLabel: report.kind });
}

const address = "https://books.example.org/reading?title=PRIVATE#chapter";
describe("context without implicit actions", () => {
  it.each([
    "Book club " + address,
    "URL:" + address,
    "MEBKM:TITLE:Books;URL:" + address + ";;",
    "MECARD:N:Sam;URL:" + address + ";;",
    ["BEGIN:VCARD", "VERSION:4.0", "FN:Sam", "URL:" + address, "END:VCARD"].join("\r\n"),
    ["BEGIN:VCALENDAR", "BEGIN:VEVENT", "SUMMARY:Books", "URL:" + address, "END:VEVENT", "END:VCALENDAR"].join("\r\n"),
  ])("offers a hidden host and never an open action for %s", (text) => {
    const report = analyzeText(text);
    expect(report.signals.find((s) => s.code === "embedded-address")?.privateHosts)
      .toEqual(["books.example.org"]);
    expect(report.actionPolicy).toBe("inspect-only");
    expect(report.canonicalHref).toBeUndefined();
    expect(summary(report)).not.toMatch(/books\.example|PRIVATE|chapter/);
  });

  it("only permits a confirmation for the outer link and decodes a parameter once", () => {
    const outer = "https://outer.net/page?next=" + encodeURIComponent(address);
    const report = analyzeText(outer);
    expect(report.actionPolicy).toBe("confirm-web");
    expect(report.canonicalHref).toBe(outer);
    expect(report.signals[0]?.privateHosts).toEqual(["books.example.org"]);
    expect(summary(report)).not.toMatch(/books\.example|PRIVATE|chapter/);
    const twice = analyzeText("https://outer.net/?x=" + encodeURIComponent(encodeURIComponent(address)));
    expect(twice.signals.some((s) => s.code === "embedded-address")).toBe(false);
  });

  it("caps the preview at three hosts and explains omissions", () => {
    const report = analyzeText([1, 2, 3, 4, 5].map((n) => "https://item" + n + ".example.org").join(" "));
    const signal = report.signals[0];
    expect(signal?.privateHosts).toEqual(["item1.example.org", "item2.example.org", "item3.example.org"]);
    expect(signal?.detail).toContain("2 more addresses");
    expect(summary(report)).not.toContain("item1");
  });

  it.each(["WIFI:S:Books;T:WPA;P:" + address + ";;", "Only https://", "www.example.org"])(
    "does not search protected fields or guess absent hosts and protocols", (text) => {
      expect(analyzeText(text).signals.some((s) => s.code === "embedded-address")).toBe(false);
    },
  );

  it.each([
    ["tg://login", "possible-sign-in"],
    ["sgnl://linkdevice", "possible-device-link"],
  ])("describes a possible request for %s and exports no parameters", (prefix, code) => {
    for (const suffix of ["", "?example=LOCAL_TEST", "#LOCAL_TEST"]) {
      const report = analyzeText(prefix + suffix);
      expect(report.actionPolicy).toBe("inspect-only");
      expect(report.signals[0]?.code).toBe(code);
      expect(report.displayFields.find((field) => field.id === "original")?.masked).toBe(true);
      expect(summary(report)).not.toContain("LOCAL_TEST");
    }
    expect(analyzeText(prefix + ".example").signals.some((s) => s.code === code)).toBe(false);
  });
});
