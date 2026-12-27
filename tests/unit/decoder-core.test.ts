import { describe, expect, it } from "vitest";

import { prepareContrastRetry } from "../../decoder-worker/contrast";
import { buildWorkerOutcome } from "../../decoder-worker/decode";
import { decodeCapturedPayload } from "../../decoder-worker/eci";
import { createStrictLocateFile } from "../../decoder-worker/locateFile";
import {
  checkModel2,
  enforceResultCount,
} from "../../decoder-worker/model2";
import { makeReaderOptions, readerOptions } from "../../decoder-worker/readerOptions";
import {
  freezeBytes,
  freezeDecodeResult,
  thawBytes,
  validateFrozenBytes,
} from "../../src/decoder/frozenBytes";
import {
  capturePublicResult,
  type PublicReaderResult,
} from "../../src/decoder/publicResultAdapter";
import { contentTypePolicy } from "../../src/decoder/types";

const encoder = new TextEncoder();
const position = {
  topLeft: { x: 0, y: 0 },
  topRight: { x: 1, y: 0 },
  bottomRight: { x: 1, y: 1 },
  bottomLeft: { x: 0, y: 1 },
};

function result(overrides: Partial<PublicReaderResult> = {}) {
  const raw = overrides.bytes ?? encoder.encode("hello");
  return capturePublicResult({
    isValid: true,
    error: "",
    format: "QRCode",
    symbology: "QRCode",
    bytes: raw,
    bytesECI: Uint8Array.from([...encoder.encode("]Q1"), ...raw]),
    contentType: "Text",
    hasECI: false,
    position,
    symbologyIdentifier: "]Q1",
    sequenceSize: -1,
    sequenceIndex: -1,
    sequenceId: "",
    extra: '{"Version":"1"}',
    ...overrides,
  });
}

function withEci(assignment: number, raw: Uint8Array) {
  const escaped = Array.from(raw).flatMap((byte) =>
    byte === 0x5c ? [0x5c, 0x5c] : [byte],
  );
  return result({
    bytes: raw,
    bytesECI: Uint8Array.from([
      ...encoder.encode("]Q2\\" + String(assignment).padStart(6, "0")),
      ...escaped,
    ]),
    hasECI: true,
  });
}

describe("locked reader contract", () => {
  it("returns only detections and unscaled geometry for multiple codes", () => {
    const far = {
      topLeft: { x: 3800, y: 60 }, topRight: { x: 4088, y: 60 },
      bottomLeft: { x: 3800, y: 348 }, bottomRight: { x: 4088, y: 348 },
    };
    const raster = { width: 4096, height: 1500, data: new Uint8ClampedArray([255]) };
    const response = buildWorkerOutcome([result(), result({ position: far })], raster);
    expect(response).toStrictEqual({
      kind: "selection", width: 4096, height: 1500,
      detections: [
        expect.objectContaining({ position, kind: "supported" }),
        expect.objectContaining({ position: far, kind: "supported" }),
      ],
    });
  });

  it.each([[64, 76], [220, 228], [0, 255]])(
    "keeps lighter and darker samples distinct on the retry (%i, %i)",
    (a, b) => {
      const pixels = new Uint8ClampedArray([b, b, b, 255, a, a, a, 255]);
      expect(prepareContrastRetry(pixels)).toBe(true);
      expect(pixels[0]).toBeGreaterThanOrEqual(128);
      expect(pixels[4]).toBeLessThan(128);
      expect(pixels[0]! - pixels[4]!).toBe(b - a);
      expect([pixels[3], pixels[7]]).toEqual([255, 255]);
    },
  );

  it("retains contrast between colors with the same green component", () => {
    const pixels = new Uint8ClampedArray([0, 100, 0, 255, 240, 100, 240, 255]);
    expect(prepareContrastRetry(pixels)).toBe(true);
    expect(pixels[1]).toBeLessThan(128);
    expect(pixels[5]).toBeGreaterThanOrEqual(128);
  });

  it("skips nearly uniform pixels even when their original values cross the threshold", () => {
    expect(prepareContrastRetry(new Uint8ClampedArray([124, 124, 124, 255, 131, 131, 131, 255]))).toBe(false);
  });

  it("searches additional scales only for files", () => {
    expect(makeReaderOptions("file")).toEqual({ ...readerOptions, tryDownscale: true });
    expect(makeReaderOptions("file-contrast")).toEqual({
      ...readerOptions, tryDownscale: true, binarizer: "FixedThreshold",
    });
    expect(makeReaderOptions("camera")).toEqual(readerOptions);
    expect(makeReaderOptions("smoke")).toEqual(readerOptions);
  });

  it("snapshots every exact reader option", () => {
    expect(readerOptions).toMatchInlineSnapshot(`
      {
        "binarizer": "LocalAverage",
        "characterSet": "UTF8",
        "downscaleFactor": 3,
        "downscaleThreshold": 500,
        "eanAddOnSymbol": "Ignore",
        "formats": [
          "QRCode",
          "MicroQRCode",
          "rMQRCode",
          "DataMatrix",
          "Aztec",
        ],
        "isPure": false,
        "maxNumberOfSymbols": 9,
        "minLineCount": 2,
        "returnErrors": false,
        "textMode": "Plain",
        "tryCode39ExtendedMode": true,
        "tryDenoise": false,
        "tryDownscale": false,
        "tryHarder": true,
        "tryInvert": true,
        "tryRotate": true,
        "validateOptionalChecksum": false,
      }
    `);
  });

  it("allows only the exact same-origin reader WASM request", () => {
    const locate = createStrictLocateFile(
      "/assets/reader-Ab12_cd3.wasm",
      "https://qr.example",
    );
    expect(locate("zxing_reader.wasm", "https://cdn.invalid/")).toBe(
      "https://qr.example/assets/reader-Ab12_cd3.wasm",
    );
    expect(() => locate("zxing_full.wasm", "/assets/")).toThrow();
    expect(() =>
      createStrictLocateFile("https://cdn.example/reader.wasm", "https://qr.example"),
    ).toThrow();
  });
});

