import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";
import { prepareZXingModule as prepareReaderModule, readBarcodes } from "zxing-wasm/reader";
import { prepareZXingModule as prepareWriterModule, writeBarcode } from "zxing-wasm/writer";

import { decodeCapturedPayload } from "../../decoder-worker/eci";
import { makeReaderOptions } from "../../decoder-worker/readerOptions";
import { checkSupportedSymbol } from "../../decoder-worker/symbolProfiles";
import { analyzeDecodeResult } from "../../src/analyzer";
import { freezeBytes } from "../../src/decoder/frozenBytes";
import { capturePublicResult } from "../../src/decoder/publicResultAdapter";
import { redactedSummary } from "../../src/render/review";

const FIXTURE_TEXT = "héllo 世界";

function asciiPrefix(bytes: Uint8Array, length: number): string {
  return String.fromCharCode(...bytes.subarray(0, length));
}

beforeAll(async () => {
  const writerWasm = await readFile(
    resolve(process.cwd(), "node_modules/zxing-wasm/dist/writer/zxing_writer.wasm"),
  );
  prepareWriterModule({ overrides: { wasmBinary: new Uint8Array(writerWasm).buffer } });
  const readerWasm = await readFile(
    resolve(process.cwd(), "node_modules/zxing-wasm/dist/reader/zxing_reader.wasm"),
  );
  prepareReaderModule({ overrides: { wasmBinary: new Uint8Array(readerWasm).buffer } });
});

