import { describe, expect, it } from "vitest";
import { analyzeText, loginSeparator } from "../../src/analyzer";
import { COPY } from "../../src/copy";
import { reviewFor } from "../../src/render/review";

describe("the decision shown before acting", () => {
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
