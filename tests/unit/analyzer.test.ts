import { describe, expect, it } from "vitest";
import corpus from "./analyzer.url-corpus.json";
import {
  ANALYZER_LIMITS,
  analyzeDecodeResult,
  analyzeText,
  type AnalysisReport,
  type AnalyzerInput,
} from "../../src/analyzer";
import { ReportFields } from "../../src/analyzer/limits";

interface CorpusFixture {
  readonly id: string;
  readonly original: string;
  readonly parseOutcome: boolean;
  readonly canonicalHref?: string;
  readonly kind: string;
  readonly displayFields: Readonly<Record<string, string>>;
  readonly signals: readonly string[];
  readonly actionPolicy: string;
}

function fieldMap(report: AnalysisReport): Readonly<Record<string, string>> {
  return Object.fromEntries(report.displayFields.map((field) => [field.id, field.value]));
}

function field(report: AnalysisReport, id: string) {
  const found = report.displayFields.find((candidate) => candidate.id === id);
  expect(found, `missing field ${id}`).toBeDefined();
  return found!;
}

describe("hostnames with empty labels", () => {
  it.each([".example.com", "a..example.com", "example.com..", "t.co.."])(
    "preserves %s as shown, without inferring a different domain or enabling Open",
    (hostname) => {
      const report = analyzeText(`https://${hostname}/`);
      expect(field(report, "ascii-hostname").value).toBe(hostname);
      expect(field(report, "registrable-domain").value).toBe("Not available");
      expect(report.actionPolicy).toBe("inspect-only");
      expect(report.signals.map(({ code }) => code)).not.toContain("link-shortener");
    },
  );
});

describe("normative URL corpus", () => {
  for (const fixture of corpus as readonly CorpusFixture[]) {
    it(fixture.id, () => {
      const report = analyzeText(fixture.original);
      expect(report.kind).toBe(fixture.kind);
      expect(report.canonicalHref !== undefined).toBe(fixture.parseOutcome);
      expect(report.canonicalHref).toBe(fixture.canonicalHref);
      expect(report.signals.map((item) => item.code)).toEqual(fixture.signals);
      expect(report.actionPolicy).toBe(fixture.actionPolicy);

      const actualFields = fieldMap(report);
      for (const [id, value] of Object.entries(fixture.displayFields)) {
        expect(actualFields[id], `${fixture.id}: ${id}`).toBe(value);
      }
    });
  }

  it("uses the exact credentials explanation and actual host", () => {
    const report = analyzeText("https://accounts.google.com@evil.example/login");
    expect(report.signals.find((item) => item.code === "userinfo")?.detail).toBe(
      "Text before @ is not the destination. The actual host is evil.example.",
    );
  });

  it.each([
    ["https://router/", "Dotless hostname"],
    ["https://service.onion/", "IANA special-use onion"],
    ["https://resolver.arpa/", "IANA special-use resolver.arpa"],
  ] as const)("requires review for special hostname %s", (url, category) => {
    const report = analyzeText(url);
    expect(field(report, "destination-category").value).toBe(category);
    expect(report.signals.map((item) => item.code)).toContain(
      "local-or-special-destination",
    );
    expect(report.actionPolicy).toBe("confirm-web");
  });

  it("does not mistake a globally reachable IPv6 address for a dotless hostname", () => {
    const report = analyzeText("https://[2606:4700:4700::1111]/");
    expect(report.signals.map((item) => item.code)).toEqual(["ip-address"]);
    expect(
      report.displayFields.some((item) => item.id === "destination-category"),
    ).toBe(false);
  });

  it("surfaces a non-global IPv4 destination embedded in the NAT64 prefix", () => {
    const report = analyzeText("https://[64:ff9b::a9fe:a9fe]/");
    expect(field(report, "destination-category").value).toBe(
      "NAT64: Link Local",
    );
    expect(report.signals.map((item) => item.code)).toContain(
      "local-or-special-destination",
    );
  });

  it("counts all query entries but renders only the first 64 names", () => {
    const query = Array.from({ length: 70 }, (_, index) => `name${index}=hidden`).join("&");
    const report = analyzeText(`https://example.com/?${query}`);
    const names = field(report, "query-names");
    expect(names.count).toBe(70);
    expect(names.omittedCount).toBe(6);
    expect(names.value).toContain("name0");
    expect(names.value).toContain("name63");
    expect(names.value).not.toContain("name64");
    expect(names.value).not.toContain("hidden");
  });

  it("keeps query and fragment summaries to names while collapsing the original", () => {
    const report = analyzeText(
      "https://example.com/?access_token=do-not-display#secret=also-hidden",
    );
    expect(field(report, "query-names").value).toBe("access_token");
    expect(field(report, "fragment-names").value).toBe("secret");
    expect(field(report, "query-names").reportValue).toBe("Count: 1");
    expect(field(report, "fragment-names").reportValue).toBe("Count: 1");
    expect(field(report, "query-names").value).not.toContain("do-not-display");
    expect(field(report, "fragment-names").value).not.toContain("also-hidden");
    expect(field(report, "original").collapsed).toBe(true);
  });

  it.each([
    ["a=x&b=y", "a, b", 2],
    ["a%2C%20b=x", '"a, b"', 1],
    ["%22a%2C%20b%22=x", '"""a, b"""', 1],
    ["=x&None=y&Present+(empty)=z", '"", "None", "Present (empty)"', 3],
    ["+a=x&b+=y", '" a", "b "', 2],
    ["a%00b=x&%5BU%2B0000%5D=y", "a[U+0000]b, [U+005B]U+0000]", 2],
  ] as const)("keeps delimiters and placeholders distinct in the names of %s", (params, value, count) => {
    const source = "https://example.com/?" + params + "#" + params;
    const report = analyzeText(source);
    expect(report.canonicalHref).toBe(source);
    for (const id of ["query-names", "fragment-names"]) {
      expect(field(report, id)).toMatchObject({ value, count, reportValue: "Count: " + count });
    }
  });

  it.each([
    ["https://openai.com/?", "Present (empty)", "Not present"],
    ["https://openai.com/#", "None", "Present (empty)"],
    ["https://openai.com/?#", "Present (empty)", "Present (empty)"],
  ] as const)(
    "preserves empty query and fragment delimiters in %s",
    (url, query, fragment) => {
      const report = analyzeText(url);
      expect(report.canonicalHref).toBe(url);
      expect(field(report, "query-names").value).toBe(query);
      expect(field(report, "query-names").reportValue).toBe(query);
      expect(field(report, "fragment").value).toBe(fragment);
    },
  );
});