describe("real symbols across supported symbologies", () => {
  async function readFixture(name: string) {
    const image = await readFile(resolve(process.cwd(), "tests/corpus/" + name + ".png"));
    const results = await readBarcodes(new Blob([image], { type: "image/png" }), makeReaderOptions("file"));
    expect(results).toHaveLength(1);
    const captured = capturePublicResult(results[0]!);
    expect(captured.isValid).toBe(true);
    expect(checkSupportedSymbol(captured)).toMatchObject({ kind: "supported" });
    return captured;
  }

  it.each([
    ["segno-micro", "MicroQRCode", "]Q1", 4, "TRAIN 24"],
    ["bwip-datamatrix", "DataMatrix", "]d1", 7, "https://matrix.example.org/entry"],
    ["bwip-azteccode", "Aztec", "]z0", 2, "https://aztec.example.org/train"],
  ] as const)("reads the independently generated %s", async (name, format, identifier, version, text) => {
    const captured = await readFixture(name);
    expect(captured).toMatchObject({ format, symbologyIdentifier: identifier, hasECI: false });
    expect(checkSupportedSymbol(captured)).toEqual({ kind: "supported", version });
    expect(captured.bytes).toEqual(new TextEncoder().encode(text));
    expect(decodeCapturedPayload(captured)).toEqual({ kind: "text", encoding: "utf-8", text, eci: null });
  });

  it("reads the alphanumeric and Kanji segments as one byte-verified text", async () => {
    const captured = await readFixture("mixed-station");
    expect(captured.bytes).toEqual(Uint8Array.of(...new TextEncoder().encode("STATION "), 0x93, 0x8c, 0x8b, 0x9e));
    expect(captured).not.toHaveProperty("text");
    expect(decodeCapturedPayload(captured)).toEqual({
      kind: "text", text: "STATION 東京", encoding: "shift_jis", eci: null,
    });
  });

  it("keeps identical mixed-link and byte-only payloads distinct and inspect-only", async () => {
    const url = "https://train.pages.dev/";
    const mixed = await readFixture("mixed-link");
    const unmarked = await readFixture("byte-link");
    expect(mixed.hasECI || unmarked.hasECI).toBe(false);
    expect(mixed.bytes).toEqual(Uint8Array.of(...new TextEncoder().encode(url), 0x93, 0x8c, 0x8b, 0x9e));
    expect(mixed.bytes).toEqual(unmarked.bytes);
    expect(mixed.bytesECI).toEqual(unmarked.bytesECI);
    expect(decodeCapturedPayload(mixed)).toEqual({
      kind: "text", text: url + "東京", encoding: "shift_jis", eci: null,
    });
    expect(decodeCapturedPayload(unmarked)).toEqual({
      kind: "text", text: url + "\u0093\u008c\u008b\u009e", encoding: "iso-8859-1",
      possibleShiftJis: url + "東京", eci: null,
    });
    for (const sample of [mixed, unmarked]) {
      const report = analyzeDecodeResult({
        contentType: sample.contentType, rawBytes: freezeBytes(sample.bytes),
        decoding: decodeCapturedPayload(sample),
      });
      expect(report.kind).toBe("text");
      expect(report.actionPolicy).toBe("inspect-only");
      expect(report.canonicalHref).toBeUndefined();
      expect(redactedSummary(report)).not.toMatch(/train|東京/);
    }
  });

  it("preserves unmarked UTF-8 links and refuses to guess UTF-8 plus Kanji boundaries", async () => {
    const utf8 = await readFixture("utf8-link");
    const text = "https://train.pages.dev/東京";
    expect(decodeCapturedPayload(utf8)).toEqual({ kind: "text", encoding: "utf-8", text, eci: null });
    expect(analyzeDecodeResult({
      contentType: utf8.contentType, rawBytes: freezeBytes(utf8.bytes), decoding: decodeCapturedPayload(utf8),
    }).canonicalHref).toBe(new URL(text).href);

    const unresolved = await readFixture("mixed-unresolved");
    const decoding = decodeCapturedPayload(unresolved);
    expect(decoding).toEqual({ kind: "binary", reason: "ambiguous-qr-text", eci: null });
    const report = analyzeDecodeResult({
      contentType: unresolved.contentType, rawBytes: freezeBytes(unresolved.bytes), decoding,
    });
    expect(report.actionPolicy).toBe("inspect-only");
    expect(report.canonicalHref).toBeUndefined();
  });

  it("blocks disagreement over a single Kanji-mode wave dash", async () => {
    const captured = await readFixture("mixed-wave");
    expect(captured.hasECI).toBe(false);
    expect(captured.bytes.slice(-2)).toEqual(Uint8Array.of(0x81, 0x60));
    // Segno encoded U+301C. The browser maps the pair to U+FF5E.
    expect(new TextDecoder("shift_jis", { fatal: true }).decode(captured.bytes)).toMatch(/\uFF5E$/u);
    const decoding = decodeCapturedPayload(captured);
    expect(decoding).toEqual({ kind: "binary", reason: "ambiguous-qr-text", eci: null });
    const report = analyzeDecodeResult({
      contentType: captured.contentType, rawBytes: freezeBytes(captured.bytes), decoding,
    });
    expect(report.actionPolicy).toBe("inspect-only");
    expect(report.canonicalHref).toBeUndefined();
  });

  it("refuses disputed Shift JIS mappings even with a valid explicit ECI 20 marker", async () => {
    const wave = await readFixture("eci-wave");
    const station = await readFixture("eci-station");
    for (const value of [wave, station]) {
      expect(value.hasECI).toBe(true);
      expect(asciiPrefix(value.bytesECI, 10)).toBe("]Q2\\000020");
    }
    expect(wave.bytes.slice(-2)).toEqual(Uint8Array.of(0x81, 0x60));
    const decoding = decodeCapturedPayload(wave);
    expect(decoding).toMatchObject({ kind: "binary", reason: "ambiguous-eci-text" });
    const report = analyzeDecodeResult({
      contentType: wave.contentType, rawBytes: freezeBytes(wave.bytes), decoding,
    });
    expect(report.actionPolicy).toBe("inspect-only");
    expect(report.canonicalHref).toBeUndefined();
    const value = decodeCapturedPayload(station);
    expect(value).toMatchObject({ kind: "text", text: "https://train.pages.dev/東京", eci: { assignment: 20 } });
    expect(analyzeDecodeResult({
      contentType: station.contentType, rawBytes: freezeBytes(station.bytes), decoding: value,
    }).canonicalHref).toBe("https://train.pages.dev/%E6%9D%B1%E4%BA%AC");
  });

  it("does not turn a Latin-1 byte-mode address into a Japanese reading", async () => {
    const captured = await readFixture("latin1-link");
    expect(captured.hasECI).toBe(false);
    // The final two octets also happen to form an assigned Shift JIS pair.
    expect(captured.bytes.slice(-2)).toEqual(Uint8Array.of(0xe9, 0x41));
    const decoding = decodeCapturedPayload(captured);
    const text = "https://train.pages.dev/caféA";
    expect(decoding).toEqual({ kind: "text", text, encoding: "iso-8859-1", eci: null });
    const report = analyzeDecodeResult({
      contentType: captured.contentType, rawBytes: freezeBytes(captured.bytes), decoding,
    });
    expect(report.actionPolicy).toBe("confirm-web");
    expect(report.canonicalHref).toBe(new URL(text).href);
    expect(report.signals).toContainEqual(expect.objectContaining({ code: "assumed-iso-8859-1" }));
  });

  it("corroborates real rectangular Micro QR Kanji using the returned format name", async () => {
    const captured = await readFixture("rmqr-kanji");
    expect(captured.format).toBe("RMQRCode");
    expect(captured.hasECI).toBe(false);
    expect(captured.bytes).toEqual(Uint8Array.of(0x93, 0x8c, 0x8b, 0x9e));
    expect(decodeCapturedPayload(captured)).toMatchObject({
      kind: "text", encoding: "shift_jis", text: "東京", eci: null,
    });
  });

  it.each([
    ["only", ""], ["text", "hello"], ["wifi", "WIFI:T:WPA;S:Demo;P:secret;;"],
  ])("preserves UTF-8 BOM in %s with and without explicit ECI", async (suffix, payload) => {
    for (const explicit of [false, true]) {
      const source = "\uFEFF" + payload;
      const captured = await readFixture(`bom-${suffix}${explicit ? "-eci" : ""}`);
      expect(captured.hasECI).toBe(explicit);
      expect(captured.bytes).toEqual(new TextEncoder().encode(source));
      const decoding = decodeCapturedPayload(captured);
      expect(decoding).toMatchObject({
        kind: "text", encoding: "utf-8", text: source,
        eci: explicit ? { assignment: 26 } : null,
      });
      const report = analyzeDecodeResult({
        contentType: captured.contentType, decoding,
        rawBytes: { byteLength: captured.bytes.length, hex: Buffer.from(captured.bytes).toString("hex") },
      });
      expect(report.actionPolicy).toBe("inspect-only");
      expect(report.displayFields[0]?.value).toContain("[U+FEFF]");
      if (suffix === "wifi") {
        expect(report.displayFields[0]).toMatchObject({
          actionValue: source, masked: true, sensitive: true, reportPolicy: "hidden",
        });
        expect(redactedSummary(report)).not.toContain("secret");
      }
    }
  });

  // Segno 1.6.6 with micro=False, boost_error=False, error="M",
  // encoding="shift_jis", eci=False. Only the mode changes.
  it("distinguishes identical bytes in QR Kanji and unmarked byte modes", async () => {
    const inputs = await Promise.all(["kanji", "byte"].map(async (mode) => {
      const captured = await readFixture("tokyo-" + mode);
      expect(captured.hasECI).toBe(false);
      expect(captured.bytes).toEqual(Uint8Array.of(0x93, 0x8c, 0x8b, 0x9e));
      return decodeCapturedPayload(captured);
    }));
    expect(inputs[0]).toMatchObject({ encoding: "shift_jis", text: "東京", eci: null });
    expect(inputs[1]).toMatchObject({ encoding: "iso-8859-1", possibleShiftJis: "東京", eci: null });
  });

  it.each([
    ["DataMatrix", "]d1", "]d4"],
    ["Aztec", "]z0", "]z3"],
    ["QRCode", "]Q1", "]Q2"],
  ] as const)(
    "decodes a written %s symbol whose bytesECI shifts %s to %s",
    async (format, identifier, shifted) => {
      const written = await writeBarcode(FIXTURE_TEXT, { format, options: "eci=26" });
      expect(written.error).toBe("");
      expect(written.image).not.toBeNull();

      const results = await readBarcodes(written.image!, makeReaderOptions());
      expect(results).toHaveLength(1);
      const captured = capturePublicResult(results[0]!);

      expect(captured.isValid).toBe(true);
      expect(captured.hasECI).toBe(true);
      expect(captured.symbologyIdentifier).toBe(identifier);
      expect(asciiPrefix(captured.bytesECI, 3)).toBe(shifted);

      expect(checkSupportedSymbol(captured)).toMatchObject({ kind: "supported" });
      expect(decodeCapturedPayload(captured)).toMatchObject({
        kind: "text",
        text: FIXTURE_TEXT,
        encoding: "utf-8",
        eci: { assignment: 26, encoding: "utf-8", source: "bytesECI" },
      });
    },
  );

  it("fails closed on a written Shift JIS symbol carrying the ambiguous yen byte", async () => {
    // The bundled writer encodes the yen sign as 0x5C, which the WHATWG
    // shift_jis decoder renders as a backslash; a JIS X 0201-faithful scanner
    // renders yen, so the payload cannot be decoded faithfully.
    const written = await writeBarcode("https://example.com/¥100", {
      format: "QRCode",
      options: "eci=20",
    });
    expect(written.error).toBe("");
    expect(written.image).not.toBeNull();

    const results = await readBarcodes(written.image!, makeReaderOptions());
    expect(results).toHaveLength(1);
    const captured = capturePublicResult(results[0]!);
    expect(captured.hasECI).toBe(true);
    expect(captured.bytes.at(-4)).toBe(0x5c);

    expect(decodeCapturedPayload(captured)).toMatchObject({
      kind: "binary",
      reason: "ambiguous-eci-text",
    });
  });
});
