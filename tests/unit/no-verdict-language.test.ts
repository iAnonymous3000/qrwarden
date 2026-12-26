import { describe, expect, it } from "vitest";

import { analyzeDecodeResult, analyzeText } from "../../src/analyzer";
import { EN_COPY } from "../../src/copy/locales/en";
import { ES_COPY } from "../../src/copy/locales/es";

const EN_VERDICT_LABEL = /\b(?:safe|malicious|trusted)\b/iu;
const ES_VERDICT_LABEL = /\b(?:segur[oa]s?|malicios[oa]s?|confiables?)\b/iu;

/**
 * aboutLead promises four words, but "verified" cannot go in the denylists
 * above: it is used legitimately about the app's own artifacts ("a verified
 * update activates"), and negated about the parse. What the promise forbids is
 * applying it to the destination, so match that pairing in either order.
 */
const EN_VERIFIED_DESTINATION =
  /\b(?:destination|site|address|link|host)\b[^.]{0,40}\bverified\b|\bverified\b[^.]{0,20}\b(?:destination|site|address|link|host)\b/iu;
const ES_VERIFIED_DESTINATION =
  /\b(?:destino|sitio|dirección|enlace|host)\b[^.]{0,40}\bverificad[oa]s?\b|\bverificad[oa]s?\b[^.]{0,20}\b(?:destino|sitio|dirección|enlace|host)\b/iu;

function authoredStrings(
  value: unknown,
  path = "",
): readonly (readonly [path: string, value: string])[] {
  if (typeof value === "string") return [[path, value]];
  if (typeof value === "function") return [[path, String(value)]];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) =>
    authoredStrings(child, path === "" ? key : `${path}.${key}`),
  );
}

function emittedSignals() {
  const reports = [
    analyzeText("https://b\u00fccher.example/"),
    analyzeText("https://example.com./"),
    analyzeText("http://127.0.0.1:8080/"),
    analyzeText("https://bit.ly/example"),
    analyzeText("Book club https://example.org"),
    analyzeText("tg://login"),
    analyzeText("sgnl://linkdevice"),
    analyzeText("https://a\u0431.example/"),
    analyzeText("https://\u0440\u0430\u0443\u0440.com/"),
    analyzeText("https://example.com/tail\u200b"),
    analyzeText("https://brand.example@example.com/"),
    analyzeText("http://exa\u0001mple.com/a"),
    analyzeText("https://example.com/a\\b"),
    // The browser parses this host but the pinned IDNA rules reject the
    // underscore label, so the unverifiable-host-form signal is exercised.
    analyzeText("https://accounts.google.test._.evil.example/login"),
    // Exhausts the shared report budget so the incomplete-report signal is
    // exercised alongside the rest of the glossary.
    analyzeText(
      `http://a.com:${"0".repeat(2035)}80/${"1".repeat(2047)}?${"%01".repeat(256)}=X#${"%01".repeat(255)}=X`,
    ),
    analyzeDecodeResult({
      rawBytes: { byteLength: 4, hex: "636166e9" },
      contentType: "Text",
      decoding: {
        kind: "text",
        text: "caf\u00e9",
        encoding: "iso-8859-1",
        eci: null,
      },
    }),
  ];
  return reports.flatMap((report) => report.signals);
}

describe("signals-only product language", () => {
  it("keeps authored copy free of destination verdict labels", () => {
    expect(EN_COPY.aboutLead).toBe(
      "QRWarden explains observable properties of a QR code. It never calls a destination safe, trusted, malicious, or verified.",
    );
    expect(ES_COPY.aboutLead).toBe(
      "QRWarden explica propiedades observables de un c\u00f3digo QR. Nunca califica un destino como seguro, confiable, malicioso o verificado.",
    );

    for (const [path, value] of authoredStrings(EN_COPY)) {
      if (path === "aboutLead") continue;
      expect(value, `English copy at ${path}`).not.toMatch(EN_VERDICT_LABEL);
      expect(value, `English copy at ${path}`).not.toMatch(EN_VERIFIED_DESTINATION);
    }
    for (const [path, value] of authoredStrings(ES_COPY)) {
      if (path === "aboutLead") continue;
      expect(value, `Spanish copy at ${path}`).not.toMatch(ES_VERDICT_LABEL);
      expect(value, `Spanish copy at ${path}`).not.toMatch(ES_VERIFIED_DESTINATION);
    }
  });

  it("keeps every emitted analyzer signal observational rather than verdicting", () => {
    const signals = emittedSignals();
    expect(new Set(signals.map((signal) => signal.code))).toEqual(
      new Set(Object.keys(EN_COPY.signalGlossary)),
    );
    for (const signal of signals) {
      expect(signal.title, `${signal.code} title`).not.toMatch(EN_VERDICT_LABEL);
      expect(signal.detail, `${signal.code} detail`).not.toMatch(EN_VERDICT_LABEL);
      expect(signal.title, `${signal.code} title`).not.toMatch(
        EN_VERIFIED_DESTINATION,
      );
      expect(signal.detail, `${signal.code} detail`).not.toMatch(
        EN_VERIFIED_DESTINATION,
      );
    }
  });
});