describe("ordered payload classification", () => {
  it("keeps Wi-Fi credentials inert and masked", () => {
    const source = "WIFI:T:WPA;S:Cafe\\;Guest;P:swordfish;H:true;;";
    const report = analyzeText(source);
    expect(report.kind).toBe("wifi");
    expect(report.actionPolicy).toBe("inspect-only");
    expect(field(report, "ssid").value).toBe("Cafe;Guest");
    expect(field(report, "password")).toMatchObject({
      value: "swordfish",
      sensitive: true,
      masked: true,
    });
    expect(field(report, "hidden")).toMatchObject({
      value: "Yes",
      reportPolicy: "safe",
    });
    expect(field(report, "original")).toMatchObject({
      actionValue: source,
      sensitive: true,
      masked: true,
      collapsed: true,
    });
    expect(report.displayFields.at(-1)?.id).toBe("original");
  });

  it("uses Wi-Fi escaping without inventing line breaks", () => {
    const unknownEscape = analyzeText(String.raw`WIFI:S:Cafe\north;T:WPA;P:pw;;`);
    expect(field(unknownEscape, "ssid").value).toBe(String.raw`Cafe\north`);

    const documentedEscapes = analyzeText(
      String.raw`WIFI:S:\"Cafe\;Guest\,A\:B\\C\";T:WPA;P:pw;;`,
    );
    expect(field(documentedEscapes, "ssid").value).toBe('"Cafe;Guest,A:B\\C"');

    const actualLineFeed = analyzeText("WIFI:S:Cafe\nNorth;T:WPA;P:pw;;");
    expect(field(actualLineFeed, "ssid").value).toBe("Cafe[U+000A]North");
  });

  it.each([
    ["WIFI:S:Guest;T:WPA;P:secret;X:private;X:again;;", 5, 2],
    ["WIFI:S:Guest;X:private;;", 2, 1],
    ["WIFI:S:Guest;H:;T:WPA2-EAP;E:PEAP;X:private;;", 5, 2],
    ["mailto:user@example.org?subject=Hi&X-Foo=private&X-Bar", 4, 2],
    ["mailto:?%74%6f=me@example.org&%63%63=you@example.org&x=private", 3, 1],
    ["mailto:user@example.org?to=other@example.org&x=private", 3, 1],
    ["mailto:?to=&unknown=private&&body=hello&", 3, 2],
    ["sms:+15551234?body=hello&extra=private", 3, 1],
  ] as const)("discloses omitted fields in %s", (source, count, omittedCount) => {
    const report = analyzeText(source);
    expect(report.actionPolicy).toBe("inspect-only");
    expect(field(report, "summary")).toMatchObject({ count, omittedCount, reportPolicy: "safe" });
    expect(field(report, "original")).toMatchObject({ actionValue: source, masked: true });
    expect(report.displayFields.filter((item) => item.id !== "original").some(
      (item) => item.value.includes("private"),
    )).toBe(false);
  });

  it.each([
    "WIFI:S:;;",
    "WIFI:T:WPA;S:;P:pw;;",
  ])("rejects an empty SSID in %s", (text) => {
    const report = analyzeText(text);
    expect(report.kind).toBe("text");
    expect(field(report, "text")).toMatchObject({ sensitive: true, masked: true });
  });

  it("preserves a whitespace-only SSID as exact data", () => {
    const report = analyzeText("WIFI:S: ;T:nopass;;");
    expect(report.kind).toBe("wifi");
    expect(field(report, "ssid").value).toBe(" ");
  });

  it("distinguishes hidden state from legacy and explicit phase-2 methods", () => {
    const hidden = analyzeText("WIFI:S:Cafe;T:WPA;H:FALSE;;");
    expect(field(hidden, "hidden").value).toBe("No");

    const legacy = analyzeText("WIFI:S:Corp;T:WPA2-EAP;H:MSCHAPV2;;");
    expect(field(legacy, "phase2-method")).toMatchObject({
      label: "Declared phase 2 method (legacy H, not validated)",
      value: "MSCHAPV2",
    });
    expect(legacy.displayFields.some((item) => item.id === "hidden")).toBe(false);

    const explicit = analyzeText(
      "WIFI:S:Corp;T:WPA2-EAP;PH2:MSCHAPV2;H:true;;",
    );
    expect(field(explicit, "phase2-method")).toMatchObject({
      label: "Declared phase 2 method (not validated)",
      value: "MSCHAPV2",
    });
    expect(field(explicit, "hidden").value).toBe("Yes");
  });

  it("surfaces bounded enterprise fields while masking identities and passwords", () => {
    const report = analyzeText(
      "WIFI:S:Corp;T:WPA2-EAP;E:TTLS;PH2:MSCHAPV2;A:anonymous;I:alice;P:secret;;",
    );
    expect(report.kind).toBe("wifi");
    expect(field(report, "eap-method").value).toBe("TTLS");
    expect(field(report, "phase2-method").value).toBe("MSCHAPV2");
    expect(field(report, "anonymous-identity")).toMatchObject({
      value: "anonymous",
      sensitive: true,
      masked: true,
    });
    expect(field(report, "identity")).toMatchObject({
      value: "alice",
      sensitive: true,
      masked: true,
    });
    expect(field(report, "password")).toMatchObject({
      value: "secret",
      sensitive: true,
      masked: true,
    });
  });

  it.each([
    "WIFI:S:Corp;T:WPA;E:TTLS;;",
    "WIFI:S:Corp;T:WPA2-EAP;PH2:MSCHAPV2;H:legacy;;",
    "WIFI:S:Corp;T:WPA2-EAP;E:TTLS;E:TLS;;",
    "WIFI:S:Corp;T:WPA2-EAP;A:first;A:second;;",
    "WIFI:S:Corp;T:WPA2-EAP;I:first;I:second;;",
    "WIFI:S:Corp;T:WPA2-EAP;PH2:first;PH2:second;;",
  ])("rejects ambiguous or duplicated enterprise Wi-Fi data in %s", (text) => {
    const report = analyzeText(text);
    expect(report.kind).toBe("text");
    expect(field(report, "text")).toMatchObject({ sensitive: true, masked: true });
  });

  it.each([
    "WIFI:T:nopass;S:Cafe;P:not-applicable;;",
    "WIFI:S:Cafe;P:not-applicable;;",
    "WIFI:T:;S:Cafe;P:not-applicable;;",
  ])("declines password data whose security declaration ignores it in %s", (source) => {
    const report = analyzeText(source);
    expect(report.kind).toBe("text");
    expect(field(report, "text")).toMatchObject({
      actionValue: source,
      sensitive: true,
      masked: true,
    });
  });

  it.each([
    [
      "otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP",
      "otp",
      "otp-payload",
    ],
    [
      "otpauth://hotp/Example:alice?secret=JBSWY3DPEHPK3PXP&counter=0",
      "otp",
      "otp-payload",
    ],
    [
      "DPP:K:0123456789abcdef;M:001122334455;;",
      "dpp",
      "dpp-payload",
    ],
  ])("classifies %s as sensitive inspect-only content", (text, kind, fieldId) => {
    const report = analyzeText(text);
    expect(report.kind).toBe(kind);
    expect(report.actionPolicy).toBe("inspect-only");
    expect(field(report, fieldId)).toMatchObject({ sensitive: true, masked: true });
    expect(report.displayFields.filter((item) => item.actionValue === text)).toHaveLength(1);
    expect(report.displayFields.some((item) => item.id === "original")).toBe(false);
  });

  it.each([
    "otpauth:",
    "otpauth://steam/Alice?secret=JBSWY3DPEHPK3PXP",
    "otpauth://totp/?secret=JBSWY3DPEHPK3PXP",
    "otpauth://totp/Alice",
    "otpauth://totp/Alice?secret=NOT-BASE32",
    "otpauth://totp/Alice?secret=ABC",
    "otpauth://totp/Alice?secret=ABC&secret=DEF",
    "otpauth://hotp/Alice?secret=JBSWY3DPEHPK3PXP",
    "otpauth://hotp/Alice?secret=JBSWY3DPEHPK3PXP&counter=18446744073709551616",
    "otpauth://totp/Alice?secret=JBSWY3DPEHPK3PXP&counter=1",
    "otpauth://totp/Alice?secret=JBSWY3DPEHPK3PXP#fragment",
    "otpauth-migration://offline?data=ABC",
  ])("masks unvalidated OTP-shaped input %s", (text) => {
    const report = analyzeText(text);
    expect(report.kind).toBe("text");
    expect(field(report, "text")).toMatchObject({
      actionValue: text,
      sensitive: true,
      masked: true,
    });
  });

  it.each([
    "DPP:",
    "DPP:garbage;;",
    "DPP:K:short;;",
    "DPP:K:0123456789abcd+/=;;",
    "DPP:K:0123456789abcd+_;;",
    "DPP:K:0123456789a==bcd;;",
    "DPP:K:0123456789abcdef;K:fedcba9876543210;;",
    "DPP:K:0123456789abcdef",
    "DPP:K:0123456789abcdef;C:channel;;",
    "DPP:K:0123456789abcdef;M:not-a-mac;;",
  ])("masks DPP-shaped input without a minimally valid envelope: %s", (text) => {
    const report = analyzeText(text);
    expect(report.kind).toBe("text");
    expect(field(report, "text")).toMatchObject({
      actionValue: text,
      sensitive: true,
      masked: true,
    });
  });

  it("labels DPP validation limits explicitly", () => {
    const report = analyzeText("DPP:C:81/1;K:0123456789abcdef;;");
    expect(report.kind).toBe("dpp");
    expect(field(report, "dpp-type").value).toBe(
      "DPP bootstrap data (public key not validated)",
    );
  });

  it("recognizes standard Base64 DPP keys and keeps bootstrap data masked", () => {
    // A test-only compressed P-256 public key, exported as SPKI using OpenSSL.
    const key = "MDkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDIgACPtAmo4DIr+CJgzQRGFcyFeUI6k6LhBDOFvLpb/TkVKI=";
    for (const payload of [key, key.replace("+", "-").replace("/", "_").slice(0, -1)]) {
      const source = "DPP:C:81/1,115/36;M:020000000001;I:Demo;K:" + payload + ";;";
      const report = analyzeText(source);
      expect(report).toMatchObject({ kind: "dpp", actionPolicy: "inspect-only" });
      expect(field(report, "dpp-payload")).toMatchObject({
        actionValue: source, sensitive: true, masked: true, reportPolicy: "hidden",
      });
      expect(field(report, "dpp-type").value).toContain("public key not validated");
      expect(report.canonicalHref).toBeUndefined();
    }
  });

  it("recognizes vCard 2.1 with only the required structured name", () => {
    const text = ["BEGIN:VCARD", "VERSION:2.1", "N:Example;Avery;;;", "END:VCARD", ""].join("\r\n");
    const report = analyzeText(text);
    expect(report).toMatchObject({ kind: "contact", actionPolicy: "inspect-only" });
    expect(field(report, "n-0")).toMatchObject({
      label: "Name components", actionValue: "Example;Avery;;;", masked: true, reportPolicy: "hidden",
    });
    expect(field(report, "original")).toMatchObject({ actionValue: text, masked: true });
    expect(field(report, "summary")).toMatchObject({ count: 2, omittedCount: 1 });
  });

  it("renders bounded vCard highlights and retains omitted resource properties inertly", () => {
    const source = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      "FN:Alice\\, Example",
      "EMAIL:alice@example.test",
      "URL:https://example.test/profile",
      "PHOTO:https://example.test/photo.jpg",
      "END:VCARD",
    ].join("\r\n");
    const report = analyzeText(source);
    expect(report.kind).toBe("contact");
    expect(report.displayFields.slice(0, -1).map((item) => item.value)).toEqual(
      ["vCard contact", "Alice, Example", "alice@example.test"],
    );
    expect(field(report, "summary")).toMatchObject({ count: 5, omittedCount: 3 });
    expect(field(report, "original")).toMatchObject({
      actionValue: source,
      sensitive: true,
      masked: true,
      collapsed: true,
    });
  });

  it("never presents a structured report that silently lost a parsed field", () => {
    // ensureExactStructuredSource reserves the exact source before re-adding
    // the parsed fields, so it has less budget than the parser did. A payload
    // can be crafted to spend that budget on earlier rows — a long SSID plus
    // the WPA2-Enterprise identities — so the password is never re-added. The
    // result rendered as an ordinary complete Wi-Fi report with the password
    // row simply absent and nothing to indicate it existed, which is exactly
    // the claim the product must not make. Fail closed instead.
    // The payload does not need to be large. escapeForbiddenForDisplay turns
    // each Default_Ignorable code point into an eight-scalar [U+00AD] token,
    // so a few hundred soft hyphens per field exhaust the budget while every
    // individual value still passes structuredValueFits. This one is 838
    // scalars — an ordinary QR code.
    const soft = "­".repeat(256);
    const crafted =
      `WIFI:S:CoffeeShop;T:WPA2-EAP;E:${soft};PH2:${soft};A:${"­".repeat(254)};` +
      "I:alice@corp.example;P:hunter2;;";
    expect([...crafted].length).toBeLessThan(1_000);
    const report = analyzeText(crafted);

    expect(report.displayFields.some((item) => item.id === "password")).toBe(false);
    // Not a wifi report at all: no partial structured summary is shown.
    expect(report.kind).toBe("text");
    const evidence = field(report, "text");
    expect(evidence).toMatchObject({ masked: true, sensitive: true });
    expect(evidence.actionValue).toBe(crafted);

    // The same budget drops the body from a mailto report, so the fallback
    // must cover every structured kind, not just Wi-Fi.
    const mail = analyzeText(
      `mailto:a@b.example?cc=${soft}&bcc=${soft}&subject=${soft}&body=Wire%20%2450000`,
    );
    expect(mail.kind).toBe("text");
    expect(mail.displayFields.some((item) => item.id === "body")).toBe(false);

    // An ordinary enterprise payload is unaffected and still shows every row.
    const ordinary = analyzeText(
      "WIFI:T:WPA2-EAP;S:Campus;A:anon@example.test;I:user@example.test;P:hunter2secret;;",
    );
    expect(ordinary.kind).toBe("wifi");
    expect(ordinary.displayFields.map((item) => item.id)).toEqual([
      "ssid",
      "security",
      "anonymous-identity",
      "identity",
      "password",
      "original",
    ]);
  });

  it("states how many MECARD properties a selective contact report left out", () => {
    // MECARD skips every key outside CONTACT_LABELS, so a payload can carry
    // properties the report never shows as a field. Without the count a
    // partial contact reads as the whole payload, and the URL below is
    // exactly the sort of property a reader needs to know exists.
    const selective = analyzeText(
      "MECARD:N:Doe,John;TEL:+15551234567;URL:https://example.test/x;NICKNAME:jd;;",
    );
    expect(selective.kind).toBe("contact");
    expect(field(selective, "summary")).toMatchObject({ count: 4, omittedCount: 2 });
    expect(field(selective, "original").actionValue).toBe(
      "MECARD:N:Doe,John;TEL:+15551234567;URL:https://example.test/x;NICKNAME:jd;;",
    );

    // A payload whose properties are all supported must not claim omissions.
    expect(field(analyzeText("MECARD:N:Alice;TEL:+15551234;;"), "summary")).toMatchObject({
      count: 2,
      omittedCount: 0,
    });
  });

  it("recognizes MECARD and retains calendar attachments only in the masked source", () => {
    expect(analyzeText("MECARD:N:Alice;TEL:+15551234;;").kind).toBe("contact");
    const source = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:Meeting",
      "LOCATION:Room 1",
      "ATTACH:https://example.test/file",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");
    const calendar = analyzeText(source);
    expect(calendar.kind).toBe("calendar");
    expect(calendar.displayFields.slice(0, -1).map((item) => item.value)).toEqual(
      ["Calendar entry", "Meeting", "Room 1"],
    );
    expect(field(calendar, "summary")).toMatchObject({ count: 3, omittedCount: 1 });
    expect(field(calendar, "original").actionValue).toBe(source);
  });

  it.each([
    [
      "mailto:alice@example.test?subject=Hello%20there&body=hidden",
      "email",
      "alice@example.test",
    ],
    ["sms:+15551234?body=hidden", "sms", "+15551234"],
    ["tel:+15551234", "telephone"],
    ["geo:37.7,-122.4", "geo", "37.7,-122.4"],
    [
      "bitcoin:bc1qexample?amount=1.25&label=Alice&message=Lunch",
      "payment",
      "bitcoin",
    ],
    ["upi://pay?pa=demo%40example&am=1.00&cu=INR", "payment", "upi"],
    ["ftp://example.test/file?token=hidden", "custom-uri", "ftp"],
  ])("keeps %s exactly inspectable and inert as %s", (text, kind, highlight?: string) => {
    const report = analyzeText(text);
    expect(report.kind).toBe(kind);
    expect(report.actionPolicy).toBe("inspect-only");
    expect(report.canonicalHref).toBeUndefined();
    if (highlight !== undefined) {
      expect(report.displayFields.some((item) => item.value === highlight)).toBe(true);
    }
    expect(field(report, "original")).toMatchObject({
      actionValue: text,
      sensitive: true,
      masked: true,
      collapsed: true,
    });
    expect(report.displayFields.at(-1)?.id).toBe("original");
  });

  it.each([
    ["bitcoin:", "payment", "URI scheme only (no payload)"],
    [
      "bitcoin:garbage",
      "payment",
      "Payment-related URI (payload not validated)",
    ],
    ["foo:", "custom-uri", "URI scheme only (no payload)"],
    [
      "javascript:alert(1)",
      "custom-uri",
      "URI scheme recognized; payload not validated",
    ],
  ] as const)("uses a neutral classification for %s", (text, kind, summary) => {
    const report = analyzeText(text);
    expect(report.kind).toBe(kind);
    expect(report.actionPolicy).toBe("inspect-only");
    expect(field(report, "summary").value).toBe(summary);
    expect(report.canonicalHref).toBeUndefined();
  });

  it("escapes and bounds a custom URI display without changing its exact source", () => {
    const source = `example:before\u202Eafter${"😀".repeat(
      ANALYZER_LIMITS.fieldScalars + 5,
    )}`;
    const report = analyzeText(source);
    const original = field(report, "original");

    expect(report.kind).toBe("custom-uri");
    expect(original.actionValue).toBe(source);
    expect(original.value).toContain("[U+202E]");
    expect(Array.from(original.value)).toHaveLength(ANALYZER_LIMITS.fieldScalars);
    expect(original.truncated).toBe(true);
  });

  it("does not blame the authority for characters it cannot locate", () => {
    const soft = "­";
    // With "//" the payload splits cleanly and the soft hyphen in the path is
    // reported where it is.
    const delimited = analyzeText(`https://openai.com/pay${soft}pal`);
    expect(delimited.signals.map((item) => item.code)).toContain("hidden-character");
    expect(delimited.signals.map((item) => item.code)).not.toContain(
      "forbidden-authority-character",
    );

    // The scheme-relative form has no lexical authority boundary. The host is
    // still openai.com, so calling the path's soft hyphen a forbidden
    // character "in the address authority" was false, and it displaced the
    // truthful signal entirely.
    const relative = analyzeText(`https:openai.com/pay${soft}pal`);
    expect(new URL(`https:openai.com/pay${soft}pal`).hostname).toBe("openai.com");
    const relativeCodes = relative.signals.map((item) => item.code);
    expect(relativeCodes).toContain("hidden-character");
    expect(relativeCodes).not.toContain("forbidden-authority-character");
    expect(
      relative.signals.find((item) => item.code === "hidden-character")?.detail,
    ).toContain("cannot tell whether they fall inside the destination authority");
    // Unchanged posture: an unlocatable character still refuses to open.
    expect(relative.actionPolicy).toBe("inspect-only");
  });

  it.each([
    "https:///ord\tinary-site.org/",
    "https:////ord\ninary-site.org:8443/path",
    "https://\\ord\rinary-site.org/",
    "https:\\\\ord\tinary-site.org/",
    "https:///ordinary-site.org:8\t443/",
  ])("keeps the browser host while refusing removed controls in %j", (source) => {
    const report = analyzeText(source);
    expect(field(report, "ascii-hostname").value).toBe("ordinary-site.org");
    expect(report.canonicalHref).toBe(new URL(source).href);
    expect(report.actionPolicy).toBe("inspect-only");
    expect(report.signals.map(({ code }) => code)).toContain("forbidden-authority-character");
    expect(report.signals.map(({ code }) => code)).not.toContain("hidden-character");
  });

  it.each([
    ["https://\t/ordinary-site.org/", true],
    ["h\tttps://ordinary-site.org/", true],
    ["https:/ordinary-site.org/\u00ad", true],
    ["https:bad host/\u00ad", false],
    [" \tht\ntps://[invalid", false],
    ["https:///bad host/path\u200b", false],
  ] as const)("avoids an unsupported authority claim for %j", (source, parsed) => {
    const report = analyzeText(source);
    expect(report.kind).toBe("web-url");
    expect(report.canonicalHref !== undefined).toBe(parsed);
    expect(report.actionPolicy).toBe("inspect-only");
    const codes = report.signals.map(({ code }) => code);
    expect(codes).toContain("hidden-character");
    expect(codes).not.toContain("forbidden-authority-character");
    expect(codes.includes("malformed-web-url")).toBe(!parsed);
  });

  it("keeps rewrites distinct from login text and controls after the host", () => {
    const rewritten = analyzeText("https:///ordinary-site.org:443/path\t@other");
    expect(rewritten.actionPolicy).toBe("confirm-web");
    expect(rewritten.signals.map(({ code }) => code)).toEqual(["hidden-character", "material-browser-rewrite"]);
    expect(field(rewritten, "port").value).toBe("443 (explicit)");
    expect(analyzeText("https:///ordinary-site.org/").signals.map(({ code }) => code))
      .toEqual(["material-browser-rewrite"]);
    for (const source of ["https:///@ordinary-site.org", "https:@ordinary-site.org", " https://@ordinary-site.org"]) {
      const report = analyzeText(source);
      expect(report.actionPolicy).toBe("inspect-only");
      expect(report.signals.map(({ code }) => code)).toContain("userinfo");
    }
  });

  it("calls a written port explicit even without a // separator", () => {
    // Both forms carry a written 8443. Reporting the scheme-relative one as
    // "(effective)" contradicted the non-default-port signal beside it.
    for (const original of [
      "https://openai.com:8443/",
      "https:openai.com:8443/",
    ]) {
      const report = analyzeText(original);
      expect(field(report, "port").value, original).toBe("8443 (explicit)");
      expect(report.signals.map((item) => item.code), original).toContain(
        "non-default-port",
      );
    }
    // A written default is elided by the browser and cannot be recovered from
    // the parse alone, so it stays "(effective)".
    expect(field(analyzeText("https://openai.com/"), "port").value).toBe(
      "443 (effective)",
    );
  });

  it("never presents a web report that silently lost a derived row", () => {
    // analyzeHttpUrl shares the same report budget but, unlike every
    // structured parser, it used to discard ReportFields.add's false return.
    // A single in-spec QR payload can spend the budget on the port, path,
    // query and fragment rows, after which "Original QR content" — and with
    // it the reviewed-destination summary — vanished from a report that still
    // rendered as complete. Declare the shortfall and withdraw the action.
    const starved = analyzeText(
      `http://a.com:${"0".repeat(2035)}80/${"1".repeat(2047)}?${"%01".repeat(256)}=X#${"%01".repeat(255)}=X`,
    );
    expect(starved.kind).toBe("web-url");
    expect(starved.displayFields.some((item) => item.id === "original")).toBe(false);
    expect(starved.signals.map((item) => item.code)).toContain("incomplete-report");
    expect(starved.actionPolicy).toBe("inspect-only");

    // The last row added is the first starved, so the local/special-purpose
    // destination category is lost before anything else — the same silent
    // drop, on the row that matters most for a loopback destination.
    const category = analyzeText(
      `http://127.0.0.1/${"1".repeat(2047)}?${"%01".repeat(256)}=X#${"%01".repeat(256)}=X`,
    );
    expect(
      category.displayFields.some((item) => item.id === "destination-category"),
    ).toBe(false);
    expect(category.signals.map((item) => item.code)).toContain("incomplete-report");
    expect(category.actionPolicy).toBe("inspect-only");

    // An ordinary address keeps every row and stays actionable.
    const ordinary = analyzeText("https://example.org/a?b=1#c=2");
    expect(ordinary.signals.map((item) => item.code)).not.toContain(
      "incomplete-report",
    );
    expect(ordinary.displayFields.some((item) => item.id === "original")).toBe(true);
  });

  it("reserves exact structured source before report-scalar highlight budgeting", () => {
    const source = [
      "BEGIN:VCARD",
      "VERSION:4.0",
      `FN:${"a".repeat(ANALYZER_LIMITS.fieldScalars)}`,
      `ORG:${"b".repeat(ANALYZER_LIMITS.fieldScalars)}`,
      `TITLE:${"c".repeat(ANALYZER_LIMITS.fieldScalars)}`,
      `NOTE:${"d".repeat(ANALYZER_LIMITS.fieldScalars)}`,
      "END:VCARD",
    ].join("\n");
    const report = analyzeText(source);

    expect(report.kind).toBe("contact");
    expect(field(report, "original").actionValue).toBe(source);
    expect(report.displayFields.at(-1)?.id).toBe("original");
    expect(report.displayFields.map((item) => item.id)).toEqual([
      "summary",
      "fn-0",
      "org-1",
      "title-2",
      "original",
    ]);
    expect(field(report, "summary")).toMatchObject({ count: 5, omittedCount: 2 });
  });

  it("classifies empty payload separately from whitespace text", () => {
    expect(analyzeText("").kind).toBe("empty");
    expect(analyzeText(" ").kind).toBe("text");
  });

  it("makes malformed or over-limit structured payloads decline completely", () => {
    const malformedWifi = analyzeText("WIFI:T:WPA;P:no-ssid;;");
    expect(malformedWifi.kind).toBe("text");
    expect(field(malformedWifi, "text")).toMatchObject({
      sensitive: true,
      masked: true,
      collapsed: true,
    });
    const tooMany = `WIFI:S:network;${Array.from(
      { length: ANALYZER_LIMITS.logicalFields + 1 },
      (_, index) => `X${index}:x;`,
    ).join("")};`;
    expect(field(analyzeText(tooMany), "text")).toMatchObject({
      sensitive: true,
      masked: true,
      collapsed: true,
    });
    const danglingEscape = "WIFI:S:network;P:supersecret\\";
    const declined = analyzeText(danglingEscape);
    expect(declined.actionPolicy).toBe("inspect-only");
    expect(field(declined, "text")).toMatchObject({
      actionValue: danglingEscape,
      sensitive: true,
      masked: true,
      collapsed: true,
    });
  });

  it.each([
    "sms:%?body=topsecret",
    "tel:%",
    "mailto:%",
    "geo:%",
    "MECARD:N;",
    "BEGIN:VCARD\nTEL:+15551234567",
    "BEGIN:VEVENT\nSUMMARY:Meeting\nEND:VTODO",
  ])("masks %s when a sensitive-prefix parse declines it", (text) => {
    const report = analyzeText(text);
    expect(report.kind).toBe("text");
    expect(report.actionPolicy).toBe("inspect-only");
    expect(field(report, "text")).toMatchObject({
      actionValue: text,
      sensitive: true,
      masked: true,
      collapsed: true,
    });
  });

  it("keeps ordinary text near a sensitive prefix unmasked", () => {
    const report = analyzeText("smsomething entirely ordinary");
    expect(report.kind).toBe("text");
    expect(field(report, "text")).toMatchObject({ sensitive: false, masked: false });
  });

  it("splits vCard lines at the first colon outside double quotes", () => {
    const report = analyzeText(
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        'TEL;X-LBL="ext:12":+15551234567',
        "FN:Alice",
        "END:VCARD",
      ].join("\r\n"),
    );
    expect(report.kind).toBe("contact");
    expect(field(report, "tel-0").value).toBe("+15551234567");
  });

  it.each([
    ['FN;X-NOTE="a;ENCODING=QUOTED-PRINTABLE;b":A=42', "A=42"],
    ['FN;X-NOTE="a;ENCODING=BASE64;b":A=42', "A=42"],
    ['FN;X-NOTE="a;CHARSET=OTHER;b";ENCODING="quoted-printable":A=42', "AB"],
    ['FN;ENCODING=QUOTED-PRINTABLE;X-NOTE="a;test:b;c";CHARSET="UTF-8":A=42', "AB"],
  ])("reads vCard metadata only at actual parameter boundaries in %s", (line, expected) => {
    const source = [
      "BEGIN:VCARD", 'VERSION;X-ID=abc=;X-NOTE="a;VALUE=uri;b";VALUE="text":4.0', line, "END:VCARD",
    ].join("\r\n");
    const report = analyzeText(source);
    expect(report.kind).toBe("contact");
    expect(field(report, "fn-0")).toMatchObject({ actionValue: expected, sensitive: true, masked: true });
    expect(field(report, "original").actionValue).toBe(source);
  });

  it.each([
    'FN;X-NOTE="a;ENCODING=QUOTED-PRINTABLE;b:A=42',
    "FN;ENCODING=QUOTED-PRINTABLE;ENCODING=8BIT:A=42",
    "FN;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8;CHARSET=US-ASCII:A=42",
  ])("declines ambiguous vCard encoding in %s", (line) => {
    const source = ["BEGIN:VCARD", "VERSION:4.0", line, "END:VCARD"].join("\n");
    const report = analyzeText(source);
    expect(report.kind).toBe("text");
    expect(field(report, "text")).toMatchObject({ actionValue: source, sensitive: true, masked: true });
  });

  it("strips an RFC 6350 group prefix before the property lookup", () => {
    const report = analyzeText(
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "item1.EMAIL:alice@example.test",
        "FN:Alice",
        "END:VCARD",
      ].join("\r\n"),
    );
    expect(report.kind).toBe("contact");
    expect(field(report, "email-0").value).toBe("alice@example.test");
  });

  it("decodes quoted-printable vCard values and keeps invalid escapes literal", () => {
    const decoded = analyzeText(
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "N;ENCODING=QUOTED-PRINTABLE:=4A=6f=68=6E",
        "FN:Alice",
        "END:VCARD",
      ].join("\r\n"),
    );
    expect(field(decoded, "n-0").value).toBe("John");
    const literal = analyzeText(
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "N;ENCODING=QUOTED-PRINTABLE:=ZZok",
        "FN:Alice",
        "END:VCARD",
      ].join("\r\n"),
    );
    expect(field(literal, "n-0").value).toBe("=ZZok");
  });

  it.each([
    ["A=00B", "A\u0000B", "A[U+0000]B"],
    ["=EF=BB=BFName", "\uFEFFName", "[U+FEFF]Name"],
    ["A=00B\\,C\\nD", "A\u0000B,C\nD", "A[U+0000]B,C[U+000A]D"],
  ])("retains control characters from quoted-printable names %s", (encoded, actionValue, value) => {
    const source = "BEGIN:VCARD\nVERSION:4.0\nFN;ENCODING=QUOTED-PRINTABLE:" + encoded + "\nEND:VCARD";
    const report = analyzeText(source);
    expect(field(report, "fn-0")).toMatchObject({ value, actionValue, escapedForDisplay: true });
    expect(field(report, "original")).toMatchObject({ actionValue: source, masked: true });
  });

  it.each([
    "FN;ENCODING=QUOTED-PRINTABLE:A=FFB",
    'FN;ENCODING="QUOTED-PRINTABLE":A=FFB',
    "FN;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:=C3",
    "FN;CHARSET=US-ASCII;ENCODING=QUOTED-PRINTABLE:Ren=C3=A9",
  ])("declines a quoted-printable name with incompatible bytes in %s", (line) => {
    const source = ["BEGIN:VCARD", "VERSION:4.0", line, "END:VCARD"].join("\r\n");
    const report = analyzeText(source);
    expect(report.kind).toBe("text");
    expect(field(report, "text")).toMatchObject({ actionValue: source, masked: true });
  });

  it("accepts the standard terminal CRLF and declines extra trailing newlines", () => {
    const compliant = analyzeText(
      `${["BEGIN:VCARD", "VERSION:4.0", "FN:Alice", "END:VCARD"].join("\r\n")}\r\n`,
    );
    expect(compliant.kind).toBe("contact");
    expect(field(compliant, "fn-0").value).toBe("Alice");

    const doubled = analyzeText(
      `${["BEGIN:VCARD", "VERSION:4.0", "FN:Alice", "END:VCARD"].join("\r\n")}\r\n\r\n`,
    );
    expect(doubled.kind).toBe("text");
    expect(field(doubled, "text")).toMatchObject({
      sensitive: true,
      masked: true,
      collapsed: true,
    });
  });

  it("declines quoted-printable values with legacy charsets or soft line breaks", () => {
    const utf8 = analyzeText(
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Ren=C3=A9",
        "END:VCARD",
      ].join("\r\n"),
    );
    expect(field(utf8, "fn-0").value).toBe("René");

    const legacyCharset = analyzeText(
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "FN;CHARSET=ISO-8859-1;ENCODING=QUOTED-PRINTABLE:Ren=E9",
        "END:VCARD",
      ].join("\r\n"),
    );
    expect(legacyCharset.kind).toBe("text");
    expect(field(legacyCharset, "text")).toMatchObject({
      sensitive: true,
      masked: true,
      collapsed: true,
    });

    // A trailing "=" continues on the next physical line, which unfolding
    // already split off; a spec-compliant importer would join them, so the
    // summary must decline rather than show different fields.
    const softBreak = analyzeText(
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "NOTE;ENCODING=QUOTED-PRINTABLE:ignore this=",
        "TEL:+19005550100",
        "FN:Alice",
        "END:VCARD",
      ].join("\r\n"),
    );
    expect(softBreak.kind).toBe("text");
    expect(field(softBreak, "text")).toMatchObject({
      sensitive: true,
      masked: true,
      collapsed: true,
    });
  });

  it("decodes percent-encoded mailto header field names", () => {
    const encoded = analyzeText(
      "mailto:alice@example.test?%62%63%63=carol@example.test&%62%6f%64%79=hidden",
    );
    expect(encoded.kind).toBe("email");
    expect(field(encoded, "bcc").value).toBe("carol@example.test");
    expect(field(encoded, "body").value).toBe("hidden");

    const encodedTo = analyzeText("mailto:?%74%6f=evil@example.test");
    expect(field(encodedTo, "recipient").value).toBe("evil@example.test");

    // A mixed-encoding duplicate is still a duplicate, and an undecodable
    // field name declines rather than hide a header from the summary.
    expect(analyzeText("mailto:a@example.test?bcc=x&%62%63%63=y").kind).toBe("text");
    expect(analyzeText("mailto:a@example.test?b%ZZcc=x").kind).toBe("text");
  });

  it("counts omitted headers against the URI field limit and preserves literal plus signs", () => {
    const unknown = Array.from({ length: ANALYZER_LIMITS.logicalFields - 1 }, () => "x=private");
    const source = "mailto:?to=a+b@example.org&" + unknown.join("&");
    const report = analyzeText(source);
    expect(field(report, "recipient").value).toBe("a+b@example.org");
    expect(field(report, "summary")).toMatchObject({
      count: ANALYZER_LIMITS.logicalFields, omittedCount: unknown.length,
    });
    const over = analyzeText(source + "&another=private");
    expect(over.kind).toBe("text");
    expect(field(over, "text")).toMatchObject({ masked: true, actionValue: source + "&another=private" });
  });

  it.each([
    ["a@example.org?subject=Meeting#notes&bcc=b@example.org", "a@example.org", "Meeting"],
    ["a@example.org#notes?bcc=b@example.org", "a@example.org", undefined],
    ["a%23b@example.org?subject=Meeting%23notes#%ZZ", "a#b@example.org", "Meeting#notes"],
  ] as const)("separates the raw mailto fragment before decoding %s", (rest, recipient, subject) => {
    const report = analyzeText("mailto:" + rest);
    expect(report.kind).toBe("email");
    expect(field(report, "recipient").value).toBe(recipient);
    expect(report.displayFields.find((item) => item.id === "subject")?.value).toBe(subject);
    expect(report.displayFields.some((item) => item.id === "bcc")).toBe(false);
    expect(field(report, "original")).toMatchObject({ actionValue: "mailto:" + rest, masked: true });
  });

  it("shows the complete RFC 5724 destination including phone-context", () => {
    const context = analyzeText("sms:7042;phone-context=example.com?body=hi");
    expect(context.kind).toBe("sms");
    expect(field(context, "recipient").value).toBe("7042;phone-context=example.com");

    const multi = analyzeText("sms:7042;phone-context=+1,+15559876543");
    expect(field(multi, "recipient").value).toBe(
      "7042;phone-context=+1,+15559876543",
    );

    const none = analyzeText("sms:?body=hi");
    expect(none.kind).toBe("text");
    expect(field(none, "text")).toMatchObject({ sensitive: true, masked: true });
  });

  it("shows prefilled message and mail bodies as inspectable fields", () => {
    const sms = analyzeText("sms:+15551234?body=Meet%20at%20noon");
    expect(sms.kind).toBe("sms");
    expect(field(sms, "body")).toMatchObject({
      value: "Meet at noon",
      collapsed: true,
      reportPolicy: "hidden",
    });
    const mail = analyzeText(
      "mailto:alice@example.test?subject=Hello%20there&body=See%20attached",
    );
    expect(mail.kind).toBe("email");
    expect(field(mail, "subject").value).toBe("Hello there");
    expect(field(mail, "body")).toMatchObject({
      value: "See attached",
      collapsed: true,
      reportPolicy: "hidden",
    });
  });

  it("surfaces the SMSTO colon-form prefilled message", () => {
    const sms = analyzeText("SMSTO:+15551234:Meet at noon");
    expect(sms.kind).toBe("sms");
    expect(field(sms, "recipient").value).toBe("+15551234");
    expect(field(sms, "body")).toMatchObject({
      value: "Meet at noon",
      collapsed: true,
      reportPolicy: "hidden",
    });
  });

  it.each(["SMSTO", "MMSTO"])("keeps %s bodies literal and private", (scheme) => {
    for (const body of ["Get 50% off", "50%25", "Bad %ZZ and %2", "a?body=1#two:three", "%23"]) {
      const source = `${scheme}:+15551234567:${body}`;
      const report = analyzeText(source);
      expect(report.kind).toBe("sms");
      expect(field(report, "recipient").actionValue).toBe("+15551234567");
      expect(field(report, "body")).toMatchObject({ value: body, actionValue: body, sensitive: true, masked: true });
      expect(report.displayFields.some(({ id }) => id === "fragment")).toBe(false);
      expect(field(report, "original").actionValue).toBe(source);
    }
  });

  it.each(["sms", "mms"])("separates %s fragments before decoding query fields", (scheme) => {
    for (const [suffix, expected] of [
      ["?body=Hi#note", "Hi"],
      ["?body=Hi%23note#part&body=Later", "Hi#note"],
      ["?extra=1#part&body=Later", undefined],
      ["#part?body=Later", undefined],
    ]) {
      const source = `${scheme}:+15551234${suffix}`;
      const report = analyzeText(source);
      expect(report.kind).toBe("sms");
      expect(report.displayFields.find(({ id }) => id === "body")?.actionValue).toBe(expected);
      expect(field(report, "fragment").value).toBe("Excluded from message fields");
      expect(field(report, "original").actionValue).toBe(source);
    }
    const escaped = analyzeText(`${scheme}:+15551234?body=Hi%23note`);
    expect(field(escaped, "body").actionValue).toBe("Hi#note");
    expect(escaped.displayFields.some(({ id }) => id === "fragment")).toBe(false);
  });

  it("shows mailto to, cc, and bcc addresses instead of an empty recipient", () => {
    const mail = analyzeText(
      "mailto:?to=alice@example.test&cc=bob@example.test&bcc=carol@example.test",
    );
    expect(mail.kind).toBe("email");
    expect(field(mail, "recipient").value).toBe("alice@example.test");
    expect(field(mail, "cc")).toMatchObject({
      value: "bob@example.test",
      reportPolicy: "hidden",
    });
    expect(field(mail, "bcc")).toMatchObject({
      value: "carol@example.test",
      reportPolicy: "hidden",
    });

    const combined = analyzeText("mailto:alice@example.test?to=bob@example.test");
    expect(field(combined, "recipient").value).toBe(
      "alice@example.test, bob@example.test",
    );

    const none = analyzeText("mailto:?subject=Hi");
    expect(none.kind).toBe("email");
    expect(none.displayFields.some((item) => item.id === "recipient")).toBe(false);
  });

  it("declines to summarize a duplicated parameter rather than show one value", () => {
    const report = analyzeText("sms:+15551234?body=innocuous&body=hostile");
    expect(report.kind).toBe("text");
    expect(report.actionPolicy).toBe("inspect-only");
    expect(field(report, "text")).toMatchObject({
      actionValue: "sms:+15551234?body=innocuous&body=hostile",
      sensitive: true,
      masked: true,
      collapsed: true,
    });
  });

  it.each([
    "sms:+15551234?body=innocuous&body",
    "otpauth://totp/Alice?secret=JBSWY3DPEHPK3PXP&secret",
  ])("declines a key-only duplicate parameter in %s", (source) => {
    const report = analyzeText(source);
    expect(report.kind).toBe("text");
    expect(field(report, "text")).toMatchObject({
      actionValue: source,
      sensitive: true,
      masked: true,
    });
  });

  it("does not apply the SMSTO colon-body convention to RFC sms URIs", () => {
    const source = "sms:+15551234:prefilled";
    const report = analyzeText(source);
    expect(report.kind).toBe("text");
    expect(field(report, "text").actionValue).toBe(source);
  });

  it.each([
    "tel:",
    "tel:not-a-number",
    "tel:1234",
    "tel:+A1",
    "tel:+15551234;ext=ABC",
    "tel:+15551234%3Bext=123",
    "sms:+15551234%2C+15559876",
    "geo:",
    "geo:91,0",
    "geo:0,181",
    "geo:+1,2",
    "geo:.5,2",
    "geo:1.,2",
    "geo:1%2C2",
    "geo:1,2;u=not-a-number",
    "geo:1,2;u=1;u=2",
    "geo:1,2;foo;u=1",
    "geo:37.7,-122.4?q=Coffee%20Shop",
    "geo:garbage",
  ])(
    "declines a minimally invalid telephone or geo payload: %s",
    (source) => {
      const report = analyzeText(source);
      expect(report.kind).toBe("text");
      expect(field(report, "text").actionValue).toBe(source);
    },
  );

  it.each([
    "tel:+15551234;ext=123;foo",
    "geo:1,2;foo",
    "geo:1,2;crs=wgs84;u=3.5;foo",
  ])("accepts a bounded valid URI parameter form: %s", (source) => {
    expect(analyzeText(source).kind).not.toBe("text");
  });

  it("preserves literal question marks in a legacy SMSTO colon-form body", () => {
    const report = analyzeText("SMSTO:+15551234:Are you free?");
    expect(report.kind).toBe("sms");
    expect(field(report, "recipient").value).toBe("+15551234");
    expect(field(report, "body").value).toBe("Are you free?");
  });

  it("declines duplicated Wi-Fi fields rather than show one value", () => {
    const report = analyzeText("WIFI:T:WPA;S:LegitCafe;P:realpass;S:EvilAP;;");
    expect(report.kind).toBe("text");
    expect(report.actionPolicy).toBe("inspect-only");
    expect(field(report, "text")).toMatchObject({
      actionValue: "WIFI:T:WPA;S:LegitCafe;P:realpass;S:EvilAP;;",
      sensitive: true,
      masked: true,
      collapsed: true,
    });
    expect(analyzeText("WIFI:T:WPA;S:Cafe;P:shown;P:hidden;;").kind).toBe("text");
    expect(analyzeText("WIFI:S:Cafe;T:WPA;T:nopass;P:pw;;").kind).toBe("text");
    expect(analyzeText("WIFI:T:WPA;S:Cafe;P:pw;H:false;H:true;;").kind).toBe("text");
  });

  it("escapes Unicode line separators in structured field values", () => {
    const report = analyzeText("WIFI:T:WPA;S:Cafe\u2028Status: safe;P:pw;;");
    expect(report.kind).toBe("wifi");
    expect(field(report, "ssid").value).toBe("Cafe[U+2028]Status: safe");
  });

  it("declines calendar content outside the closed root object", () => {
    const trailingProperty = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:Team lunch",
      "END:VEVENT",
      "END:VCALENDAR",
      "SUMMARY:Spoofed trailing event",
    ].join("\n");
    expect(analyzeText(trailingProperty).kind).toBe("text");

    const secondObject = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:Team lunch",
      "END:VEVENT",
      "END:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:Spoofed second object",
      "END:VEVENT",
    ].join("\n");
    expect(analyzeText(secondObject).kind).toBe("text");

    const terminalNewline = analyzeText(
      `${["BEGIN:VEVENT", "SUMMARY:Meeting", "END:VEVENT"].join("\r\n")}\r\n`,
    );
    expect(terminalNewline.kind).toBe("calendar");
  });

  it.each([
    [
      "back-to-back cards",
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "FN:Alice",
        "END:VCARD",
        "BEGIN:VCARD",
        "VERSION:4.0",
        "FN:Bob",
        "END:VCARD",
      ].join("\n"),
    ],
    [
      "nested cards",
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "FN:Alice",
        "BEGIN:VCARD",
        "VERSION:4.0",
        "FN:Bob",
        "END:VCARD",
        "END:VCARD",
      ].join("\n"),
    ],
  ])("rejects %s instead of merging contacts", (_name, text) => {
    const report = analyzeText(text);
    expect(report.kind).toBe("text");
    expect(field(report, "text")).toMatchObject({
      actionValue: text,
      sensitive: true,
      masked: true,
    });
  });

  it("accepts parameterized vCard 4 VERSION and multiple formatted names", () => {
    const report = analyzeText(
      [
        "BEGIN:VCARD",
        "VERSION;VALUE=text:4.0",
        "FN;LANGUAGE=en:Alice",
        "FN;LANGUAGE=fr:Alicia",
        "END:VCARD",
      ].join("\r\n"),
    );
    expect(report.kind).toBe("contact");
    expect(field(report, "fn-0")).toMatchObject({ label: "Name (1 of 2)", value: "Alice", masked: true });
    expect(field(report, "fn-1")).toMatchObject({ label: "Name (2 of 2)", value: "Alicia", masked: true });
  });

  it("accepts a bounded vCard value folded across more than four physical lines", () => {
    const report = analyzeText(
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "FN:A",
        " l",
        " i",
        " c",
        " e",
        " !",
        "END:VCARD",
      ].join("\r\n"),
    );
    expect(report.kind).toBe("contact");
    expect(field(report, "fn-0").value).toBe("Alice!");
  });

  it.each([
    ["missing VERSION", ["BEGIN:VCARD", "FN:Alice", "END:VCARD"]],
    ["missing 2.1 N", ["BEGIN:VCARD", "VERSION:2.1", "FN:Alice", "END:VCARD"]],
    ["empty 2.1 name", ["BEGIN:VCARD", "VERSION:2.1", "N:;;;;", "END:VCARD"]],
    ["hidden 2.1 name", ["BEGIN:VCARD", "VERSION:2.1", "N:\u200b;;;;", "END:VCARD"]],
    ["control-only 3.0 name", ["BEGIN:VCARD", "VERSION:3.0", "N:\u0000;;;;", "END:VCARD"]],
    ["mark-only 3.0 name", ["BEGIN:VCARD", "VERSION:3.0", "N:\u0301;;;;", "END:VCARD"]],
    ["hidden formatted name", ["BEGIN:VCARD", "VERSION:4.0", "FN:\u2060", "END:VCARD"]],
    ["skipped 2.1 name", ["BEGIN:VCARD", "VERSION:2.1", "N;ENCODING=B:YWJj", "END:VCARD"]],
    ["missing FN", ["BEGIN:VCARD", "VERSION:4.0", "N:Example;Alice", "END:VCARD"]],
    [
      "duplicate VERSION",
      ["BEGIN:VCARD", "VERSION:4.0", "VERSION:4.0", "FN:Alice", "END:VCARD"],
    ],
    ["late vCard 4 VERSION", ["BEGIN:VCARD", "FN:Alice", "VERSION:4.0", "END:VCARD"]],
    [
      "conflicting VERSION value parameter",
      ["BEGIN:VCARD", "VERSION;VALUE=uri:4.0", "FN:Alice", "END:VCARD"],
    ],
    [
      "vCard 3 without N",
      ["BEGIN:VCARD", "VERSION:3.0", "FN:Alice", "END:VCARD"],
    ],
    [
      "duplicate N",
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "FN:Alice",
        "N:Example;Alice;;;",
        "N:Example;Alicia;;;",
        "END:VCARD",
      ],
    ],
  ])("declines a vCard with %s", (_name, lines) => {
    const report = analyzeText(lines.join("\r\n"));
    expect(report.kind).toBe("text");
    expect(field(report, "text")).toMatchObject({ sensitive: true, masked: true });
  });

  it("rejects multiple VEVENT components instead of merging events", () => {
    const text = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:First",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "SUMMARY:Second",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");
    const report = analyzeText(text);
    expect(report.kind).toBe("text");
    expect(field(report, "text")).toMatchObject({ sensitive: true, masked: true });
  });

  it("isolates VALARM and VTODO properties from the reviewed event", () => {
    const text = [
      "BEGIN:VCALENDAR",
      "BEGIN:VTODO",
      "SUMMARY:Task title",
      "END:VTODO",
      "BEGIN:VEVENT",
      "SUMMARY:Event title",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "DESCRIPTION:Alarm text",
      "END:VALARM",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");
    const report = analyzeText(text);
    expect(report.kind).toBe("calendar");
    expect(field(report, "summary")).toMatchObject({ count: 4, omittedCount: 3 });
    expect(field(report, "summary-0").value).toBe("Event title");
    expect(report.displayFields.some((item) => item.value === "Task title")).toBe(false);
    expect(report.displayFields.some((item) => item.value === "Alarm text")).toBe(false);
  });

  it("does not attribute VTIMEZONE dates to the event", () => {
    const text = [
      "BEGIN:VCALENDAR",
      "BEGIN:VTIMEZONE",
      "TZID:America/New_York",
      "BEGIN:STANDARD",
      "DTSTART:19701101T020000",
      "END:STANDARD",
      "END:VTIMEZONE",
      "BEGIN:VEVENT",
      "SUMMARY:Review",
      "DTSTART:20260801T090000Z",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");
    const report = analyzeText(text);
    expect(report.kind).toBe("calendar");
    expect(field(report, "dtstart-1").value).toBe("20260801T090000Z");
    expect(report.displayFields.some((item) => item.value === "19701101T020000")).toBe(
      false,
    );
    expect(field(report, "summary")).toMatchObject({ count: 4, omittedCount: 2 });
  });

  it("keeps event timezone parameters attached to date-time values", () => {
    const report = analyzeText(
      [
        "BEGIN:VEVENT",
        "SUMMARY:Review",
        "DTSTART;TZID=America/New_York:20260801T090000",
        "END:VEVENT",
      ].join("\n"),
    );
    expect(field(report, "dtstart-1").value).toBe(
      "20260801T090000 (TZID=America/New_York)",
    );
  });

  it.each([
    [
      "a calendar without an event",
      ["BEGIN:VCALENDAR", "BEGIN:VTODO", "SUMMARY:Task", "END:VTODO", "END:VCALENDAR"].join("\n"),
    ],
    [
      "VTODO nested inside VEVENT",
      [
        "BEGIN:VEVENT",
        "SUMMARY:Event",
        "BEGIN:VTODO",
        "SUMMARY:Task",
        "END:VTODO",
        "END:VEVENT",
      ].join("\n"),
    ],
    [
      "VALARM directly inside VCALENDAR",
      [
        "BEGIN:VCALENDAR",
        "BEGIN:VALARM",
        "DESCRIPTION:Alarm",
        "END:VALARM",
        "END:VCALENDAR",
      ].join("\n"),
    ],
  ])("fails closed for %s", (_name, text) => {
    const report = analyzeText(text);
    expect(report.kind).toBe("text");
    expect(field(report, "text")).toMatchObject({ sensitive: true, masked: true });
  });

  it.each(["WIFI:S:", "otpauth:", "otpauth-migration:", "DPP:"])(
    "keeps an over-limit %s payload masked when structured parsing declines it",
    (prefix) => {
      const report = analyzeText(`${prefix}${"x".repeat(ANALYZER_LIMITS.fieldScalars + 1)}`);

      expect(report.kind).toBe("text");
      expect(report.actionPolicy).toBe("inspect-only");
      expect(field(report, "text")).toMatchObject({
        sensitive: true,
        masked: true,
        collapsed: true,
      });
    },
  );
});

