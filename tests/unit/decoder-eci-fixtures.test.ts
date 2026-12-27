import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";
import { prepareZXingModule as prepareReaderModule, readBarcodes } from "zxing-wasm/reader";
import { prepareZXingModule as prepareWriterModule, writeBarcode } from "zxing-wasm/writer";

import { decodeCapturedPayload } from "../../decoder-worker/eci";
import { makeReaderOptions } from "../../decoder-worker/readerOptions";
import { checkSupportedSymbol } from "../../decoder-worker/symbolProfiles";
import { analyzeDecodeResult } from "../../src/analyzer";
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

describe("real ECI symbols across supported symbologies", () => {
  async function readFixture(name: string) {
    const image = await readFile(resolve(process.cwd(), "tests/corpus/" + name + ".png"));
    const results = await readBarcodes(new Blob([image], { type: "image/png" }), makeReaderOptions("file"));
    expect(results).toHaveLength(1);
    const captured = capturePublicResult(results[0]!);
    expect(captured.isValid).toBe(true);
    expect(checkSupportedSymbol(captured)).toMatchObject({ kind: "supported" });
    return captured;
  }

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
