import { describe, expect, it } from "vitest";
import { analyzeText, loginSeparator } from "../../src/analyzer";
import { selectedReport, type Selection } from "../../src/app/reportState";
import { COPY } from "../../src/copy";
import { kindLabel, redactedSummary, reviewFor, sharesHostWithDifferentAddress } from "../../src/render/review";

function chooser(reports: readonly (ReturnType<typeof analyzeText> | null)[]): Selection {
  return {
    width: 400,
    height: 100,
    entries: reports.map((report, index) => {
      const x = index * 30 + 20;
      return {
        originalIndex: index, row: 1, column: index + 1, report,
        position: {
          topLeft: { x, y: 40 }, topRight: { x: x + 20, y: 40 },
          bottomLeft: { x, y: 60 }, bottomRight: { x: x + 20, y: 60 },
        },
      };
    }),
  };
}

describe("the decision shown before acting", () => {
  it.each([
    "https://ordinary-site.org/",
    "https://ordinary-site.org/a",
    "https://ordinary-site.org/?ticket=private",
    "https://ordinary-site.org/#section",
    "https://north-lot.pages.dev/pay?ticket=one#receipt",
  ])("offers full review without adding a warning to %s", (source) => {
    const report = analyzeText(source);
    const decision = reviewFor(report);
    expect(report.actionPolicy).toBe("confirm-web");
    expect(report.signals.some((item) => item.level === "review")).toBe(false);
    expect(decision.policy).toBe("confirm-web");
    expect(decision.address?.href).toBe(source);
    expect(decision.status).toMatchObject({ tone: "neutral", heading: COPY.noReviewHeading });
  });

  it.each([
    "café", "cafe\u0301", "Straße", "مكتبة", "नमस्ते", "日本語", "คำทดสอบ", "📚",
  ])("compares UTF-8 serialization of %s without changing the reviewed address", (value) => {
    const source = "https://ordinary-site.org/" + value + "/%2f?" + value + "=1#" + value;
    const decision = reviewFor(analyzeText(source));
    expect(decision.status.tone).toBe("neutral");
    expect(decision.policy).toBe("confirm-web");
    expect(decision.address?.href).toBe(new URL(source).href);
    expect(redactedSummary(analyzeText(source))).not.toContain(value);
  });

  it.each([
    "/café/../book", "/café/%2e%2E/book", "/café\\book", "/café\u00a0",
    "/café  book", "/café /book", "/café/ book", "/café book ", "/café book/../other",
    "/café https://other.org/",
    "/café?reading list", "/café#reading list", "/café book\u200b", "/café book\t", "/café book\n",
    "/café\u0600", "/café\u{13430}", "/café\ue000", "/café\u2800", "/café\ufffd", "/café\ud800",
  ])("continues to flag a material or unclear change to %s", (suffix) => {
    const report = analyzeText("https://ordinary-site.org" + suffix);
    expect(report.signals.map(({ code }) => code)).toContain("material-browser-rewrite");
    expect(report.signals.map(({ code }) => code)).not.toContain("escaped-path-space");
  });

  it.each(["/reading list", "/café book", "/日 本", "/a b c/file name.pdf?x=%20#part"])(
    "explains routine path escaping without changing the review or exact source for %s", (path) => {
      const source = "https://ordinary-site.org" + path;
      const report = analyzeText(source);
      const decision = reviewFor(report);
      expect(report.displayFields.find((field) => field.id === "original")?.actionValue).toBe(source);
      expect(report.signals).toMatchObject([{ code: "escaped-path-space", level: "context" }]);
      expect(decision.status.tone).toBe("neutral");
      expect(decision.policy).toBe("confirm-web");
      expect(decision.address?.href).toBe(new URL(source).href);
      expect(decision.address?.pathname).toContain("%20");
      expect(redactedSummary(report)).not.toContain(path);
    },
  );

  it("keeps other warnings and opening restrictions when a path also contains a space", () => {
    expect(reviewFor(analyzeText("https://forms.gle/a b")).status.primary).toBe("link-shortener");
    for (const host of ["user@ordinary-site.org", "ord\tinary-site.org", "_name.ordinary-site.org",
      "ord inary-site.org", "ordinary-site.org\n"]) {
      expect(reviewFor(analyzeText("https://" + host + "/a b")).policy).toBe("inspect-only");
    }
  });

  it.each(["\u200b", "\u202e", "\u2066", "\ufe0f", "\u{e0100}"])(
    "keeps both hidden-character and rewrite warnings for %j", (character) => {
      const report = analyzeText("https://ordinary-site.org/café" + character);
      expect(report.signals.map(({ code }) => code)).toEqual(["hidden-character", "material-browser-rewrite"]);
    },
  );

  it("lets more important context lead when a path uses visible non-ASCII text", () => {
    expect(reviewFor(analyzeText("http://ordinary-site.org/café")).status.primary).toBe("http");
    expect(reviewFor(analyzeText("https://t.co/読む")).status.primary).toBe("link-shortener");
    expect(reviewFor(analyzeText("https://ordinary-site.org/#café=https://books.org")).status.primary)
      .toBe("embedded-address");
  });

  it("warns about an ambiguous fragment address without showing either possible site in the summary", () => {
    const source = "https://outer.net/#url=https://inner.example&email=a@b.example";
    const report = analyzeText(source);
    const decision = reviewFor(report);
    expect(decision.status).toMatchObject({
      primary: "embedded-address", tone: "review", body: COPY.reviewReasons["embedded-address"],
    });
    expect(decision.address?.href).toBe(source);
    expect(decision.signals[0]?.privateHosts).toBeUndefined();
    expect(redactedSummary(report)).not.toMatch(/inner|email|b\.example/iu);
  });

  it.each([
    ["tel:5551234567", "Possible phone number"],
    ["tel:202-555-0123", "Possible phone number"],
    ["sms:12345?body=private", "Possible message"],
    ["sms:202-555-0123?body=private", "Possible message"],
    ["SMSTO:12345:private", "Possible message"],
    ["SMSTO:202-555-0123:private", "Possible message"],
    ["tel:private", "Text"],
    ["tel:202--555-0123", "Text"],
    ["tel:202-555-0123-", "Text"],
    ["tel:123456789012345678901", "Text"],
  ])("keeps unconfirmed contact data in %s masked and inert", (source, label) => {
    const report = analyzeText(source);
    expect(kindLabel(report)).toBe(label);
    expect(report).toMatchObject({ kind: "text", actionPolicy: "inspect-only" });
    expect(report.displayFields).toMatchObject([{ actionValue: source, masked: true, sensitive: true }]);
    expect(redactedSummary(report)).not.toMatch(/12345|202-555|private/iu);
  });

  it.each([
    ["geo:0,0?q=Private+Place", "Possible map search", "geo"],
    ["geo:37.7,-122.4?q=Private%20Place%2C%20CA&z=10", "Possible map search", "geo"],
    ["otpauth-migration://offline?data=ZXhhbXBsZQ%3D%3D", "Possible authenticator export", "otp"],
    ["otpauth://totp/Private?secret=MZXW6%3D%3D%3D", "Possible sign-in code setup", "otp"],
    ["otpauth://hotp/Private?secret=MZXW6YQ=&counter=8", "Possible sign-in code setup", "otp"],
    // ZXing's Android encoder can emit N without the required 3.0 FN.
    ["BEGIN:VCARD\nVERSION:3.0\nN:Private\nURL:https://inner.example/\nEND:VCARD", "Possible contact", "contact"],
  ] as const)("gives a tentative hint for %s without extracting fields", (source, label, kind) => {
    const report = analyzeText(source);
    expect(report).toMatchObject({ kind: "text", actionPolicy: "inspect-only", signals: [] });
    expect(report.canonicalHref).toBeUndefined();
    expect(kindLabel(report)).toBe(label);
    expect(reviewFor(report).status.body).toBe(COPY.inspectionNotes[kind]);
    expect(report.displayFields).toMatchObject([{
      id: "text", actionValue: source, sensitive: true, masked: true, collapsed: true, reportPolicy: "hidden",
    }]);
    expect(redactedSummary(report)).not.toMatch(/Private|37\.7|ZXhh|MZXW|inner|counter=|geo:|VCARD/iu);
  });

  it.each([
    "geo:91,2?q=Private",
    "geo:0,0?q=One&%71=Two",
    "geo:1,2?x=Private",
    "geo:0,0?q=%20",
    "geo:0,0?q=Private#fragment",
    "otpauth-migration://offline?data=ABC&data=DEF",
    "otpauth-migration://offline?data=INV@LID",
    "otpauth-migration://offline?data=",
    "otpauth://totp/Private?secret=MX======&secret=MY======",
    "otpauth://totp/Private?secret=MY=",
    "otpauth://totp/Private?secret=M=======",
    "otpauth://totp/Private?secret=MZX=====",
    "otpauth://totp/Private?secret=MZXW6Y==",
    "otpauth://hotp/Private?secret=MY======",
    "BEGIN:VCARD\nVERSION:3.0\nN:Private\nN:Duplicate\nEND:VCARD",
  ])("declines even a tentative label for inconsistent %s", (source) => {
    const report = analyzeText(source);
    expect(kindLabel(report)).toBe("Text");
    expect(report.displayFields).toMatchObject([{ actionValue: source, sensitive: true, masked: true }]);
    expect(report.actionPolicy).toBe("inspect-only");
  });

  it("retains the selected number, coarse location and original action policy", () => {
    const ordinary = analyzeText("https://north-lot.pages.dev/pay?ticket=one");
    const other = analyzeText("https://other.example.com@books.example.org/");
    const flagged = analyzeText("http://127.0.0.1:8080/review");
    const selection = chooser([null, ordinary, other, flagged]);
    expect(selectedReport(selection, -1)).toBeNull();
    expect(selectedReport(selection, 0)).toBeNull();
    expect(selectedReport(selection, 4)).toBeNull();
    const choice = selectedReport(selection, 1)!;
    expect(Object.isFrozen(choice)).toBe(true);
    expect(Object.isFrozen(choice.choice)).toBe(true);
    expect(choice).toEqual({
      ...ordinary,
      choice: { number: 2, total: 4, region: "left", row: 1, column: 2, needsCell: true },
      actionPolicy: "confirm-web",
    });
    expect(ordinary.actionPolicy).toBe("confirm-web");
    expect(reviewFor(choice).policy).toBe("confirm-web");
    expect(reviewFor(choice).status).toEqual(reviewFor(ordinary).status);
    expect(redactedSummary(choice)).toMatch(/Code 2 of 4 · left · Row\s1, column\s2/u);
    expect(redactedSummary(choice)).not.toContain("ticket=one");
    expect(reviewFor(choice).address?.href).toBe("https://north-lot.pages.dev/pay?ticket=one");
    expect(selectedReport(selection, 2)?.actionPolicy).toBe("inspect-only");
    expect(reviewFor(selectedReport(selection, 3)!).status).toEqual(reviewFor(flagged).status);
  });

  it("distinguishes canonical addresses on a shared host without retaining a sibling", () => {
    const base = analyzeText("https://tickets.example.org/park?a=1#entry");
    const equal = analyzeText("HTTPS://TICKETS.example.org:443/park?a=1#entry");
    const differentHost = analyzeText("https://parking.example.org/park?a=1#entry");
    const ordinary = chooser([base, equal, differentHost, null]);
    expect(sharesHostWithDifferentAddress(base, ordinary.entries)).toBe(false);
    for (const suffix of ["/other?a=1#entry", "/park?a=PRIVATE#entry", "/park?a=1#exit", ":8443/park"]) {
      const other = analyzeText("https://tickets.example.org" + suffix);
      const pair = chooser([base, other]);
      expect(sharesHostWithDifferentAddress(base, pair.entries)).toBe(true);
      expect(sharesHostWithDifferentAddress(other, pair.entries)).toBe(true);
      const choice = selectedReport(pair, 0)!;
      expect(JSON.stringify(choice)).not.toContain(other.canonicalHref);
      expect(redactedSummary(choice)).not.toContain("PRIVATE");
    }
  });

  it("only marks the authority separator before the displayed site", () => {
    const prefix = "https://demo@example.org";
    const host = "books.example.org";
    expect(loginSeparator(prefix + "@BOOKS.example.org:8080/hi@other", host)).toBe(prefix.length);
    expect(loginSeparator("https://" + host + "/?email=demo@" + host, host)).toBeNull();
    expect(loginSeparator(prefix + "@different.example.org", host)).toBeNull();
    expect(loginSeparator("https:demo@" + host, host)).toBeNull();
    expect(loginSeparator("https:///demo@" + host, host)).toBe("https:///demo".length);
    expect(loginSeparator("https:///" + host + "/path@" + host, host)).toBeNull();
    expect(loginSeparator("https://demo@%62ooks.example.org", host)).toBeNull();
  });

  it("treats writing systems across labels as context without weakening individual warnings", () => {
    const across = reviewFor(analyzeText("https://пример.com"));
    expect(across.signals.find((item) => item.code === "mixed-scripts")?.level).toBe("context");
    expect(across.status.tone).toBe("neutral");
    expect(across.policy).toBe("confirm-web");

    const within = reviewFor(analyzeText("https://аbc.com"));
    expect(within.signals.find((item) => item.code === "mixed-scripts")?.level).toBe("review");
    expect(within.status.tone).toBe("review");
    const lookalike = reviewFor(analyzeText("https://раур.com"));
    expect(lookalike.signals.find((item) => item.code === "mixed-scripts")?.level).toBe("context");
    expect(lookalike.status.primary).toBe("confusable-label");
    expect(reviewFor(analyzeText("https://b00ks.com")).signals.some((item) => item.code === "confusable-label"))
      .toBe(false);
    expect(COPY.offlineLimitations).toContain("ASCII");
  });

  it("explains the login even when special-use and HTTP signals precede it", () => {
    const decision = reviewFor(analyzeText("http://carpark.example.com@books.example.org/"));
    expect(decision).toMatchObject({
      site: { host: "books.example.org", parent: "example.org" },
      status: { body: COPY.userInfoBody, tone: "unavailable" },
      policy: "inspect-only",
    });
    expect(JSON.stringify(decision.site)).not.toContain("carpark");
    expect(decision.signals[0]?.code).toBe("userinfo");
  });

  it.each([
    ["tg://login?token=TEST", "sign-in"],
    ["sgnl://linkdevice?uuid=TEST", "device"],
  ])("explains a sensitive app request in the first sentence", (text, hint) => {
    const decision = reviewFor(analyzeText(text));
    expect(decision.policy).toBe("inspect-only");
    expect(decision.status.body).toContain(hint);
    expect(decision.status.body).not.toContain("TEST");
  });

  it.each(["localhost", "127.0.0.1", "[::1]"])("explains the receiver of a link to %s", (host) => {
    const decision = reviewFor(analyzeText(`http://${host}:8080/`));
    expect(decision.policy).toBe("confirm-web");
    expect(decision.address?.host).toBe(host + ":8080");
    expect(decision.status.body).toBe(COPY.loopbackNote);
  });

  it("distinguishes mapped loopback from translated addresses and ignores display labels", () => {
    const report = analyzeText("http://[::ffff:127.0.0.1]:8080/");
    const fields = report.displayFields.map((field) => field.id === "destination-category"
      ? { ...field, value: "Test label" } : field);
    expect(reviewFor({ ...report, displayFields: fields }).status.body).toBe(COPY.loopbackNote);
    expect(reviewFor(analyzeText("https://[64:ff9b::7f00:1]")).status.body).not.toBe(COPY.loopbackNote);
    expect(reviewFor(analyzeText("http://service.localhost.:4444")).status.body).toBe(COPY.loopbackNote);
  });

  it("points out the shared ending without confusing it with a similarly named subdomain", () => {
    const tenant = reviewFor(analyzeText("https://parking.pages.dev./ticket"));
    expect(tenant.status.body).toContain("pages.dev");
    expect(tenant.policy).toBe("confirm-web");
    const example = reviewFor(analyzeText("https://book.example.org"));
    expect(example.status.body).toBe(COPY.exampleNote);
    expect(example.policy).toBe("confirm-web");
    expect(reviewFor(analyzeText("https://book.example.org.test")).status.body).not.toBe(COPY.exampleNote);
    expect(tenant.site?.parent).toBeNull();
    const other = reviewFor(analyzeText("https://parking.pages.dev.other-site.org"));
    expect(other.status.body).not.toContain("pages.dev");
    expect(other.site?.parent).toBe("other-site.org");
    expect(other.status.body).toBe(COPY.subdomainNote);
    const bare = reviewFor(analyzeText("https://other-site.org"));
    expect(bare.status.body).toContain("address you already trust");
    expect(bare.status.body).not.toContain("main domain");
  });

  it("skips routine www advice while keeping the actual site, parent and platform context", () => {
    for (const host of ["www.ordinary-site.org", "www.ordinary-site.org."]) {
      const plain = reviewFor(analyzeText("https://" + host));
      expect(plain.site).toMatchObject({ host, parent: "ordinary-site.org" });
      expect(plain.status.body).toBe(COPY.noReviewBody);
    }
    expect(reviewFor(analyzeText("https://www.other.ordinary-site.org")).status.body).toBe(COPY.subdomainNote);
    expect(reviewFor(analyzeText("https://www.sample.pages.dev")).status.body).toBe(COPY.sharedSuffixNote("pages.dev"));
    expect(reviewFor(analyzeText("https://www.linktr.ee")).status.primary).toBe("shared-platform");
  });

  it.each(["sites.google.com", "docs.google.com", "sharepoint.com", "linktr.ee"])(
    "explains shared publishing only at complete label boundaries for %s", (host) => {
      for (const name of [host, "tenant." + host, "sub.tenant." + host.toUpperCase() + "."]) {
        const source = "https://" + name + "/view/PRIVATE";
        const report = analyzeText(source);
        const decision = reviewFor(report);
        expect(decision.site?.host).toBe(name.toLowerCase());
        expect(decision.status).toMatchObject({ tone: "neutral", primary: "shared-platform" });
        expect(decision.status.body).toContain("Different people can publish");
        expect(decision.address?.href).toBe(new URL(source).href);
        expect(decision.policy).toBe("confirm-web");
        expect(redactedSummary(report)).not.toContain("PRIVATE");
      }
      for (const name of ["other" + host, host + ".ordinary-site.org", "google.com"]) {
        const report = analyzeText("https://" + name + "/?" + host);
        expect(report.signals.some(({ code }) => code === "shared-platform")).toBe(false);
      }
    },
  );

  it("keeps domain boundaries and more consequential reasons on shared platforms", () => {
    const link = reviewFor(analyzeText("http://sites.google.com/view/test"));
    expect(link.site).toMatchObject({ host: "sites.google.com", parent: "google.com" });
    expect(link.status.primary).toBe("http");
    expect(link.signals.some(({ code }) => code === "shared-platform")).toBe(true);
    const login = reviewFor(analyzeText("https://other.org@sites.google.com/view/test"));
    expect(login.status.primary).toBe("userinfo");
    expect(login.policy).toBe("inspect-only");
    for (const host of ["forms.gle", "s.forms.gle"]) {
      const form = reviewFor(analyzeText("https://" + host + "/example"));
      expect(form.status.primary).toBe("link-shortener");
      expect(form.signals.some(({ code }) => code === "shared-platform")).toBe(false);
    }
  });

  it.each(["www.example.org", "bit.ly/PRIVATE", "example.com:8080/PRIVATE"])(
    "presents %s as a possible address without a web action or copied site", (source) => {
      const report = analyzeText(source);
      expect(kindLabel(report)).toBe("Possible web address");
      const decision = reviewFor(report);
      expect(decision).toMatchObject({ policy: "inspect-only", site: null, parts: null, address: null });
      expect(decision.status).toMatchObject({ tone: "unavailable", primary: "possible-web-address" });
      expect(decision.status.body).toContain("HTTP or HTTPS");
      expect(decision.status.body.includes("short links")).toBe(source.startsWith("bit.ly"));
      expect(redactedSummary(report)).not.toMatch(/example|bit\.|8080|PRIVATE/u);
    },
  );

  it("only shows a shorter parent that matches whole labels in the first site", () => {
    const report = analyzeText("https://leaf.site-test.org/");
    const fields = report.displayFields.map((field) => field.id === "registrable-domain"
      ? { ...field, value: "test.org" } : field);
    expect(reviewFor({ ...report, displayFields: fields }).site?.parent).toBeNull();
    expect(reviewFor(analyzeText("https://books.example.org./")).site?.parent).toBe("example.org");
  });

  it("presents the correct tenant, retaining the whole name and the alternate spelling", () => {
    const decision = reviewFor(analyzeText("https://bücher.parking.pages.dev/"));
    expect(decision.site).toEqual({
      host: "xn--bcher-kva.parking.pages.dev",
      unicode: "bücher.parking.pages.dev",
      parent: "parking.pages.dev",
    });
  });

  it("never grants an action from a host, a URL summary or a policy in isolation", () => {
    const report = analyzeText("https://north-lot.pages.dev/a?b=c");
    expect(reviewFor(report).policy).toBe("confirm-web");
    const mismatch = report.displayFields.map((field) => field.id === "ascii-hostname"
      ? { ...field, value: "other-lot.pages.dev" } : field);
    const partial = report.displayFields.filter((field) => field.id !== "path");
    for (const changed of [
      { ...report, displayFields: mismatch },
      { ...report, displayFields: partial },
      { ...report, canonicalHref: "bad url" },
      { ...report, actionPolicy: "inspect-only" as const },
      { ...analyzeText("https://rider@north-lot.pages.dev"), actionPolicy: "confirm-web" as const },
    ]) {
      const result = reviewFor(changed);
      expect(result.policy).toBe("inspect-only");
      expect(result.status.tone).toBe("unavailable");
    }
  });

  it.each(["https://[wrong", "WIFI:T:WPA;S:Demo;P:CANARY;;", "text with @ here"])(
    "never infers a recipient from a malformed or non-web value", (input) => {
      const result = reviewFor(analyzeText(input));
      expect(result.site).toBeNull();
      expect(result.policy).toBe("inspect-only");
    },
  );
});