describe("decoder trust boundary and report bounds", () => {
  it("does not make GS1 or ISO 15434 text URL-eligible", () => {
    const gs1 = analyzeText("https://example.com", "GS1");
    const iso = analyzeText("https://example.com", "ISO15434");
    expect(gs1).toMatchObject({ kind: "gs1", actionPolicy: "inspect-only" });
    expect(iso).toMatchObject({ kind: "iso-15434", actionPolicy: "inspect-only" });
    expect(gs1.canonicalHref).toBeUndefined();
    expect(iso.canonicalHref).toBeUndefined();
  });

  it("renders only byte count and the first 256 bytes for binary input", () => {
    const bytes = "ab".repeat(300);
    const input: AnalyzerInput = {
      rawBytes: { byteLength: 300, hex: bytes },
      contentType: "Binary",
      decoding: { kind: "binary", reason: "invalid-utf8", eci: null },
    };
    const report = analyzeDecodeResult(input);
    expect(report.kind).toBe("binary");
    expect(field(report, "byte-count").value).toBe("300");
    expect(field(report, "hex-preview").value).toBe(
      `${"ab".repeat(256)}… (300 bytes total)`,
    );
  });

  it("fails closed on an invalid FrozenBytes invariant", () => {
    const report = analyzeDecodeResult({
      rawBytes: { byteLength: 2, hex: "abc" },
      contentType: "Binary",
      decoding: { kind: "binary", reason: "invalid-utf8", eci: null },
    });
    expect(field(report, "byte-count").value).toBe("Unavailable");
    expect(report.actionPolicy).toBe("inspect-only");
  });

  it("identifies unsupported ECI without guessing a link or exporting bytes", () => {
    const hex = Buffer.from("https://ordinary-site.org/").toString("hex");
    const report = analyzeDecodeResult({
      rawBytes: { byteLength: hex.length / 2, hex },
      contentType: "Text",
      decoding: { kind: "binary", reason: "unsupported-eci", eci: null },
    });
    expect(report).toMatchObject({ kind: "binary", actionPolicy: "inspect-only" });
    expect(report.canonicalHref).toBeUndefined();
    expect(field(report, "encoding").value).toBe("Unsupported ECI assignment");
    expect(field(report, "hex-preview")).toMatchObject({ value: hex, reportPolicy: "hidden" });
  });

  it("surfaces only the no-ECI ISO-8859-1 fallback as context", () => {
    const decodedText = "caf\u00e9";
    const baseInput = {
      rawBytes: { byteLength: 4, hex: "636166e9" },
      contentType: "Text",
    } as const;
    const fallback = analyzeDecodeResult({
      ...baseInput,
      decoding: {
        kind: "text",
        text: decodedText,
        encoding: "iso-8859-1",
        eci: null,
      },
    });

    expect(fallback.actionPolicy).toBe(analyzeText(decodedText).actionPolicy);
    expect(fallback.signals).toContainEqual({
      code: "assumed-iso-8859-1",
      level: "context",
      title: "ISO-8859-1 assumed (no ECI marker)",
      detail:
        "The symbol did not declare an ECI encoding, and its bytes were not valid UTF-8, so QRWarden interpreted them as ISO-8859-1.",
    });

    const declared = analyzeDecodeResult({
      ...baseInput,
      decoding: {
        kind: "text",
        text: decodedText,
        encoding: "iso-8859-1",
        eci: { assignment: 3 },
      },
    });
    const utf8 = analyzeDecodeResult({
      ...baseInput,
      decoding: {
        kind: "text",
        text: decodedText,
        encoding: "utf-8",
        eci: null,
      },
    });

    expect(declared.signals.some((item) => item.code === "assumed-iso-8859-1"))
      .toBe(false);
    expect(utf8.signals.some((item) => item.code === "assumed-iso-8859-1"))
      .toBe(false);
  });

  it("bounds fields by Unicode scalar values, not UTF-16 code units", () => {
    const report = analyzeText("😀".repeat(ANALYZER_LIMITS.fieldScalars + 5));
    const text = field(report, "text");
    expect(Array.from(text.value)).toHaveLength(ANALYZER_LIMITS.fieldScalars);
    expect(text.truncated).toBe(true);
  });

  it("escapes and bounds a report replacement value like the display value", () => {
    const fields = new ReportFields();
    fields.add("x", "X", "short", {
      reportValue: `tail\u2028${"r".repeat(ANALYZER_LIMITS.fieldScalars + 5)}`,
    });
    const bounded = fields.value[0]!;
    expect(bounded.reportValue).toContain("[U+2028]");
    expect(Array.from(bounded.reportValue!)).toHaveLength(ANALYZER_LIMITS.fieldScalars);
    expect(bounded.truncated).toBe(true);
  });

  it("charges long replacement values against the global copied-report budget", () => {
    const fields = new ReportFields();
    for (let index = 0; index < 4; index += 1) {
      expect(
        fields.add(`replacement-${index}`, "Replacement", "x", {
          reportPolicy: "safe",
          reportValue: "r".repeat(ANALYZER_LIMITS.fieldScalars),
        }),
      ).toBe(true);
    }
    expect(
      fields.add("overflow", "Overflow", "would otherwise fit", {
        reportPolicy: "safe",
      }),
    ).toBe(false);
    expect(
      fields.value.reduce(
        (total, item) => total + Array.from(item.reportValue ?? item.value).length,
        0,
      ),
    ).toBeLessThanOrEqual(ANALYZER_LIMITS.reportScalars);
  });

  it("defaults every field to hidden from copied reports", () => {
    const fields = new ReportFields();
    fields.add("unclassified", "Unclassified", "attacker-controlled");
    fields.add("structural", "Structural", "safe summary", {
      reportPolicy: "safe",
    });

    expect(fields.value[0]?.reportPolicy).toBe("hidden");
    expect(fields.value[1]?.reportPolicy).toBe("safe");
  });

  it("keeps the exact action value separate from escaped and truncated display text", () => {
    const source = `before\u202Eafter${"😀".repeat(ANALYZER_LIMITS.fieldScalars + 5)}`;
    const text = field(analyzeText(source), "text");

    expect(text.actionValue).toBe(source);
    expect(text.value).not.toBe(source);
    expect(text.value).toContain("[U+202E]");
    expect(Array.from(text.value)).toHaveLength(ANALYZER_LIMITS.fieldScalars);
    expect(text.truncated).toBe(true);
  });

  it("deep-freezes the complete report graph", () => {
    const report = analyzeText("https://example.com");
    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.displayFields)).toBe(true);
    expect(Object.isFrozen(report.displayFields[0])).toBe(true);
    expect(Object.isFrozen(report.signals)).toBe(true);
    expect(Object.isFrozen(report.limitations)).toBe(true);
  });

  it("contains capabilities and observations but no verdict fields", () => {
    const report = analyzeText("https://example.com");
    expect(Object.keys(report)).toEqual([
      "schemaVersion",
      "analyzerVersion",
      "kind",
      "canonicalHref",
      "hostContext",
      "displayFields",
      "signals",
      "limitations",
      "actionPolicy",
    ]);
    expect(report.hostContext).toBe("example");
    expect(analyzeText("https://parking.sample-site.org/")).not.toHaveProperty("hostContext");
    const shared = analyzeText("https://visitor.pages.dev/?next=https://test.example");
    expect(shared.hostContext).toEqual({ privateSuffix: "pages.dev" });
    expect(Object.isFrozen(shared.hostContext)).toBe(true);
    expect(shared.actionPolicy).toBe("confirm-web");
    for (const prohibited of ["verdict", "score", "confidence"]) {
      expect(prohibited in report).toBe(false);
    }
  });
});

