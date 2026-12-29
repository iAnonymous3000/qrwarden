import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

import {
  ImageHeaderError,
  inspectImageHeader,
  orientationCorrectedDimensions,
  parseImageHeaderBytes,
  validateStaticImageStructure,
} from "../../decoder-worker/imageHeaders";
import {
  boundedRasterSize,
  PASS_1_MAX_EDGE,
  PASS_2_MAX_EDGE,
  PASS_2_MAX_PIXELS,
} from "../../decoder-worker/raster";

const be32 = (value: number) => [
  (value >>> 24) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 8) & 0xff,
  value & 0xff,
];
const le32 = (value: number) => [
  value & 0xff,
  (value >>> 8) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 24) & 0xff,
];
const chars = (value: string) => Array.from(value, (character) => character.charCodeAt(0));

function crc32(bytes: number[]) {
  let crc = 0xff_ff_ff_ff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xed_b8_83_20 & -(crc & 1));
    }
  }
  return be32((crc ^ 0xff_ff_ff_ff) >>> 0);
}

function pngChunk(type: string, data: number[]) {
  const body = [...chars(type), ...data];
  return [...be32(data.length), ...body, ...crc32(body)];
}

function png(width = 1, height = 1, extra: number[] = []) {
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...pngChunk("IHDR", [...be32(width), ...be32(height), 8, 6, 0, 0, 0]),
    ...pngChunk("IDAT", [0]),
    ...extra,
    ...pngChunk("IEND", []),
  ]);
}

function webp(width = 1, height = 1) {
  const w = width - 1;
  const h = height - 1;
  const data = [0x2f, w & 0xff, ((w >>> 8) & 0x3f) | ((h & 3) << 6), (h >>> 2) & 0xff, (h >>> 10) & 0x0f];
  const chunk = [...chars("VP8L"), ...le32(data.length), ...data, 0];
  return Uint8Array.from([...chars("RIFF"), ...le32(4 + chunk.length), ...chars("WEBP"), ...chunk]);
}

function jpeg(orientation = 6) {
  const exif = [
    ...chars("Exif"), 0, 0, ...chars("II"), 42, 0, 8, 0, 0, 0,
    1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, orientation, 0, 0, 0, 0, 0, 0, 0,
  ];
  const segment = (marker: number, data: number[]) => [0xff, marker, (data.length + 2) >>> 8, (data.length + 2) & 0xff, ...data];
  const sof = [8, 0, 2, 0, 3, 1, 1, 0x11, 0];
  return Uint8Array.from([0xff, 0xd8, ...segment(0xe1, exif), ...segment(0xc0, sof), 0xff, 0xda]);
}

describe("bounded image headers", () => {
  it("accepts static PNG, WebP, and oriented JPEG signatures", () => {
    expect(parseImageHeaderBytes(png(), png().length, "image/png")).toMatchObject({ format: "png", width: 1, height: 1 });
    expect(parseImageHeaderBytes(webp(), webp().length, "")).toMatchObject({ format: "webp", width: 1, height: 1 });
    expect(parseImageHeaderBytes(jpeg(), jpeg().length, "image/jpeg")).toMatchObject({ format: "jpeg", width: 3, height: 2, orientation: 6 });
  });

  it("rejects unsupported labels, unknown input, bombs, and animation", async () => {
    expect(() => parseImageHeaderBytes(png(), png().length, "image/svg+xml")).toThrow(ImageHeaderError);
    expect(() => parseImageHeaderBytes(new TextEncoder().encode("<svg/>"), 6, "image/svg+xml")).toThrow(ImageHeaderError);
    const bomb = png(4_096, 4_097);
    expect(() => parseImageHeaderBytes(bomb, bomb.length)).toThrowError("invalid-dimensions");
    const animated = png(1, 1, pngChunk("acTL", [0, 0, 0, 1, 0, 0, 0, 0]));
    await expect(
      validateStaticImageStructure(
        new Blob([animated]),
        parseImageHeaderBytes(animated, animated.length),
      ),
    ).rejects.toThrowError("animated-image");
  });

  it("keeps the original JPEG orientation when establishing opacity", async () => {
    const file = new Blob([jpeg(6)], { type: "image/jpeg" });
    const header = await inspectImageHeader(file);
    await expect(validateStaticImageStructure(file, header)).resolves.toEqual({
      ...header, orientation: 6, opaque: true,
    });
  });

  it.each([
    ["phone-12mp-rotated", 4032, 3024, 6, [1536, 2048], [3024, 4032]],
    ["phone-16mp-upright", 4608, 3456, 0, [2048, 1536], [4096, 3072]],
  ] as const)("bounds both JPEG passes for %s", async (name, width, height, tag, first, second) => {
    const bytes = await readFile(new URL("../corpus/" + name + ".jpg", import.meta.url));
    // Check the fixture actually exercises the intended Orientation SHORT.
    expect(bytes.readUInt16LE(30)).toBe(tag);
    const file = new Blob([bytes], { type: "image/jpeg" });
    const header = await validateStaticImageStructure(file, await inspectImageHeader(file));
    expect(header).toMatchObject({ format: "jpeg", width, height, orientation: tag || 1, opaque: true });
    const size = orientationCorrectedDimensions(header);
    expect(boundedRasterSize(size.width, size.height, PASS_1_MAX_EDGE, PASS_1_MAX_EDGE ** 2))
      .toEqual({ width: first[0], height: first[1] });
    expect(boundedRasterSize(size.width, size.height, PASS_2_MAX_EDGE, PASS_2_MAX_PIXELS))
      .toEqual({ width: second[0], height: second[1] });
  });

  it("rejects the 24 MP JPEG at header inspection despite its small compressed size", async () => {
    const bytes = await readFile(new URL("../corpus/phone-24mp-over.jpg", import.meta.url));
    const file = new Blob([bytes], { type: "image/jpeg" });
    expect(file.size).toBeLessThan(1_000_000);
    await expect(inspectImageHeader(file)).rejects.toMatchObject({ code: "invalid-dimensions" });
  });

  it("walks complete PNG/WebP structures and enforces the file cap", async () => {
    const pngBytes = png();
    const pngBlob = new Blob([pngBytes], { type: "image/png" });
    const pngHeader = await inspectImageHeader(pngBlob);
    await expect(validateStaticImageStructure(pngBlob, pngHeader)).resolves.toBe(pngHeader);
    const webpBytes = webp();
    const webpBlob = new Blob([webpBytes], { type: "image/webp" });
    const webpHeader = await inspectImageHeader(webpBlob);
    await expect(validateStaticImageStructure(webpBlob, webpHeader)).resolves.toBe(webpHeader);
    await expect(inspectImageHeader(new Blob([new Uint8Array(25_000_001)]))).rejects.toThrowError("file-too-large");
  });
});
