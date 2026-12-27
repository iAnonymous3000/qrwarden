import { describe, expect, it } from "vitest";
import { analyzeText, loginSeparator } from "../../src/analyzer";
import { selectedReport } from "../../src/app/reportState";
import { COPY } from "../../src/copy";
import { redactedSummary, reviewFor } from "../../src/render/review";

describe("the decision shown before acting", () => {
  it("retains just the selected number and report and narrows only direct actions", () => {
    const direct = analyzeText("https://north-lot.pages.dev/pay?ticket=one");
    const other = analyzeText("https://other.example.com@books.example.org/");
    const flagged = analyzeText("http://127.0.0.1:8080/review");
    const entries = [null, direct, other, flagged].map((report) => ({ report }));
    expect(selectedReport(entries, -1)).toBeNull();
    expect(selectedReport(entries, 0)).toBeNull();
    expect(selectedReport(entries, 4)).toBeNull();
    const choice = selectedReport(entries, 1)!;
    expect(Object.isFrozen(choice)).toBe(true);
    expect(Object.isFrozen(choice.choice)).toBe(true);
    expect(choice).toEqual({
      ...direct, choice: { number: 2, total: 4 }, actionPolicy: "confirm-web",
    });
    expect(direct.actionPolicy).toBe("open-web");
    expect(reviewFor(choice).policy).toBe("confirm-web");
    expect(reviewFor(choice).status).toEqual(reviewFor(direct).status);
    expect(redactedSummary(choice)).toEqual(redactedSummary(direct));
    expect(reviewFor(choice).address?.href).toBe("https://north-lot.pages.dev/pay?ticket=one");
    expect(selectedReport(entries, 2)?.actionPolicy).toBe("inspect-only");
    expect(reviewFor(selectedReport(entries, 3)!).status).toEqual(reviewFor(flagged).status);
  });

  it("only marks the authority separator before the displayed site", () => {
    const prefix = "https://demo@example.org";
    const host = "books.example.org";
    expect(loginSeparator(prefix + "@BOOKS.example.org:8080/hi@other", host)).toBe(prefix.length);
    expect(loginSeparator("https://" + host + "/?email=demo@" + host, host)).toBeNull();
    expect(loginSeparator(prefix + "@different.example.org", host)).toBeNull();
    expect(loginSeparator("https:demo@" + host, host)).toBeNull();
    expect(loginSeparator("https://demo@%62ooks.example.org", host)).toBeNull();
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
    expect(tenant.policy).toBe("open-web");
    const example = reviewFor(analyzeText("https://book.example.org"));
    expect(example.status.body).toBe(COPY.exampleNote);
    expect(example.policy).toBe("confirm-web");
    expect(reviewFor(analyzeText("https://book.example.org.test")).status.body).not.toBe(COPY.exampleNote);
    expect(tenant.site?.parent).toBeNull();
    const other = reviewFor(analyzeText("https://parking.pages.dev.other-site.org"));
    expect(other.status.body).not.toContain("pages.dev");
    expect(other.site?.parent).toBe("other-site.org");
    expect(other.status.body).toContain("main domain");
    const bare = reviewFor(analyzeText("https://other-site.org"));
    expect(bare.status.body).toContain("address you already trust");
    expect(bare.status.body).not.toContain("main domain");
  });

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
    expect(reviewFor(report).policy).toBe("open-web");
    const mismatch = report.displayFields.map((field) => field.id === "ascii-hostname"
      ? { ...field, value: "other-lot.pages.dev" } : field);
    const partial = report.displayFields.filter((field) => field.id !== "path");
    for (const changed of [
      { ...report, displayFields: mismatch },
      { ...report, displayFields: partial },
      { ...report, canonicalHref: "bad url" },
      { ...report, actionPolicy: "inspect-only" as const },
      { ...analyzeText("https://rider@north-lot.pages.dev"), actionPolicy: "open-web" as const },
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