describe("private and incomplete evidence", () => {
  it("flags the preview limit without changing the full-address review requirement", () => {
    const fit = "https://pay.north-lot.pages.dev/?t=".padEnd(ANALYZER_LIMITS.fieldScalars, "a");
    const short = analyzeText(fit);
    expect(field(short, "original").truncated).toBe(false);
    expect(short.actionPolicy).toBe("confirm-web");
    expect(short.signals.map((s) => s.code)).not.toContain("partial-address");
    const source = fit + "x";
    const long = analyzeText(source);
    expect(field(long, "original").value).toBe(fit);
    expect(long.canonicalHref).toBe(source);
    expect(long.actionPolicy).toBe("confirm-web");
    expect(long.signals.map((s) => s.code)).toContain("partial-address");
    const blocked = analyzeText(source.replace("pay.", "store.example.org@pay."));
    expect(blocked.actionPolicy).toBe("inspect-only");
  });

  it.each([
    "  WIFI:T:WPA;S:Demo;P:example-key;;",
    "\tMAILTO:demo@example.org",
    " \nBEGIN:VCARD\nVERSION:4.0\nFN:Demo\nEND:VCARD",
    "\uFEFFotpauth://totp/Demo?secret=AAAAAAAAAAAAAAAA",
    "https://user:example-key@[broken",
    "   upi://pay?pa=demo%40example&am=1.00",
    "  example:private-reference",
  ])("preserves the exact source while masking ambiguous input %s", (source) => {
    const report = analyzeText(source);
    expect(report.actionPolicy).toBe("inspect-only");
    expect(report.displayFields).toHaveLength(1);
    expect(report.displayFields[0]).toMatchObject({
      actionValue: source, masked: true, sensitive: true, reportPolicy: "hidden",
    });
  });

  it("distinguishes a bounded hex preview from complete bytes", () => {
    const report = analyzeDecodeResult({
      rawBytes: { byteLength: 257, hex: "01".repeat(257) },
      contentType: "Binary",
      decoding: { kind: "binary", reason: "binary", eci: null },
    });
    expect(field(report, "hex-preview")).toMatchObject({ count: 257, omittedCount: 1 });
  });
});
