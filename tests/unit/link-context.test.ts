import { describe, expect, it } from "vitest";
import { analyzeText, type AnalysisReport } from "../../src/analyzer";
import { reportAsText } from "../../src/render/reportText";

function summary(report: AnalysisReport): string {
  return reportAsText({ report, statusHeading: "Review", kindLabel: report.kind });
}

const address = "https://books.example.org/reading?title=PRIVATE#chapter";
describe("a possible address without a scheme", () => {
  it.each([
    ["www.example.com", "www.example.com"],
    ["WWW.EXAMPLE.ORG", "www.example.org"],
    ["bit.ly/x", "bit.ly"],
    ["forms.gle", "forms.gle"],
    ["tenant.sharepoint.com/sites/PRIVATE", "tenant.sharepoint.com"],
    ["example.com:8080/x", "example.com"],
    ["EXAMPLE.co.uk:65535", "example.co.uk"],
    ["3.example.org:1/a?ticket=PRIVATE#part", "3.example.org"],
    ["example.org?q=PRIVATE", "example.org"],
  ])("keeps the exact original and only offers a private, inert host for %s", (source, host) => {
    const report = analyzeText(source);
    expect(report.kind).toBe("text");
    expect(report.actionPolicy).toBe("inspect-only");
    expect(report.canonicalHref).toBeUndefined();
    expect(report.hostContext).toBeUndefined();
    expect(report.signals).toMatchObject([{ code: "possible-web-address", privateHosts: [host] }]);
    expect(Object.isFrozen(report.signals[0]?.privateHosts)).toBe(true);
    expect(report.displayFields).toMatchObject([{
      actionValue: source, masked: true, sensitive: true, collapsed: true, reportPolicy: "hidden",
    }]);
    expect(summary(report)).not.toContain(host);
    expect(summary(report)).not.toMatch(/PRIVATE|8080|65535|ticket|https?:\/\//iu);
  });

  it.each([
    "report.pdf", "notes.md", "photos.zip", "film.mov", "version-2.4.1", "1.2.3", "192.0.2.1:80",
    "alice@example.com", "alice@bit.ly/x", "www.example.org@other.org", "www.example.org:80@other.org",
    "See www.example.org", "example.org/with space", "bit.ly/x\n", " bit.ly/x", "bit.ly/x\u200b",
    "//bit.ly/x", "www.example.org\\other", "www.example.org../x", "www..org/x", "-bad.org/x",
    "www.example.invalid/x", "www.co.uk", "www._name.org/x", "xn--bcher-kva.org/x", "bücher.org/x",
    "example.org:0", "example.org:123456", "example.org:65536", "example.org:abc", "example.org:/x",
    "my.app:open", "app://bit.ly/x", "URL:bit.ly/x", "WIFI:S:books;T:WPA;P:bit.ly/x;;",
    "sms:+15551234?body=bit.ly/x", "DPP:K:bit.ly/x;;", "mailto:private@bit.ly",
    "a".repeat(64) + ".org/x", "bit.ly/" + "x".repeat(8192),
  ])("avoids guessing inside files, prose, private fields and ambiguous text (%#)", (text) => {
    expect(analyzeText(text).signals.some((item) => item.code === "possible-web-address")).toBe(false);
  });

  it("keeps an explicit embedded link when the surrounding text fails the whole-address check", () => {
    const report = analyzeText("example.org/?next=https://books.example.org/PRIVATE");
    expect(report.signals[0]).toMatchObject({ code: "embedded-address", privateHosts: ["books.example.org"] });
    expect(report.actionPolicy).toBe("inspect-only");
    expect(summary(report)).not.toMatch(/books|PRIVATE/u);
  });
});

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
    expect(summary(report)).not.toMatch(/books|PRIVATE|chapter/);
  });

  it("only permits a confirmation for the outer link and decodes a parameter once", () => {
    const outer = "https://outer.net/page?next=" + encodeURIComponent(address);
    const report = analyzeText(outer);
    expect(report.actionPolicy).toBe("confirm-web");
    expect(report.canonicalHref).toBe(outer);
    expect(report.signals[0]?.privateHosts).toEqual(["books.example.org"]);
    expect(summary(report)).not.toMatch(/books|PRIVATE|chapter/);
    const twice = analyzeText("https://outer.net/?x=" + encodeURIComponent(encodeURIComponent(address)));
    expect(twice.signals.some((s) => s.code === "embedded-address")).toBe(false);
  });

  it.each([
    "https://href.li/?https://books.example.org",
    "https://outer.net/?" + encodeURIComponent(address) + "=label",
    "https://outer.net/?name=value&https://books.example.org/path?title=PRIVATE",
  ])("requires confirmation for a possible address in a parameter name in %s", (outer) => {
    const report = analyzeText(outer);
    expect(report.actionPolicy).toBe("confirm-web");
    expect(report.canonicalHref).toBe(outer);
    expect(report.signals[0]?.privateHosts).toEqual(["books.example.org"]);
    expect(summary(report)).not.toMatch(/books|PRIVATE|chapter/);
  });

  it("checks names and values in order without recursively decoding or lifting a refusal", () => {
    const outer = "https://me@outer.net/?" + encodeURIComponent(address) +
      "=https://second.example.org/&" + encodeURIComponent(encodeURIComponent(address));
    const report = analyzeText(outer);
    expect(report.actionPolicy).toBe("inspect-only");
    expect(report.signals[0]?.privateHosts).toEqual(["books.example.org", "second.example.org"]);
    expect(summary(report)).not.toMatch(/books|second|PRIVATE|chapter/);
  });

  it.each([
    "a=https://books.example.org/path&b=https%3A%2F%2Fsecond.example.org%2F",
    "a=https%3A%2F%2Fbooks.example.org%2F&b=https://second.example.org/path",
    "a=https://books.example.org&b=https://second.example.org",
    "a=https://books.example.org&lang=en&b=https%3A%2F%2Fsecond.example.org",
    "a=https://books.example.org&lang=en&b=https://second.example.org",
    "a=https://provider.test%2Fcode@books.example.org&b=https%3A%2F%2Fsecond.example.org%2F",
  ])("finds explicit addresses across separate fragment fields in %s", (fragment) => {
    const outer = "https://outer.net/#" + fragment;
    const report = analyzeText(outer);
    expect(report.actionPolicy).toBe("confirm-web");
    expect(report.canonicalHref).toBe(outer);
    expect(report.signals[0]?.privateHosts).toEqual(["books.example.org", "second.example.org"]);
    expect(summary(report)).not.toMatch(/books|second|provider/);
  });

  it.each([
    "a=https://books.example.org&lang=en",
    "a=https://books.example.org:8443&lang=en&theme=dark",
    "a=https://provider.test%26id@books.example.org&lang=en",
    "a=https://user@books.example.org/start&email=name@private.example.org",
  ])("keeps the complete recipient before fragment wrapper fields in %s", (fragment) => {
    const outer = "https://outer.net/#" + fragment;
    const report = analyzeText(outer);
    expect(report.actionPolicy).toBe("confirm-web");
    expect(report.canonicalHref).toBe(outer);
    expect(report.signals[0]?.privateHosts).toEqual(["books.example.org"]);
    expect(summary(report)).not.toMatch(/books|provider|lang|private|theme/);
  });

  it.each([
    "a=https://provider.test&extra",
    "a=https://provider.test&extra=user@",
    "a=https://provider.test%26lang=en",
    "a=https://provider.test&id@books.example.org&lang=en",
    "a=https:///provider.test&email=user@private.example.org",
    "a=https://provider.test&id=user@books.example.org&lang=en",
    "a=https://provider.test&id=user@books.example.org/start&lang=en",
    "a=https://provider.test%2Fname&id=user@books.example.org?tag=private&lang=en",
    "a=https://provider.test&lang=en&email=user@private.example.org",
  ])("warns without guessing a host from an ambiguous or incomplete authority in %s", (fragment) => {
    const outer = "https://outer.net/#" + fragment;
    const report = analyzeText(outer);
    const hint = report.signals.find((signal) => signal.code === "embedded-address");
    expect(hint?.level).toBe("review");
    expect(hint?.privateHosts).toBeUndefined();
    expect(hint?.detail).toContain("no reliable site preview");
    expect(report).toMatchObject({ canonicalHref: outer, actionPolicy: "confirm-web" });
    expect(summary(report)).not.toMatch(/provider|books|private|user@/iu);
  });

  it.each(["#説明：", "#url=%20", "説明：", "%20"])(
    "keeps escaped login separators intact after the serialized prefix %s", (prefix) => {
      const outer = "https://outer.net/" + prefix + "https://one.test%2Fname@books.example.org/path";
      const report = analyzeText(outer);
      const signal = report.signals.find((item) => item.code === "embedded-address");
      expect(signal?.privateHosts).toEqual(["books.example.org"]);
      expect(report.canonicalHref).toBe(new URL(outer).href);
      expect(summary(report)).not.toMatch(/books|one\.test/iu);
    },
  );

  it.each(["#説明：", "#url=%20"])("keeps ambiguous fragment hosts unnamed after %s", (prefix) => {
    const report = analyzeText("https://outer.net/" + prefix + "https://one.test&email=a@books.example.org");
    const hint = report.signals.find((item) => item.code === "embedded-address");
    expect(hint?.detail).toContain("no reliable site preview");
    expect(hint?.privateHosts).toBeUndefined();
  });

  it.each(["", "&extra", "&x=@", "&x=a"])("ignores an empty wrapped authority before %s", (suffix) => {
    const report = analyzeText("https://outer.net/#url=https://" + suffix);
    expect(report.signals.some((item) => item.code === "embedded-address")).toBe(false);
  });

  it("keeps unrelated addresses in order and mentions the ambiguous one separately", () => {
    const report = analyzeText("https://outer.net/#a=https://one.example.org&b=https://books.example.org" +
      "&email=user@private.example.org&c=https%3A%2F%2Ftwo.example.org");
    expect(report.signals[0]?.privateHosts).toEqual(["one.example.org", "two.example.org"]);
    expect(report.signals[0]?.detail).toContain("no reliable site preview");
    expect(summary(report)).not.toMatch(/one\.|two\.|books|private|user@/iu);
  });

  it.each([
    "https://outer.net/?next=https://private_site.org/",
    "https://outer.net/#next=https%3A%2F%2Fprivate_site.org%2F",
    "Read https://private_site.org/path",
    "mailto:example@example.org?body=https://private_site.org/path",
  ])("gives an unnamed notice for an embedded site outside the preview alphabet in %s", (source) => {
    const report = analyzeText(source);
    expect(report.signals[0]?.code).toBe("embedded-address");
    expect(report.signals[0]?.privateHosts).toBeUndefined();
    expect(summary(report)).not.toContain("private_site");
    if (!source.startsWith("https:")) {
      expect(report.actionPolicy).toBe("inspect-only");
      expect(report.canonicalHref).toBeUndefined();
    }
  });

  it.each([
    "SMSTO:+15551234:See " + address,
    "MMSTO:+15551234:See " + encodeURIComponent(address),
    "sms:+15551234?body=See%20" + encodeURIComponent(address),
    "mms:+15551234?body=See%20" + encodeURIComponent(address),
    "mailto:alice@example.org?body=See%20" + encodeURIComponent(address),
  ])("only offers an inert host from the decoded message body in %s", (source) => {
    const report = analyzeText(source);
    expect(report.actionPolicy).toBe("inspect-only");
    expect(report.canonicalHref).toBeUndefined();
    expect(report.signals[0]?.privateHosts).toEqual(["books.example.org"]);
    expect(summary(report)).not.toMatch(/books|PRIVATE|chapter|alice|15551234/);
  });

  it.each([
    "sms:+15551234?body=" + encodeURIComponent(encodeURIComponent(address)),
    "sms:+15551234?body=one&body=" + encodeURIComponent(address),
    "sms:+15551234?extra=1#part&body=" + encodeURIComponent(address),
    "mms:+15551234?body=No#body=" + encodeURIComponent(address),
    "SMSTO:+15551234:" + encodeURIComponent(encodeURIComponent(address)),
    "mailto:alice@example.org?x-private=" + encodeURIComponent(address),
    "mailto:alice@example.org?body=No#body=" + encodeURIComponent(address),
    "tg://login?token=" + address,
  ])("does not inspect protected or unparsed fields, or expand a second layer in %s", (source) => {
    const report = analyzeText(source);
    expect(report.signals.some((s) => s.code === "embedded-address")).toBe(false);
    expect(summary(report)).not.toMatch(/books|PRIVATE|chapter/);
  });

  it.each([
    "/visit/" + address,
    "/visit/" + encodeURIComponent(address),
    "/#next=" + encodeURIComponent(address),
    "/#" + address,
    "/?to=" + encodeURIComponent("https://provider.test;label@books.example.org/pass"),
    "/?to=" + encodeURIComponent("https://provider.test'ok@books.example.org/pass").replaceAll("'", "%27"),
    "/?to=" + encodeURIComponent("https://provider.test'a'b@books.example.org/pass").replaceAll("'", "%27"),
  ])("keeps the outer address and the complete secondary authority separate in %s", (suffix) => {
    const outer = "https://outer.net" + suffix;
    const report = analyzeText(outer);
    expect(report.canonicalHref).toBe(outer);
    expect(report.actionPolicy).toBe("confirm-web");
    expect(report.signals[0]?.privateHosts).toEqual(["books.example.org"]);
    expect(summary(report)).not.toMatch(/provider|books|PRIVATE|chapter/);
  });

  it("considers the path, query and fragment in order, without recursively decoding", () => {
    const site = (id: string) => encodeURIComponent("https://" + id + ".example.org/pass");
    const outer = "https://outer.net/" + site("one") + "?to=" + site("two") +
      "#to=" + site("three") + "&more=" + site("four");
    const report = analyzeText(outer);
    expect(report.signals[0]?.privateHosts).toEqual(["one.example.org", "two.example.org", "three.example.org"]);
    expect(report.signals[0]?.detail).toContain("1 more address");
    expect(summary(report)).not.toContain("example");
    for (const container of ["/", "/#", "/?url="]) {
      const twice = "https://outer.net" + container + encodeURIComponent(site("private"));
      expect(analyzeText(twice).signals.some((s) => s.code === "embedded-address")).toBe(false);
    }
  });

  it("keeps card field boundaries distinct from punctuation inside URLs", () => {
    const contact = "MECARD:N:Sam;URL:https://books.example.org;EMAIL:user@next.example.org;;";
    const escaped = "MECARD:N:Sam;URL:https://provider.test\\;id@books.example.org;;";
    for (const value of [contact, escaped, "MEBKM:TITLE:Sale;URL:https://books.example.org;;"]) {
      const report = analyzeText(value);
      expect(report.signals[0]?.privateHosts).toEqual(["books.example.org"]);
      expect(report.actionPolicy).toBe("inspect-only");
      expect(summary(report)).not.toMatch(/provider|books|next/);
    }
  });

  it.each(["Note: read ", "Alice.Smith: "])("checks spaced prose in %s without revealing the prefix", (prefix) => {
    const report = analyzeText(prefix + address);
    expect(report.kind).toBe("text");
    expect(report.actionPolicy).toBe("inspect-only");
    expect(report.displayFields[0]).toMatchObject({ masked: true, sensitive: true });
    expect(report.signals[0]?.privateHosts).toEqual(["books.example.org"]);
    expect(summary(report)).not.toMatch(/Note:|Alice|Smith|books|PRIVATE|chapter/iu);
  });

  it.each([
    "WIFI:S:Personal;P: " + address,
    "DPP: " + address,
    "otpauth: " + address,
    "mailto: " + address + "?body=x&body=y",
    "sms: " + address,
    "myapp:token " + address,
    "  Note: " + address,
    "MECARD:N:Sam;X-TOKEN:" + address + ";;",
    "BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Sam\r\nX-TOKEN:" + address + "\r\nEND:VCARD",
    "BEGIN:VEVENT\r\nSUMMARY:Sam\r\nBEGIN:VALARM\r\nDESCRIPTION:" + address + "\r\nEND:VALARM\r\nEND:VEVENT",
  ])("keeps unparsed private fields outside the host preview in %s", (text) => {
    const report = analyzeText(text);
    expect(report.actionPolicy).toBe("inspect-only");
    expect(report.signals.some((s) => s.code === "embedded-address")).toBe(false);
    expect(summary(report)).not.toMatch(/books|PRIVATE|chapter/);
  });

  it.each(["NOTE", "URL"])("uses the same decoded vCard %s value for host context", (key) => {
    const source = [
      "BEGIN:VCARD", "VERSION:2.1", "N:Smith", "FN:Sample",
      key + ';ENCODING="QUOTED-PRINTABLE":https://books.example.org=2Fuser@outer.example',
      "END:VCARD",
    ].join("\r\n");
    const report = analyzeText(source);
    expect(report.kind).toBe("contact");
    expect(report.actionPolicy).toBe("inspect-only");
    if (key === "NOTE") {
      expect(report.displayFields.some((field) => field.actionValue === "https://books.example.org/user@outer.example"))
        .toBe(true);
    }
    expect(report.signals[0]?.privateHosts).toEqual(["books.example.org"]);
    expect(summary(report)).not.toMatch(/books|outer|user@|Smith/iu);
  });

  it.each([
    "See <https://books.example.org>",
    'Read "https://books.example.org"',
    "https://outer.net/#https://provider.test%26id@books.example.org/start",
    "https://outer.net/?next=" + encodeURIComponent("https://provider.test id@books.example.org/start"),
  ])("uses the full possible authority in %s", (value) => {
    expect(analyzeText(value).signals[0]?.privateHosts).toEqual(["books.example.org"]);
  });

  it("does not turn an encoded slash in a literal authority into the start of its path", () => {
    const report = analyzeText("https://outer.net/#https://provider.test%2Fcode@books.example.org/start");
    expect(report.signals[0]?.privateHosts).toEqual(["books.example.org"]);
  });

  it.each([
    "See (https://one.example.org), then https://two.example.org!",
    "See ‘https://one.example.org’ or “https://two.example.org”.",
    "Read https://one.example.org,https://two.example.org",
    "Read https://id,friend@one.example.org and <https://two.example.org>.",
  ])("recognizes explicit addresses in prose without disclosing hosts in %s", (source) => {
    const report = analyzeText(source);
    expect(report.actionPolicy).toBe("inspect-only");
    expect(report.signals[0]?.privateHosts).toEqual(["one.example.org", "two.example.org"]);
    expect(summary(report)).not.toMatch(/example|friend/iu);
  });

  it.each([
    "https://outer.net/path?next=https%3A%2F%2Fone.example.org https://two.example.org",
    "https://outer.net/path?next=https://one.example.org\nhttps://two.example.org",
    "https://outer.net/#next=https://one.example.org https://two.example.org",
    "https://outer.net/https%3A%2F%2Fone.example.org https://two.example.org",
  ])("keeps an earlier hint when another link follows in %s", (source) => {
    const report = analyzeText(source);
    expect(report.canonicalHref).toBe(new URL(source).href);
    expect(report.signals[0]?.privateHosts).toEqual(["one.example.org", "two.example.org"]);
    expect(summary(report)).not.toMatch(/example|one\[|two\[/iu);
  });

  it("caps the preview at three hosts and explains omissions", () => {
    const report = analyzeText([1, 2, 3, 4, 5].map((n) => "https://item" + n + ".example.org").join(" "));
    const signal = report.signals[0];
    expect(signal?.privateHosts).toEqual(["item1.example.org", "item2.example.org", "item3.example.org"]);
    expect(signal?.detail).toContain("2 more addresses");
    expect(summary(report)).not.toContain("item1");
  });

  it.each([
    "WIFI:S:Books;T:WPA;P:" + address + ";;",
    "Only https://",
    "www.example.org",
    "https://outer.net/?q=https://",
    "https://outer.net/#next=https%3A%2F%2F",
  ])(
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