describe("public adapter and Model 2 filter", () => {
  it("retains only agreement with a strict Kanji reading, never reader-supplied text", () => {
    const bytes = Uint8Array.of(0x93, 0x8c, 0x8b, 0x9e);
    const matching = result({ bytes, text: "東京" });
    const different = result({ bytes, text: "https://example.com/" });
    expect(matching).not.toHaveProperty("text");
    expect(different).not.toHaveProperty("text");
    expect(matching.matchesQrKanji).toBe(true);
    expect(different.matchesQrKanji).toBe(false);
    expect(decodeCapturedPayload(matching)).toEqual({
      kind: "text", text: "東京", encoding: "shift_jis", eci: null,
    });
    expect(decodeCapturedPayload(different)).toEqual({
      kind: "text", text: String.fromCharCode(...bytes),
      encoding: "iso-8859-1", eci: null, possibleShiftJis: "東京",
    });
    expect(decodeCapturedPayload({ ...matching, bytesECI: Uint8Array.of(0) })).toMatchObject({
      kind: "binary", reason: "malformed-eci",
    });
    for (const overrides of [
      { hasECI: true }, { format: "Aztec" }, { contentType: "GS1" }, { isValid: false },
      { bytes: bytes.slice(0, 3) }, { bytes: Uint8Array.of(0x81, 0x7f) },
    ]) {
      expect(result({ bytes, text: "東京", ...overrides })).not.toHaveProperty("matchesQrKanji");
    }
  });

  it("never reads the reader's text for ordinary ASCII", () => {
    const upstream = result() as unknown as PublicReaderResult & { text: string };
    Object.defineProperty(upstream, "text", {
      get: () => {
        throw new Error("reader text was consumed");
      },
    });
    expect(() => capturePublicResult(upstream)).not.toThrow();
  });

  it("accepts only canonical quoted Model 2 versions 1 through 40", () => {
    for (let version = 1; version <= 40; version += 1) {
      expect(checkModel2(result({ extra: JSON.stringify({ Version: String(version) }) }))).toEqual({
        kind: "supported",
        version,
      });
    }
    for (const Version of [1, "01", " 1", "41", "0", null]) {
      expect(checkModel2(result({ extra: JSON.stringify({ Version }) })).kind).toBe(
        "unsupported",
      );
    }
    expect(checkModel2(result({ symbologyIdentifier: "]Q0" })).kind).toBe("unsupported");
    expect(checkModel2(result({ format: "MicroQRCode" })).kind).toBe("unsupported");
    expect(checkModel2(result({ sequenceSize: 2, sequenceIndex: 0, sequenceId: "7" })).kind).toBe(
      "unsupported",
    );
    expect(checkModel2(result({ bytes: new Uint8Array(8_193) })).kind).toBe("unsupported");
  });

  it("counts nine valid symbols as overflow before support filtering", () => {
    const unsupported = result({ symbologyIdentifier: "]Q0" });
    expect(enforceResultCount(Array.from({ length: 9 }, () => unsupported))).toEqual({
      kind: "overflow",
    });
  });
});

