import { describe, expect, it } from "vitest";

import { prepareContrastRetry } from "../../decoder-worker/contrast";
import { buildWorkerOutcome } from "../../decoder-worker/decode";
import { decodeCapturedPayload } from "../../decoder-worker/eci";
import { combineImageReads } from "../../decoder-worker/imageReads";
import { createStrictLocateFile } from "../../decoder-worker/locateFile";
import {
  checkModel2,
  enforceResultCount,
} from "../../decoder-worker/model2";
import { makeReaderOptions, readerOptions } from "../../decoder-worker/readerOptions";
import { analyzeDecodeResult } from "../../src/analyzer";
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

describe("bounded image reads", () => {
  const square = (x: number, size = 40) => ({
    topLeft: { x, y: 0 }, topRight: { x: x + size, y: 0 },
    bottomLeft: { x, y: size }, bottomRight: { x: x + size, y: size },
  });
  const read = (results: ReturnType<typeof result>[], scale = 1) =>
    ({ width: 1024 * scale, height: 512 * scale, results });
  const left = result({ position: square(50) });
  const right = result({ position: square(800) });

  it("keeps independent positions even when the bytes match and one read changes scale", () => {
    const second = result({ position: square(101, 80), extra: '{"Version":"1","UEC":0.2}' });
    const combined = combineImageReads(read([right, left]), read([second], 2));
    expect(combined).toEqual([
      { ...second, originalIndex: 0 }, { ...right, originalIndex: 1, position: square(1600, 80) },
    ]);
  });

  it("keeps disjoint diagonal rMQR codes even when their enclosing rectangles overlap by 69%", () => {
    // Captured from the pinned reader at 45 degrees, 10 px per module,
    // with 14 modules between the center lines of two R7x139 symbols.
    const strip = (position: PublicReaderResult["position"]) => result({
      format: "RMQRCode", extra: '{"Version":"R7x139"}',
      bytes: encoder.encode("https://example.org"), position,
    });
    const a = strip({
      topLeft: { x: 125, y: 174 }, topRight: { x: 1107, y: 1156 },
      bottomRight: { x: 1058, y: 1207 }, bottomLeft: { x: 75, y: 224 },
    });
    const b = strip({
      topLeft: { x: 224, y: 75 }, topRight: { x: 1207, y: 1057 },
      bottomRight: { x: 1157, y: 1107 }, bottomLeft: { x: 174, y: 125 },
    });
    const raster = (...results: typeof a[]) => ({ width: 1280, height: 1280, results });
    // Opposite transparent polarities yield one per pass. An opaque pair
    // on a transparent canvas can appear together in both passes.
    for (const [first, second] of [[raster(a), raster(b)], [raster(a, b), raster(b, a)]] as const) {
      const combined = combineImageReads(first, second);
      expect(combined).toEqual([{ ...b, originalIndex: 0 }, { ...a, originalIndex: 1 }]);
      expect(buildWorkerOutcome(combined, second)).toMatchObject({
        kind: "selection", detections: [{ kind: "supported" }, { kind: "supported" }],
      });
    }
  });

  it("matches either winding and starting corner, and rejects contradictory readings", () => {
    const p = left.position;
    const mirrored = result({ position: {
      topLeft: p.bottomRight, topRight: p.topRight,
      bottomRight: p.topLeft, bottomLeft: p.bottomLeft,
    } });
    expect(combineImageReads(read([left]), read([mirrored]))).toEqual([mirrored]);
    expect(() => combineImageReads(read([mirrored]), read([{ ...left, hasECI: true }])))
      .toThrow("image-unreadable");
  });

  it("separates touching codes and rejects partial overlaps below 60% intersection over union", () => {
    // Two 40 px squares offset by 10 px have 30 / 50 overlap.
    const other = (offset: number) => read([result({ position: square(50 + offset) })]);
    expect(combineImageReads(read([left]), other(10))).toHaveLength(1);
    expect(() => combineImageReads(read([left]), other(11))).toThrow("image-unreadable");
    expect(combineImageReads(read([left]), other(40))).toHaveLength(2);

    // The diamond and square have identical bounding boxes but only half
    // their combined area in common. Clipping must agree in both directions.
    const diamond = result({ position: {
      topLeft: { x: 70, y: 0 }, topRight: { x: 90, y: 20 },
      bottomRight: { x: 70, y: 40 }, bottomLeft: { x: 50, y: 20 },
    } });
    expect(() => combineImageReads(read([left]), read([diamond]))).toThrow("image-unreadable");
    expect(() => combineImageReads(read([diamond]), read([left]))).toThrow("image-unreadable");
  });

  it("rejects crossed, collapsed or non-finite outlines before comparing locations", () => {
    for (const bottomLeft of [left.position.topLeft, { x: 100, y: 20 }, { x: NaN, y: 1 }]) {
      const invalid = result({ position: { ...left.position, bottomLeft } });
      expect(() => combineImageReads(read([invalid]), read([right]))).toThrow("image-unreadable");
      expect(() => combineImageReads(read([right]), read([invalid]))).toThrow("image-unreadable");
    }
  });

  it("preserves unsupported neighbors and overflow across passes", () => {
    const unknown = result({ format: "Unknown", position: square(20) });
    const ignored = result({ isValid: false });
    const pair = combineImageReads(read([unknown, ignored]), read([right]));
    expect(buildWorkerOutcome(pair, read([]))).toMatchObject({
      kind: "selection", detections: [{ kind: "supported" }, { kind: "unsupported" }],
    });
    const eight = Array.from({ length: 8 }, (_, n) => result({ position: square(100 + 60 * n) }));
    const nine = combineImageReads(read(eight), read([right]));
    expect(buildWorkerOutcome(nine, read([]))).toEqual({ kind: "overflow" });
    expect(combineImageReads(read(eight), read([...eight, right]))).toHaveLength(9);
    expect(combineImageReads(read([...eight, right]), read(eight))).toHaveLength(9);
  });

  it("never chooses a payload when readings of one location disagree", () => {
    for (const other of [
      { ...left, bytes: Uint8Array.of(1, 2, 3) },
      { ...left, matchesQrKanji: true },
      { ...left, conflictingQrText: true as const },
      { ...left, contentType: "Binary" },
      { ...left, extra: '{"Version":"2"}' },
      { ...left, hasECI: true },
      { ...left, sequenceSize: 2 },
    ]) {
      expect(() => combineImageReads(read([left]), read([other]))).toThrow("image-unreadable");
    }
    expect(() => combineImageReads(read([left]), read([left, left]))).toThrow("image-unreadable");
    expect(() => combineImageReads(read([left, left]), read([left]))).toThrow("image-unreadable");
  });
});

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
  it.each(["QRCode", "MicroQRCode", "RMQRCode"])("retains only agreement with a strict Kanji reading for %s", (format) => {
    const bytes = Uint8Array.of(0x93, 0x8c, 0x8b, 0x9e);
    const matching = result({ format, bytes, text: "東京" });
    const different = result({ format, bytes, text: "\uFFFD" });
    const forged = result({ format, bytes, text: "https://example.com/" });
    expect(matching).not.toHaveProperty("text");
    expect(different).not.toHaveProperty("text");
    expect(forged).not.toHaveProperty("text");
    expect(decodeCapturedPayload(forged)).toMatchObject({ kind: "binary", reason: "ambiguous-qr-text" });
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
  });

  it("limits Kanji interpretation to supported, complete QR candidates without ECI", () => {
    const bytes = Uint8Array.of(0x93, 0x8c, 0x8b, 0x9e);
    for (const overrides of [
      { hasECI: true }, { format: "Aztec" }, { contentType: "GS1" }, { isValid: false },
      { format: "rMQRCode" },
      { bytes: bytes.slice(0, 3) }, { bytes: Uint8Array.of(0x81, 0x7f) },
    ]) {
      expect(result({ bytes, text: "東京", ...overrides })).not.toHaveProperty("matchesQrKanji");
    }
  });

  it("verifies every byte across odd-length prefixes, suffixes and multiple Kanji runs", () => {
    const bytes = Uint8Array.of(0x41, 0x93, 0x8c, 0x31, 0x8b, 0x9e, 0x21);
    const captured = result({ bytes, text: "A東1京!" });
    expect(decodeCapturedPayload(captured)).toEqual({
      kind: "text", encoding: "shift_jis", text: "A東1京!", eci: null,
    });
    expect(decodeCapturedPayload({ ...captured, bytesECI: captured.bytesECI.slice(0, -1) }))
      .toMatchObject({ kind: "binary", reason: "eci-payload-mismatch" });
    const conflicting = result({ bytes, text: "https://untrusted.example.org/東京" });
    expect(conflicting).not.toHaveProperty("text");
    expect(decodeCapturedPayload(conflicting)).toMatchObject({ kind: "binary", reason: "ambiguous-qr-text" });
  });

  it("does not collapse literal replacements in otherwise valid UTF-8", () => {
    const text = "https://train.pages.dev/東京\uFFFD\uFFFD";
    const bytes = encoder.encode(text);
    expect(decodeCapturedPayload(result({ bytes, text }))).toEqual({
      kind: "text", encoding: "utf-8", text, eci: null,
    });
    expect(decodeCapturedPayload(result({ bytes, text: text.slice(0, -1) })))
      .toMatchObject({ kind: "binary", reason: "ambiguous-qr-text" });
  });

  it("distinguishes single-byte yen and overline ambiguity from valid pair trails", () => {
    for (const byte of [0x5c, 0x7e]) {
      const bytes = Uint8Array.of(byte, 0x93, 0x8c);
      expect(decodeCapturedPayload(result({ bytes, text: String.fromCharCode(byte) + "東" })))
        .toMatchObject({ kind: "binary", reason: "ambiguous-qr-text" });
    }
    expect(decodeCapturedPayload(result({ bytes: Uint8Array.of(0x41, 0x8a, 0x5c), text: "A浬" })))
      .toMatchObject({ kind: "text", text: "A浬", encoding: "shift_jis" });
  });

  it("keeps a single coincidental pair in byte mode and honors explicit encodings", () => {
    const bytes = Uint8Array.of(...encoder.encode("STATION "), 0x93, 0x8c);
    expect(decodeCapturedPayload(result({ bytes, text: "STATION \uFFFD" }))).toEqual({
      kind: "text", text: "STATION \u0093\u008c", encoding: "iso-8859-1", eci: null,
    });
    expect(decodeCapturedPayload(withEci(3, bytes))).toMatchObject({
      kind: "text", text: "STATION \u0093\u008c", encoding: "iso-8859-1", eci: { assignment: 3 },
    });
    expect(decodeCapturedPayload(withEci(20, bytes))).toMatchObject({
      kind: "text", text: "STATION 東", encoding: "shift_jis", eci: { assignment: 20 },
    });
    expect(decodeCapturedPayload(withEci(26, bytes))).toMatchObject({
      kind: "binary", reason: "invalid-eci-text",
    });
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
  it.each(["", "https://example.com/", "otpauth://totp/Demo?secret=AAAAAAAAAAAAAAAA"])(
    "preserves an initial UTF-8 BOM before %s with and without ECI",
    (suffix) => {
      const text = "\uFEFF" + suffix;
      const bytes = encoder.encode(text);
      for (const captured of [result({ bytes }), withEci(26, bytes)]) {
        const decoding = decodeCapturedPayload(captured);
        expect(decoding).toMatchObject({ kind: "text", encoding: "utf-8", text });
        const report = analyzeDecodeResult({
          decoding, contentType: captured.contentType, rawBytes: freezeBytes(bytes),
        });
        expect(report.kind).toBe("text");
        expect(report.actionPolicy).toBe("inspect-only");
        expect(report.displayFields[0]).toMatchObject({
          value: "[U+FEFF]" + suffix, actionValue: text, escapedForDisplay: true,
          masked: suffix !== "",
        });
      }
    },
  );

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

  it("limits ECI 20 to unambiguous Shift JIS code units", () => {
    const prefix = encoder.encode("https://train.pages.dev/");
    for (const pair of [
      [0x81, 0x60], [0x81, 0x61], [0x81, 0x7c], [0x81, 0x91], [0x81, 0x92], [0x81, 0xca],
      [0x1a], [0x1c], [0x7f], [0x80], [0x87, 0x40], [0xed, 0x40], [0xf0, 0x40], [0xfa, 0x40],
    ]) {
      const bytes = Uint8Array.of(...prefix, ...pair);
      expect(decodeCapturedPayload(withEci(20, bytes))).toMatchObject({ kind: "binary" });
    }
    // 81 is the trail of 82 81. Do not read an overlapping 81 60 pair.
    const aligned = Uint8Array.of(0x82, 0x81, 0x60);
    expect(decodeCapturedPayload(withEci(20, aligned))).toMatchObject({
      kind: "text", text: "ａ\u0060", eci: { assignment: 20 },
    });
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
