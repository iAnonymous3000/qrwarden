import { describe, expect, it } from "vitest";
import { analyzeDecodeResult, analyzeText } from "../../src/analyzer";
import { COPY } from "../../src/copy";
import { reportAsText } from "../../src/render/reportText";

const TEXT_FIXTURES: readonly string[] = [
  // Spends the shared report budget before the last rows, so the
  // incomplete-report title is exercised alongside the rest of the table.
  `http://a.com:${"0".repeat(2035)}80/${"1".repeat(2047)}?${"%01".repeat(256)}=X#${"%01".repeat(255)}=X`,
  "https://accounts.google.test._.evil.example/login",
  // Delimiters present but parsing to zero names, in both branches.
  "https://openai.com/?&",
  `https://pay.north-lot.pages.dev/?t=${"x".repeat(2048)}`,
  "https://openai.com/#&",
  "http://user@127.0.0.1:8443/path?token=1#state=2",
  "https://bücher.example/path#frag",
  "https://bit.ly/abc",
  "https://sites.google.com/view/example",
  "bit.ly/example",
  "https://ordinary-site.org/reading list",
  "Read https://example.org/",
  "tg://login",
  "sgnl://linkdevice",
  "https://example.com./",
  "http://ex ample.com/a",
  // Latin and Cyrillic in one label: mixed writing systems.
  "https://aб.example/",
  // All-Cyrillic label whose confusable skeleton is ASCII "payp".
  "https://раур.com/",
  // Zero-width space after the authority: hidden or control character, and
  // the browser's percent-encoding of it is a material rewrite.
  "https://example.com/tail\u200b",
  "https://example.com/a\\b",
  // C0 control inside the host: forbidden character in the authority.
  "http://exa\u0001mple.com/a",
  [
    "BEGIN:VCARD",
    "VERSION:4.0",
    "FN:Alice Example",
    "N:Example;Alice",
    "ORG:Example Co",
    "TITLE:Engineer",
    "TEL:+15551234567",
    "EMAIL:alice@example.com",
    "ADR:;;1 Main St;;;;",
    "NOTE:hello",
    "END:VCARD",
  ].join("\r\n"),
  [
    "BEGIN:VCARD",
    "VERSION:2.1",
    "FN:Minimal",
    "N:Minimal;;;;",
    "END:VCARD",
  ].join("\r\n"),
  "MECARD:N:Example,Alice;TEL:+15551234567;EMAIL:alice@example.com;;",
  "WIFI:T:WPA;S:Cafe;P:secret;H:true;;",
  "WIFI:T:WPA2-EAP;S:Corp;E:TTLS;PH2:MSCHAPV2;A:anonymous;I:alice;P:secret;;",
  "WIFI:T:WPA2-EAP;S:Legacy;H:MSCHAPV2;;",
  [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "SUMMARY:Offsite",
    "DTSTART:20260801T090000Z",
    "DTEND:20260801T100000Z",
    "LOCATION:Room 1",
    "DESCRIPTION:Agenda",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\n"),
  "sms:+15551234?body=Meet%20at%20noon",
  "SMSTO:+15551234:Meet at noon",
  "mailto:alice@example.com?subject=Hi&body=See%20you",
  "mailto:?to=alice@example.com&cc=bob@example.com&bcc=carol@example.com",
  "tel:+15551234567",
  "geo:37.7,-122.4",
  "otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP",
  "otpauth://hotp/Example:alice?secret=JBSWY3DPEHPK3PXP&counter=0",
  "DPP:C:81/1;K:0123456789abcdef;;",
  "bitcoin:bc1qexample",
  "myapp:open?x=1",
  "foo:",
  "plain text payload",
  "",
];

function fixtureReports() {
  return [
    ...TEXT_FIXTURES.map((text) => analyzeText(text)),
    analyzeDecodeResult({
      rawBytes: { byteLength: 4, hex: "938c8b9e" },
      contentType: "Text",
      decoding: {
        kind: "text",
        text: "\u0093\u008c\u008b\u009e",
        encoding: "iso-8859-1",
        possibleShiftJis: "東京",
        eci: null,
      },
    }),
    analyzeText("structured payload", "GS1"),
    analyzeText("structured payload", "ISO15434"),
    analyzeDecodeResult({
      rawBytes: { byteLength: 3, hex: "00ff7f" },
      contentType: "Text",
      decoding: { kind: "binary", reason: "no text decoding", eci: null },
    }),
    analyzeDecodeResult({
      rawBytes: { byteLength: 4, hex: "636166e9" },
      contentType: "Text",
      decoding: {
        kind: "text",
        text: "café",
        encoding: "iso-8859-1",
        eci: null,
      },
    }),
  ];
}

describe("analyzer evidence in the English interface", () => {
  it("describes each signal consistently in the report and glossary", () => {
    const signals = fixtureReports().flatMap((report) => report.signals);
    expect(new Set(signals.map((signal) => signal.code))).toEqual(new Set(Object.keys(COPY.signalGlossary)));
    for (const { code, title } of signals) {
      expect(COPY.signalGlossary[code].title).toBe(title);
    }
  });

  it("preserves report labels, disclosures and limitations for each payload family", () => {
    for (const report of fixtureReports()) {
      const text = reportAsText({
        report, kindLabel: COPY.kindLabels[report.kind], statusHeading: "Review",
      });
      for (const field of report.displayFields) {
        expect(field.label.trim()).not.toBe("");
        const label = field.id === "original" && report.kind === "web-url"
          ? COPY.reportAddressSummary : field.label;
        expect(text).toContain("- " + label + ": ");
        if (field.sensitive || field.reportPolicy !== "safe") {
          expect(text).toContain("- " + label + ": " + COPY.reportHiddenValue);
        }
      }
      for (const statement of report.limitations) expect(text).toContain(statement);
    }
  });
});