describe("bytesECI-owned decoding", () => {
  it("decodes allowlisted ECI assignments exactly", () => {
    expect(decodeCapturedPayload(withEci(26, encoder.encode("hé")))).toMatchObject({
      kind: "text",
      text: "hé",
      encoding: "utf-8",
      eci: { assignment: 26, source: "bytesECI" },
    });
    expect(decodeCapturedPayload(withEci(20, Uint8Array.from([0x82, 0xa0])))).toMatchObject({
      kind: "text",
      text: "あ",
      encoding: "shift_jis",
    });
    expect(decodeCapturedPayload(withEci(20, Uint8Array.from([0x8a, 0x5c])))).toMatchObject({
      kind: "text",
      text: "浬",
      encoding: "shift_jis",
    });
    expect(decodeCapturedPayload(withEci(3, Uint8Array.from([0x80, 0x9f])))).toMatchObject({
      kind: "text",
      text: "\u0080\u009f",
      encoding: "iso-8859-1",
    });
  });

  it("fails closed for unknown, mixed, malformed, mismatched, and invalid text", () => {
    expect(decodeCapturedPayload(withEci(27, encoder.encode("x")))).toMatchObject({
      kind: "binary",
      reason: "unsupported-eci",
    });
    const mixedBase = withEci(26, encoder.encode("x"));
    const mixed = {
      ...mixedBase,
      bytesECI: Uint8Array.from([
        ...mixedBase.bytesECI,
        ...encoder.encode("\\000003y"),
      ]),
    };
    expect(decodeCapturedPayload(mixed)).toMatchObject({ kind: "binary", reason: "mixed-eci" });
    expect(
      decodeCapturedPayload(result({ bytesECI: encoder.encode("]Q2\\000026x"), hasECI: true })),
    ).toMatchObject({ kind: "binary", reason: "eci-payload-mismatch" });
  });

  it("fails closed on Shift JIS bytes that other scanners render differently", () => {
    // JIS X 0201 renders 0x5C as yen and 0x7E as overline; the WHATWG
    // shift_jis decoder renders backslash and tilde, so single-byte
    // occurrences cannot be decoded faithfully.
    expect(decodeCapturedPayload(withEci(20, Uint8Array.of(0x5c)))).toMatchObject({
      kind: "binary",
      reason: "ambiguous-eci-text",
    });
    expect(decodeCapturedPayload(withEci(20, Uint8Array.of(0x7e)))).toMatchObject({
      kind: "binary",
      reason: "ambiguous-eci-text",
    });
    const url = encoder.encode("https://example.com/");
    expect(
      decodeCapturedPayload(withEci(20, Uint8Array.from([...url, 0x5c, 0x31, 0x30, 0x30]))),
    ).toMatchObject({ kind: "binary", reason: "ambiguous-eci-text" });
  });

  it("falls back to the spec-default ISO-8859-1 when no-ECI bytes are not UTF-8", () => {
    // ISO/IEC 18004:2015 section 7.4.5: byte mode without an ECI defaults to
    // ECI 000003 (ISO/IEC 8859-1).
    expect(decodeCapturedPayload(result({ bytes: Uint8Array.of(0xff), bytesECI: Uint8Array.of(0x5d, 0x51, 0x31, 0xff) }))).toMatchObject({
      kind: "text",
      text: "ÿ",
      encoding: "iso-8859-1",
      eci: null,
    });
    const latin1 = Uint8Array.of(0x63, 0x61, 0x66, 0xe9);
    expect(decodeCapturedPayload(result({ bytes: latin1, bytesECI: Uint8Array.from([...encoder.encode("]Q1"), ...latin1]) }))).toMatchObject({
      kind: "text",
      text: "café",
      encoding: "iso-8859-1",
      eci: null,
    });
    // Bytes that are valid UTF-8 keep the primary UTF-8 reading.
    const utf8 = encoder.encode("é");
    expect(decodeCapturedPayload(result({ bytes: utf8, bytesECI: Uint8Array.from([...encoder.encode("]Q1"), ...utf8]) }))).toMatchObject({
      kind: "text",
      text: "é",
      encoding: "utf-8",
      eci: null,
    });
  });

  it("treats marker-shaped bytes as data without ECI and enforces content policy", () => {
    const literal = encoder.encode("\\123456");
    expect(decodeCapturedPayload(result({ bytes: literal, bytesECI: Uint8Array.from([...encoder.encode("]Q1"), ...literal]) }))).toMatchObject({
      kind: "text",
      text: "\\123456",
    });
    expect(decodeCapturedPayload(result({ contentType: "Binary" }))).toMatchObject({
      kind: "binary",
      reason: "reader-content-type",
    });
    expect(contentTypePolicy("GS1")).toEqual({ renderText: true, urlEligible: false });
    expect(contentTypePolicy("Text")).toEqual({ renderText: true, urlEligible: true });
  });
});

describe("FrozenBytes", () => {
  it("is canonical and independent from the mutable source message", () => {
    const source = Uint8Array.of(0, 15, 255);
    const frozen = freezeBytes(source);
    source.fill(7);
    expect(frozen).toEqual({ byteLength: 3, hex: "000fff" });
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(thawBytes(frozen)).toEqual(Uint8Array.of(0, 15, 255));
    expect(() => validateFrozenBytes({ byteLength: 1, hex: "FF" })).toThrow();
  });

  it("deep-freezes the document result", () => {
    const captured = result();
    const decoded = freezeDecodeResult({
      rawBytes: captured.bytes,
      bytesECI: captured.bytesECI,
      hasECI: false,
      contentType: "Text",
      format: "QRCode",
      symbologyIdentifier: "]Q1",
      symbolVersion: 1,
      structuredAppend: null,
      decoding: decodeCapturedPayload(captured),
      source: "image",
      position,
    });
    expect(Object.isFrozen(decoded)).toBe(true);
    expect(Object.isFrozen(decoded.position.topLeft)).toBe(true);
    expect(Object.isFrozen(decoded.decoding)).toBe(true);
  });
});
