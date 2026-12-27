import { describe, expect, it } from "vitest";

import { analyzeDecodeResult, analyzeText } from "../../src/analyzer";
import { ANALYZER_LIMITS, ReportFields } from "../../src/analyzer/limits";
import { createReport } from "../../src/analyzer/report";
import { COPY } from "../../src/copy";
import {
  reportAsText,
  reviewedUrlSummary,
} from "../../src/render/reportText";

describe("report text rendering", () => {
  it.each([
    ["https://catalogue.example.com@books.example.org/t?query=CANARY", "books[.]example[.]org"],
    ["https://bit.ly/SAMPLE", "bit[.]ly"],
    ["https://xn--col-9la.example.org/", "xn--col-9la[.]example[.]org"],
    ["http://[::1]:8080/private", "[::1]"],
    ["http://127.0.0.1:8181/", "127[.]0[.]0[.]1"],
    ["https://pay.north-lot.pages.dev/?next=https://hidden.example.org/", "pay[.]north-lot[.]pages[.]dev"],
  ])("breaks link syntax even in review notes for %s", (original, site) => {
    const report = analyzeText(original);
    const summary = reportAsText({ report, kindLabel: "Web link", statusHeading: "Review" });
    expect(summary).toContain("- First site: " + site);
    expect(summary).not.toMatch(/https?:\/\/|example\.org|bit\.ly|pages\.dev|127\.0|catalogue|CANARY|SAMPLE|private|hidden\[\.\]example/iu);
    expect(report.canonicalHref).toBe(new URL(original).href);
    expect(report.displayFields.find((field) => field.id === "original")?.value).toBe(original);
  });

  it("keeps a possible Japanese reading private and never acts on a Kanji interpretation", () => {
    const base = { contentType: "Text", rawBytes: { byteLength: 4, hex: "938c8b9e" } };
    const report = analyzeDecodeResult({
      ...base,
      decoding: {
        kind: "text", encoding: "iso-8859-1", eci: null,
        text: "\u0093\u008c\u008b\u009e", possibleShiftJis: "東京",
      },
    });
    expect(report.actionPolicy).toBe("inspect-only");
    expect(report.displayFields[1]).toMatchObject({
      value: "東京", masked: true, sensitive: true, reportPolicy: "hidden",
    });
    expect(reportAsText({ report, kindLabel: "Text", statusHeading: COPY.inspectOnlyHeading }))
      .not.toContain("東京");
    const inert = analyzeDecodeResult({
      ...base,
      decoding: { kind: "text", encoding: "shift_jis", eci: null, text: "https://example.com/" },
    });
    expect(inert.actionPolicy).toBe("inspect-only");
    expect(inert.canonicalHref).toBeUndefined();
  });

  it("labels a redacted address honestly and accounts for text before @ without exporting it", () => {
    const report = analyzeText("https://catalogue.example.com@books.example.org/shelf?name=reader#bookmark");
    const text = reportAsText({ report, kindLabel: "Web link", statusHeading: COPY.inspectOnlyHeading });
    expect(text).toContain(`- ${COPY.reportAddressSummary}: HTTPS · books[.]example[.]org/`);
    expect(text).toContain(COPY.reportBeforeAtHidden);
    expect(text).not.toMatch(/Original QR content:|catalogue|shelf|reader|bookmark/);
  });

  it("renders kind, status, signals, and fields as labelled plain text", () => {
    const report = analyzeText("http://127.0.0.1/login");
    const text = reportAsText({
      report,
      kindLabel: "Web link",
      statusHeading: COPY.reviewHeading,
    });

    expect(text.startsWith(COPY.reportTitle)).toBe(true);
    expect(text).toContain("Kind: Web link");
    expect(text).toContain(`Status: ${COPY.reviewHeading}`);
    expect(text).toContain(`[${COPY.signalNeedsReview}] Unencrypted HTTP`);
    expect(text).toContain("- First site: 127[.]0[.]0[.]1");
    expect(text).toContain(`Analyzer: ${report.analyzerVersion}`);
  });

  it("never includes sensitive field values", () => {
    const report = analyzeText(
      "WIFI:T:WPA;S:Private Test;P:correct horse battery staple;;",
    );
    const sensitiveValues = report.displayFields
      .filter((field) => field.sensitive)
      .map((field) => field.actionValue);
    expect(sensitiveValues.length).toBeGreaterThan(0);

    const text = reportAsText({
      report,
      kindLabel: "Wi-Fi details",
      statusHeading: COPY.inspectOnlyHeading,
    });

    for (const value of sensitiveValues) {
      expect(text).not.toContain(value);
    }
    expect(text).toContain(COPY.reportHiddenValue);
    // The SSID identifies a household or venue. Export only its label.
    expect(text).not.toContain("Private Test");
    expect(text).toContain(`- Network name (SSID): ${COPY.reportHiddenValue}`);
  });

  it.each([
    ["mailto:PRIVATE@example.org?cc=PRIVATE&bcc=PRIVATE&subject=PRIVATE&body=PRIVATE",
      ["recipient", "cc", "bcc", "subject", "body"]],
    ["sms:+15551234?body=PRIVATE", ["recipient", "body"]],
    ["tel:+15551234", ["number"]],
    ["geo:12.345678,98.765432", ["coordinates"]],
    ["WIFI:S:PRIVATE;T:WPA;;", ["ssid"]],
    ["MECARD:N:PRIVATE;TEL:+15551234;;", ["n-0", "tel-1"]],
    ["BEGIN:VCARD\nVERSION:4.0\nFN:PRIVATE\nNOTE:PRIVATE\nEND:VCARD", ["fn-0", "note-1"]],
    ["BEGIN:VEVENT\nSUMMARY:PRIVATE\nLOCATION:PRIVATE\nDTSTART:20260102\nEND:VEVENT",
      ["summary-0", "location-1", "dtstart-2"]],
  ] as const)("masks every personal highlight and hides it from summaries in %s", (source, ids) => {
    const report = analyzeText(source);
    for (const id of [...ids, "original"]) {
      expect(report.displayFields.find((field) => field.id === id), id)
        .toMatchObject({ sensitive: true, masked: true, reportPolicy: "hidden" });
    }
    const text = reportAsText({ report, kindLabel: report.kind, statusHeading: COPY.inspectOnlyHeading });
    expect(text).not.toMatch(/PRIVATE|15551234|12\.345678|98\.765432|20260102/);
  });

  it.each([
    "https://private\t@ordinary-site.org/",
    "https://ordinary-site.org/private\u202e?private=\u00ad#\u200b",
    "https:ordinary-site.org/#private\u00ad",
    "https:///private\t name/\u00ad",
  ])("keeps the exact characters in %j out of signal and summary text", (source) => {
    const report = analyzeText(source);
    const original = report.displayFields.find((field) => field.id === "original");
    expect(original?.actionValue).toBe(source);
    expect(original?.value).toContain("[U+");
    const text = reportAsText({ report, kindLabel: report.kind, statusHeading: COPY.reviewHeading });
    expect(text).toMatch(/(Hidden or control character|Forbidden character)/);
    expect(text).not.toMatch(/private|U\+[\dA-F]{4,6}/iu);
  });

  it("fails closed for unclassified and attacker-provided Wi-Fi values", () => {
    const fields = new ReportFields();
    fields.add("unclassified", "Unclassified", "UNCLASSIFIED_VALUE");
    const unclassified = reportAsText({
      report: createReport({ kind: "text", fields: fields.value }),
      kindLabel: "Text",
      statusHeading: COPY.inspectOnlyHeading,
    });
    expect(unclassified).not.toContain("UNCLASSIFIED_VALUE");
    expect(unclassified).toContain(`- Unclassified: ${COPY.reportHiddenValue}`);

    const report = analyzeText(
      "WIFI:T:ATTACKER_SECURITY;S:Private Test;P:secret;H:true;;",
    );
    expect(report.displayFields.find((field) => field.id === "security")?.value).toBe(
      "ATTACKER_SECURITY",
    );
    expect(report.displayFields.find((field) => field.id === "hidden")?.value).toBe("Yes");
    const text = reportAsText({
      report,
      kindLabel: "Wi-Fi details",
      statusHeading: COPY.inspectOnlyHeading,
    });
    expect(text).not.toContain("ATTACKER_SECURITY");
    expect(text).toContain(
      `- Declared security type (not validated): ${COPY.reportHiddenValue}`,
    );
    expect(text).toContain("- Declared hidden network (not validated): Yes");
  });

  it("does not export enterprise Wi-Fi identities or declared methods", () => {
    const values = ["PRIVATE_SSID", "PRIVATE_EAP", "PRIVATE_PHASE2", "PRIVATE_ANON", "PRIVATE_ID", "PRIVATE_PASSWORD"];
    const report = analyzeText(
      "WIFI:S:PRIVATE_SSID;T:WPA2-EAP;E:PRIVATE_EAP;PH2:PRIVATE_PHASE2;A:PRIVATE_ANON;I:PRIVATE_ID;P:PRIVATE_PASSWORD;;",
    );
    const text = reportAsText({
      report,
      kindLabel: "Wi-Fi details",
      statusHeading: COPY.inspectOnlyHeading,
    });
    for (const value of values) expect(text).not.toContain(value);
    expect(text).toContain(
      `- Declared EAP method (not validated): ${COPY.reportHiddenValue}`,
    );
    expect(text).toContain(
      `- Declared phase 2 method (not validated): ${COPY.reportHiddenValue}`,
    );
    expect(text).toContain(`- Identity: ${COPY.reportHiddenValue}`);
  });

  it("keeps URL structure but hides path, query, and fragment names and values", () => {
    const report = analyzeText(
      "https://example.com/cb?QUERY_PRIVATE_NAME=secret123#FRAGMENT_PRIVATE_NAME=abc",
    );
    const text = reportAsText({
      report,
      kindLabel: "Web link",
      statusHeading: COPY.reviewHeading,
    });

    expect(text).not.toContain("secret123");
    expect(text).not.toContain("abc");
    expect(text).not.toContain("QUERY_PRIVATE_NAME");
    expect(text).not.toContain("FRAGMENT_PRIVATE_NAME");
    expect(text).toContain("example[.]com");
    expect(text).not.toContain("example.com");
    // Path segments routinely carry capability tokens, so the copied report
    // keeps only the segment count while the on-screen row shows the path.
    expect(text).not.toContain("/cb");
    expect(report.displayFields.find((item) => item.id === "path")?.value).toBe("/cb");
    expect(text).toContain(`- Path: /${COPY.reportPathSegmentsHidden(1)}`);
    expect(text).toContain(`- Query names: ${COPY.reportUrlEntriesHidden(1)}`);
    expect(text).toContain(`- Fragment names: ${COPY.reportUrlEntriesHidden(1)}`);
    expect(text).toContain(
      `HTTPS · example[.]com/${COPY.reportPathSegmentsHidden(1)}?${COPY.reportQueryHidden}#${COPY.reportFragmentHidden}`,
    );
    const summary = reviewedUrlSummary(report);
    expect(summary).toBe(
      `https://example.com/${COPY.reportPathSegmentsHidden(1)}?${COPY.reportQueryHidden}#${COPY.reportFragmentHidden}`,
    );
    expect(summary).not.toContain("cb");
    expect(summary).not.toContain("secret123");
  });

  it.each([
    ["https://openai.com/?", "Present (empty)", "Not present"],
    ["https://openai.com/#", "None", "Present (empty)"],
    ["https://openai.com/?#", "Present (empty)", "Present (empty)"],
  ] as const)(
    "reports empty URL delimiters accurately for %s",
    (url, query, fragment) => {
      const text = reportAsText({
        report: analyzeText(url),
        kindLabel: "Web link",
        statusHeading: COPY.noReviewHeading,
      });
      expect(text).toContain(`- Query names: ${query}`);
      expect(text).toContain(`- Fragment: ${fragment}`);
      const suffix = url.slice("https://openai.com/".length);
      expect(text).toContain(`- ${COPY.reportAddressSummary}: HTTPS · openai[.]com/${suffix}`);
      expect(reviewedUrlSummary(analyzeText(url))).toBe(url);
    },
  );

  it.each([
    ["https://openai.com/?&", "Query names", "?", COPY.reportQueryHidden],
    ["https://openai.com/#&", "Fragment names", "#", COPY.reportFragmentHidden],
  ] as const)(
    "keeps a zero-name %s delimiter honest instead of claiming hidden content",
    (url, label, delimiter, hiddenCopy) => {
      const text = reportAsText({
        report: analyzeText(url),
        kindLabel: "Web link",
        statusHeading: COPY.noReviewHeading,
      });
      // A delimiter that parses to zero names hides nothing, so the report must
      // say so rather than fall back to the redaction placeholder, and the
      // retained origin summary must survive.
      expect(text).toContain(`- ${label}: Present (empty)`);
      expect(text).not.toContain(`- ${label}: ${COPY.reportHiddenValue}`);
      expect(text).toContain(
        `- ${COPY.reportAddressSummary}: HTTPS · openai[.]com/${delimiter}${hiddenCopy}`,
      );
    },
  );

  it("fails closed when the canonical URL and analyzer-owned origin drift", () => {
    const report = analyzeText(
      "https://example.com/private-path?PRIVATE_QUERY_NAME=secret",
    );
    const drifted = {
      ...report,
      canonicalHref: "https://different.example/attacker-controlled?leak=1",
    } as typeof report;
    const text = reportAsText({
      report: drifted,
      kindLabel: "Web link",
      statusHeading: COPY.noReviewHeading,
    });

    expect(text).not.toContain("private-path");
    expect(text).not.toContain("PRIVATE_QUERY_NAME");
    expect(text).not.toContain("attacker-controlled");
    expect(text).toContain(`- ${COPY.reportAddressSummary}: ${COPY.reportHiddenValue}`);
    expect(reviewedUrlSummary(drifted)).toBeNull();
  });

  it("fails closed when a URL-name report replacement drifts to raw names", () => {
    const report = analyzeText("https://example.com/?PRIVATE_QUERY_NAME=secret");
    const drifted = {
      ...report,
      displayFields: report.displayFields.map((field) =>
        field.id === "query-names"
          ? { ...field, reportValue: field.value }
          : field,
      ),
    } as typeof report;
    const text = reportAsText({
      report: drifted,
      kindLabel: "Web link",
      statusHeading: COPY.noReviewHeading,
    });

    expect(text).not.toContain("PRIVATE_QUERY_NAME");
    expect(text).not.toContain("secret");
    expect(text).toContain(`- Query names: ${COPY.reportHiddenValue}`);
    expect(text).toContain(`- ${COPY.reportAddressSummary}: ${COPY.reportHiddenValue}`);
  });

  it("hides every query and fragment name while retaining total entry counts", () => {
    const report = analyzeText(
      "https://example.com/?TOKENVALUE12345&VISIBLE_QUERY_NAME=alice#VISIBLE_FRAGMENT_NAME=1&SECRETFRAG",
    );
    const text = reportAsText({
      report,
      kindLabel: "Web link",
      statusHeading: COPY.reviewHeading,
    });

    // A pair without "=" is all payload, so only the on-screen review shows it.
    expect(report.displayFields.find((item) => item.id === "query-names")?.value).toBe(
      "TOKENVALUE12345, VISIBLE_QUERY_NAME",
    );
    expect(
      report.displayFields.find((item) => item.id === "query-names")?.actionValue,
    ).toBe("TOKENVALUE12345, VISIBLE_QUERY_NAME");
    expect(text).not.toContain("TOKENVALUE12345");
    expect(text).not.toContain("SECRETFRAG");
    expect(text).not.toContain("VISIBLE_QUERY_NAME");
    expect(text).not.toContain("VISIBLE_FRAGMENT_NAME");
    expect(text).toContain(`- Query names: ${COPY.reportUrlEntriesHidden(2)}`);
    expect(text).toContain(`- Fragment names: ${COPY.reportUrlEntriesHidden(2)}`);
  });

  it("reports the total hidden-name count without a redundant display-omission note", () => {
    const query = Array.from({ length: 70 }, (_, index) => `name${index}=x`).join("&");
    const report = analyzeText(`https://example.com/?${query}`);
    const text = reportAsText({
      report,
      kindLabel: "Web link",
      statusHeading: COPY.noReviewHeading,
    });

    expect(text).toContain(`- Query names: ${COPY.reportUrlEntriesHidden(70)}`);
    expect(text).not.toContain(COPY.omittedFromDisplay(6, 70));
    expect(text).not.toContain("name0");
    expect(text).not.toContain("name63");
  });

  it("escapes Unicode line separators so report lines cannot be forged", () => {
    const report = analyzeText(
      "https://example.com/?foo\u2029FORGED-LINE=1",
    );
    const text = reportAsText({
      report,
      kindLabel: "Web link",
      statusHeading: COPY.reviewHeading,
    });

    expect(text).not.toContain("\u2029");
    expect(text).not.toContain("[U+2029]");
    expect(text).not.toContain("FORGED-LINE");
  });

  it("hides contact and calendar personal values while keeping labels", () => {
    const contact = reportAsText({
      report: analyzeText(
        [
          "BEGIN:VCARD",
          "VERSION:4.0",
          "FN:Alice Example",
          "TEL:+15551234567",
          "END:VCARD",
        ].join("\r\n"),
      ),
      kindLabel: "Contact",
      statusHeading: COPY.inspectOnlyHeading,
    });
    expect(contact).not.toContain("Alice Example");
    expect(contact).not.toContain("+15551234567");
    expect(contact).toContain("- Contact: vCard contact");
    expect(contact).toContain(`- Name: ${COPY.reportHiddenValue}`);
    expect(contact).toContain(`- Telephone: ${COPY.reportHiddenValue}`);

    const calendar = reportAsText({
      report: analyzeText(
        [
          "BEGIN:VCALENDAR",
          "BEGIN:VEVENT",
          "SUMMARY:Board offsite",
          "LOCATION:Room 1",
          "END:VEVENT",
          "END:VCALENDAR",
        ].join("\n"),
      ),
      kindLabel: "Calendar",
      statusHeading: COPY.inspectOnlyHeading,
    });
    expect(calendar).not.toContain("Board offsite");
    expect(calendar).not.toContain("Room 1");
    expect(calendar).toContain("- Calendar: Calendar entry");
    expect(calendar).toContain(`- Event: ${COPY.reportHiddenValue}`);
  });

  it("discloses selective calendar coverage without leaking isolated components", () => {
    const report = analyzeText(
      [
        "BEGIN:VCALENDAR",
        "BEGIN:VTODO",
        "SUMMARY:PRIVATE_TASK",
        "END:VTODO",
        "BEGIN:VEVENT",
        "SUMMARY:PRIVATE_EVENT",
        "BEGIN:VALARM",
        "DESCRIPTION:PRIVATE_ALARM",
        "END:VALARM",
        "END:VEVENT",
        "END:VCALENDAR",
      ].join("\n"),
    );
    const text = reportAsText({
      report,
      kindLabel: "Calendar",
      statusHeading: COPY.inspectOnlyHeading,
    });
    expect(text).not.toContain("PRIVATE_TASK");
    expect(text).not.toContain("PRIVATE_EVENT");
    expect(text).not.toContain("PRIVATE_ALARM");
    expect(text).toContain(COPY.omittedFromDisplay(2, 3));
  });

  it.each([
    "WIFI:S:Demo;T:WPA;X-Private:foo;;",
    "mailto:alice@example.org?subject=Demo&X-Private=foo#notes&bcc=b@example.org",
  ])("reports omitted fields without exposing their names or values in %s", (source) => {
    const report = analyzeText(source);
    const text = reportAsText({ report, kindLabel: COPY.kindLabels[report.kind], statusHeading: COPY.inspectOnlyHeading });
    expect(text).toContain(COPY.omittedFromDisplay(1, 3));
    expect(text).not.toMatch(/X-Private|Demo|foo|notes|alice|bcc|example\.org/iu);
  });

  it.each([
    ["Note: bring ID", "text"],
    ["Alice.Smith: meeting notes", "text"],
    ["Alice.Smith:private", "custom-uri"],
    ["ALICE.smith://private", "custom-uri"],
    ["Alice.Smith:", "custom-uri"],
  ])("keeps an arbitrary prefix private in %s", (source, kind) => {
    const report = analyzeText(source);
    expect(report.kind).toBe(kind);
    expect(report.actionPolicy).toBe("inspect-only");
    const original = report.displayFields.find((item) => item.actionValue === source);
    expect(original).toMatchObject({ sensitive: true, masked: true, reportPolicy: "hidden" });
    const text = reportAsText({ report, kindLabel: COPY.kindLabels[report.kind], statusHeading: COPY.inspectOnlyHeading });
    expect(text).not.toMatch(/alice|smith|\bNote\b|bring ID|private/iu);
    for (const item of report.displayFields.filter((field) => !field.masked)) {
      expect(item.value).not.toMatch(/alice|smith|\bNote\b|bring ID|private/iu);
    }
  });

  it.each([
    ["otpauth:", "OTP account"],
    ["DPP:", "DPP bootstrap"],
  ])("does not export an affirmative label for invalid %s", (source, label) => {
    const text = reportAsText({
      report: analyzeText(source),
      kindLabel: "Text",
      statusHeading: COPY.inspectOnlyHeading,
    });
    expect(text).not.toContain(label);
    expect(text).toContain(`- Text: ${COPY.reportHiddenValue}`);
  });

  it.each([
    ["bitcoin:garbage", "Payment", "Payment-related URI (payload not validated)"],
    ["foo:", "Action", "URI scheme only (no payload)"],
  ])("exports only neutral URI semantics for %s", (source, label, summary) => {
    const text = reportAsText({
      report: analyzeText(source),
      kindLabel: "URI",
      statusHeading: COPY.inspectOnlyHeading,
    });
    expect(text).toContain(`- ${label}: ${summary}`);
  });

  it("shows an sms body on screen but never in the copied report", () => {
    const report = analyzeText("sms:+15551234?body=Meet%20at%20noon");
    const bodyField = report.displayFields.find((item) => item.id === "body");
    expect(bodyField?.value).toBe("Meet at noon");

    const text = reportAsText({
      report,
      kindLabel: "Message",
      statusHeading: COPY.inspectOnlyHeading,
    });
    expect(text).not.toContain("Meet at noon");
    expect(text).not.toContain("+15551234");
    expect(text).toContain(`- Message body: ${COPY.reportHiddenValue}`);
  });

  it("hides the plain-text payload from the copied report", () => {
    const text = reportAsText({
      report: analyzeText("meet me at the usual place"),
      kindLabel: "Text",
      statusHeading: COPY.inspectOnlyHeading,
    });
    expect(text).not.toContain("meet me at the usual place");
    expect(text).toContain(`- Text: ${COPY.reportHiddenValue}`);
  });

  // Synthetic fragments exercise the fallback only. Recognizing a payment
  // standard or validating an account would require a separate parser.
  it.each([
    ["EMV-like", "00020101021226190006SAMPLE0105DEMO1520400005303978540512.345802DE5909PRIVATE-Q6004DEMO63040000"],
    ["SEPA-like", "BCD\n002\n1\nSCT\n\nPRIVATE-Q\nDE00000000000000000000\nEUR12.34\n\n\nDEMO1"],
  ])("keeps %s payment text collapsed and out of the summary", (_format, input) => {
    const report = analyzeText(input);
    expect(report.kind).toBe("text");
    expect(report.actionPolicy).toBe("inspect-only");
    expect(report.canonicalHref).toBeUndefined();
    expect(report.displayFields).toMatchObject([{ id: "text", collapsed: true, reportPolicy: "hidden" }]);
    const text = reportAsText({ report, kindLabel: "Text", statusHeading: COPY.inspectOnlyHeading });
    expect(text).toContain(`- Text: ${COPY.reportHiddenValue}`);
    expect(text).not.toMatch(/PRIVATE-Q|DEMO1|12\.34|000000/u);
  });

  it("hides GS1, ISO 15434, and binary payload values from the copied report", () => {
    for (const contentType of ["GS1", "ISO15434"]) {
      const text = reportAsText({
        report: analyzeText("0195012345678903211ABCDEF-SECRET", contentType),
        kindLabel: "Structured data",
        statusHeading: COPY.inspectOnlyHeading,
      });
      expect(text).not.toContain("ABCDEF-SECRET");
      expect(text).toContain(`- Decoded content: ${COPY.reportHiddenValue}`);
    }

    const binary = reportAsText({
      report: analyzeDecodeResult({
        rawBytes: { byteLength: 8, hex: "deadbeefcafef00d" },
        contentType: "Binary",
        decoding: { kind: "binary", reason: "invalid-utf8", eci: null },
      }),
      kindLabel: "Binary data",
      statusHeading: COPY.rawBytesHeading,
    });
    expect(binary).not.toContain("deadbeefcafef00d");
    expect(binary).toContain("- Byte count: 8");
    expect(binary).toContain(`- Hexadecimal preview: ${COPY.reportHiddenValue}`);
  });

  it("does not mark a complete redacted URL summary as truncated", () => {
    const report = analyzeText(`https://example.com/${"a".repeat(3000)}`);
    expect(report.displayFields.some((field) => field.truncated)).toBe(true);
    const text = reportAsText({
      report,
      kindLabel: "Web link",
      statusHeading: COPY.noReviewHeading,
    });
    expect(text).not.toContain(COPY.reportTruncatedNote);
    expect(text).toContain(COPY.reportPathSegmentsHidden(1));
  });

  it("marks a bounded display value when that exact value is exported", () => {
    const fields = new ReportFields();
    fields.add("bounded", "Bounded", "a".repeat(ANALYZER_LIMITS.fieldScalars + 1), {
      reportPolicy: "safe",
    });
    const text = reportAsText({
      report: createReport({ kind: "text", fields: fields.value }),
      kindLabel: "Text",
      statusHeading: COPY.inspectOnlyHeading,
    });
    expect(text).toContain(`  ${COPY.reportTruncatedNote}`);
  });

  it("does not transfer display truncation to a complete report replacement", () => {
    const fields = new ReportFields();
    fields.add("bounded", "Bounded", "a".repeat(ANALYZER_LIMITS.fieldScalars + 1), {
      reportPolicy: "safe",
      reportValue: "Complete structural summary",
    });
    const text = reportAsText({
      report: createReport({ kind: "text", fields: fields.value }),
      kindLabel: "Text",
      statusHeading: COPY.inspectOnlyHeading,
    });
    expect(text).toContain("- Bounded: Complete structural summary");
    expect(text).not.toContain(COPY.reportTruncatedNote);
  });

  it("does not disclose truncation metadata for a hidden field", () => {
    const text = reportAsText({
      report: analyzeText("private".repeat(ANALYZER_LIMITS.fieldScalars)),
      kindLabel: "Text",
      statusHeading: COPY.inspectOnlyHeading,
    });
    expect(text).toContain(`- Text: ${COPY.reportHiddenValue}`);
    expect(text).not.toContain(COPY.reportTruncatedNote);
  });
});
