import { acceptsImageLabel, MAX_FILE_BYTES } from "../src/image/policy";

export const MAX_ENCODED_PIXELS = 16_777_216;
export const MAX_ENCODED_AXIS = 8_192;
export const MAX_HEADER_BYTES = 1_048_576;

export type EncodedImageFormat = "jpeg" | "png" | "webp";

export type ImageHeaderErrorCode =
  | "file-too-large"
  | "unsupported-format"
  | "malformed-header"
  | "metadata-too-large"
  | "animated-image"
  | "invalid-dimensions"
  | "malformed-structure";

export class ImageHeaderError extends Error {
  readonly code: ImageHeaderErrorCode;

  constructor(code: ImageHeaderErrorCode) {
    super(code);
    this.name = "ImageHeaderError";
    this.code = code;
  }
}

export interface ImageHeader {
  readonly format: EncodedImageFormat;
  readonly mime: "image/jpeg" | "image/png" | "image/webp";
  readonly width: number;
  readonly height: number;
  readonly orientation: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  /** WebP only: an EXIF chunk is declared but sits past the bounded header read. */
  readonly orientationUnresolved?: true;
  /** Set after full validation only when the native decoder needs a clean VP8X word. */
  readonly normalizedVp8xFlags?: number;
  /** Set only when the validated format cannot vary with the background. */
  readonly opaque?: true;
}

function fail(code: ImageHeaderErrorCode): never {
  throw new ImageHeaderError(code);
}

function equalPrefix(bytes: Uint8Array, expected: readonly number[]): boolean {
  return expected.every((byte, index) => bytes[index] === byte);
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let value = "";
  for (let index = 0; index < length; index += 1) {
    value += String.fromCharCode(bytes[offset + index]!);
  }
  return value;
}

function u16be(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! * 0x100 + bytes[offset + 1]!;
}

function u32be(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset]! * 0x1_00_00_00 +
    bytes[offset + 1]! * 0x1_00_00 +
    bytes[offset + 2]! * 0x100 +
    bytes[offset + 3]!
  );
}

function u32le(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset]! +
    bytes[offset + 1]! * 0x100 +
    bytes[offset + 2]! * 0x1_00_00 +
    bytes[offset + 3]! * 0x1_00_00_00
  );
}

function assertDimensions(width: number, height: number): void {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    fail("malformed-header");
  }
  if (
    width > MAX_ENCODED_AXIS ||
    height > MAX_ENCODED_AXIS ||
    width * height > MAX_ENCODED_PIXELS
  ) {
    fail("invalid-dimensions");
  }
}

function incomplete(completeFileInBuffer: boolean): never {
  fail(completeFileInBuffer ? "malformed-header" : "metadata-too-large");
}

const EXIF_TIFF_PREFIX = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00] as const;

function parseTiffOrientation(
  segment: Uint8Array,
  tiff: number,
  format: EncodedImageFormat,
): number | null {
  if (tiff + 8 > segment.byteLength) fail("malformed-header");
  const byteOrder = ascii(segment, tiff, 2);
  if (byteOrder !== "II" && byteOrder !== "MM") fail("malformed-header");
  const little = byteOrder === "II";

  const read16 = (offset: number): number => {
    if (offset < tiff || offset + 2 > segment.byteLength) fail("malformed-header");
    return little
      ? segment[offset]! + segment[offset + 1]! * 0x100
      : u16be(segment, offset);
  };
  const read32 = (offset: number): number => {
    if (offset < tiff || offset + 4 > segment.byteLength) fail("malformed-header");
    return little ? u32le(segment, offset) : u32be(segment, offset);
  };

  if (read16(tiff + 2) !== 42) fail("malformed-header");
  const ifdOffset = read32(tiff + 4);
  if (ifdOffset < 8) fail("malformed-header");
  const ifd = tiff + ifdOffset;
  const count = read16(ifd);
  if (count > 4_096 || ifd + 2 + count * 12 + 4 > segment.byteLength) {
    fail("malformed-header");
  }

  let orientation: number | null = null;
  for (let index = 0; index < count; index += 1) {
    const entry = ifd + 2 + index * 12;
    if (read16(entry) !== 0x0112) continue;
    if (orientation !== null || read16(entry + 2) !== 3 || read32(entry + 4) !== 1) {
      fail("malformed-header");
    }
    orientation = read16(entry + 8);
    // For JPEG, all tested engines render an unspecified (zero) SHORT
    // exactly like upright. Keep counting it as a declaration so a second
    // tag or APP1 segment cannot silently override it.
    if (format === "jpeg" && orientation === 0) orientation = 1;
    if (orientation < 1 || orientation > 8) fail("malformed-header");
  }
  return orientation;
}

/** APP1 payloads that are not EXIF (for example XMP) parse as null. */
function parseExifSegmentOrientation(segment: Uint8Array): number | null {
  if (!equalPrefix(segment, EXIF_TIFF_PREFIX)) return null;
  return parseTiffOrientation(segment, 6, "jpeg");
}

/** WebP EXIF payloads occur both raw and "Exif\0\0"-prefixed in the wild. */
function parseWebpExifOrientation(payload: Uint8Array): number | null {
  return parseTiffOrientation(payload, equalPrefix(payload, EXIF_TIFF_PREFIX) ? 6 : 0, "webp");
}

const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7,
  0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function parseJpegHeader(bytes: Uint8Array, complete: boolean): ImageHeader {
  if (bytes.byteLength < 4) incomplete(complete);
  let offset = 2;
  let width: number | null = null;
  let height: number | null = null;
  let orientation: number | null = null;

  while (offset < bytes.byteLength) {
    if (bytes[offset] !== 0xff) fail("malformed-header");
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.byteLength) incomplete(complete);
    const marker = bytes[offset]!;
    offset += 1;

    if (marker === 0x00 || marker === 0xd8) fail("malformed-header");
    if (marker === 0xd9 || marker === 0xda) {
      if (width === null || height === null) fail("malformed-header");
      return {
        format: "jpeg",
        mime: "image/jpeg",
        width,
        height,
        orientation: (orientation ?? 1) as ImageHeader["orientation"],
      };
    }

    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.byteLength) incomplete(complete);
    const length = u16be(bytes, offset);
    if (length < 2) fail("malformed-header");
    const dataStart = offset + 2;
    const segmentEnd = offset + length;
    if (segmentEnd > bytes.byteLength) incomplete(complete);

    if (marker === 0xe1) {
      const parsed = parseExifSegmentOrientation(bytes.subarray(dataStart, segmentEnd));
      if (parsed !== null) {
        if (orientation !== null) fail("malformed-header");
        orientation = parsed;
      }
    }

    if (JPEG_SOF_MARKERS.has(marker)) {
      if (length < 8 || bytes[dataStart] === 0) fail("malformed-header");
      const nextHeight = u16be(bytes, dataStart + 1);
      const nextWidth = u16be(bytes, dataStart + 3);
      const components = bytes[dataStart + 5]!;
      if (components === 0 || length < 8 + components * 3) fail("malformed-header");
      assertDimensions(nextWidth, nextHeight);
      if (width !== null || height !== null) fail("malformed-header");
      width = nextWidth;
      height = nextHeight;
    }

    offset = segmentEnd;
  }

  incomplete(complete);
}

function validatePngIhdr(data: Uint8Array): { width: number; height: number } {
  if (data.byteLength < 13) fail("malformed-header");
  const width = u32be(data, 0);
  const height = u32be(data, 4);
  const bitDepth = data[8]!;
  const colorType = data[9]!;
  const validBitDepth =
    (colorType === 0 && [1, 2, 4, 8, 16].includes(bitDepth)) ||
    (colorType === 2 && [8, 16].includes(bitDepth)) ||
    (colorType === 3 && [1, 2, 4, 8].includes(bitDepth)) ||
    ((colorType === 4 || colorType === 6) && [8, 16].includes(bitDepth));
  if (
    !validBitDepth ||
    data[10] !== 0 ||
    data[11] !== 0 ||
    (data[12] !== 0 && data[12] !== 1)
  ) {
    fail("malformed-header");
  }
  assertDimensions(width, height);
  return { width, height };
}

function validChunkType(type: string): boolean {
  return /^[A-Za-z]{4}$/.test(type) && type[2] === type[2]!.toUpperCase();
}

function parsePngHeader(
  bytes: Uint8Array,
  complete: boolean,
  totalSize: number,
): ImageHeader {
  if (bytes.byteLength < 33) incomplete(complete);
  if (u32be(bytes, 8) !== 13 || ascii(bytes, 12, 4) !== "IHDR") {
    fail("malformed-header");
  }
  const { width, height } = validatePngIhdr(bytes.subarray(16, 29));

  let offset = 8;
  let orientation: number | null = null;
  while (offset < bytes.byteLength) {
    if (offset + 8 > bytes.byteLength) incomplete(complete);
    const length = u32be(bytes, offset);
    const type = ascii(bytes, offset + 4, 4);
    if (!validChunkType(type) || length > totalSize - offset - 12) {
      fail("malformed-header");
    }
    if (type === "acTL") fail("animated-image");
    if (type === "eXIf") {
      const dataStart = offset + 8;
      if (dataStart + length > bytes.byteLength) incomplete(complete);
      if (orientation !== null) fail("malformed-header");
      orientation = parseTiffOrientation(bytes.subarray(dataStart, dataStart + length), 0, "png") ?? 1;
    }
    if (type === "IDAT") {
      return {
        format: "png",
        mime: "image/png",
        width,
        height,
        orientation: (orientation ?? 1) as ImageHeader["orientation"],
      };
    }
    const next = offset + 12 + length;
    if (next > bytes.byteLength) incomplete(complete);
    offset = next;
  }

  incomplete(complete);
}

function parseVp8Dimensions(data: Uint8Array): { width: number; height: number } {
  if (
    data.byteLength < 10 ||
    data[3] !== 0x9d ||
    data[4] !== 0x01 ||
    data[5] !== 0x2a
  ) {
    fail("malformed-header");
  }
  const width = (data[6]! + data[7]! * 0x100) & 0x3fff;
  const height = (data[8]! + data[9]! * 0x100) & 0x3fff;
  assertDimensions(width, height);
  return { width, height };
}

function parseVp8lDimensions(data: Uint8Array): { width: number; height: number } {
  if (data.byteLength < 5 || data[0] !== 0x2f) fail("malformed-header");
  const width = 1 + data[1]! + ((data[2]! & 0x3f) << 8);
  const height = 1 + (data[2]! >> 6) + (data[3]! << 2) + ((data[4]! & 0x0f) << 10);
  assertDimensions(width, height);
  return { width, height };
}

function parseVp8x(data: Uint8Array): { width: number; height: number; flags: number } {
  if (data.byteLength < 10) fail("malformed-header");
  // RFC 9649 §2.7 requires readers to ignore both sets of reserved
  // flag bits and the following three reserved bytes.
  const flags = data[0]! & 0x3e;
  if ((flags & 0x02) !== 0) fail("animated-image");
  const width = 1 + data[4]! + (data[5]! << 8) + (data[6]! << 16);
  const height = 1 + data[7]! + (data[8]! << 8) + (data[9]! << 16);
  assertDimensions(width, height);
  return { width, height, flags };
}

const WEBP_EXIF_FLAG = 0x08;

function parseWebpHeader(
  bytes: Uint8Array,
  complete: boolean,
  totalSize: number,
): ImageHeader {
  if (bytes.byteLength < 20) incomplete(complete);
  if (u32le(bytes, 4) + 8 !== totalSize) fail("malformed-header");

  let offset = 12;
  let canvas: { width: number; height: number; flags: number } | null = null;
  let primary: { width: number; height: number } | null = null;
  let orientation: number | null = null;
  const build = (): ImageHeader => ({
    format: "webp",
    mime: "image/webp",
    width: canvas?.width ?? primary!.width,
    height: canvas?.height ?? primary!.height,
    orientation: (orientation ?? 1) as ImageHeader["orientation"],
  });

  // The EXIF chunk legally sits after the image data, which can extend past
  // the bounded header read. A declared EXIF chunk the buffer cannot reach
  // keeps the identity orientation and is flagged so the whole-file
  // structure walk resolves the true orientation.
  const exifOutOfReach = (): ImageHeader => {
    if (!complete && primary !== null) {
      return { ...build(), orientationUnresolved: true };
    }
    incomplete(complete);
  };

  while (offset < bytes.byteLength) {
    if (offset + 8 > bytes.byteLength) return exifOutOfReach();
    const type = ascii(bytes, offset, 4);
    const length = u32le(bytes, offset + 4);
    if (!/^[\x20-\x7e]{4}$/.test(type) || length > totalSize - offset - 8) {
      fail("malformed-header");
    }
    const dataStart = offset + 8;
    if (type === "ANIM" || type === "ANMF") fail("animated-image");

    if (type === "VP8X") {
      if (offset !== 12 || length !== 10) fail("malformed-header");
      if (dataStart + 10 > bytes.byteLength) incomplete(complete);
      canvas = parseVp8x(bytes.subarray(dataStart, dataStart + 10));
    }

    if (type === "VP8 " || type === "VP8L") {
      const needed = type === "VP8 " ? 10 : 5;
      if (length < needed) fail("malformed-header");
      if (dataStart + needed > bytes.byteLength) incomplete(complete);
      const parsed =
        type === "VP8 "
          ? parseVp8Dimensions(bytes.subarray(dataStart, dataStart + needed))
          : parseVp8lDimensions(bytes.subarray(dataStart, dataStart + needed));
      if (
        canvas !== null &&
        (canvas.width !== parsed.width || canvas.height !== parsed.height)
      ) {
        fail("malformed-header");
      }
      primary = parsed;
      // Without a declared EXIF chunk the header ends at the primary image.
      if (canvas === null || (canvas.flags & WEBP_EXIF_FLAG) === 0) return build();
    }

    if (type === "EXIF" && canvas !== null && (canvas.flags & WEBP_EXIF_FLAG) !== 0) {
      if (dataStart + length > bytes.byteLength) return exifOutOfReach();
      if (orientation !== null) fail("malformed-header");
      orientation = parseWebpExifOrientation(bytes.subarray(dataStart, dataStart + length)) ?? 1;
    }

    if (primary !== null && orientation !== null) return build();

    const paddedLength = length + (length & 1);
    const next = dataStart + paddedLength;
    if (next > bytes.byteLength) return exifOutOfReach();
    offset = next;
  }

  return exifOutOfReach();
}

export function parseImageHeaderBytes(
  bytes: Uint8Array,
  totalSize: number,
  declaredMime = "",
): ImageHeader {
  if (!acceptsImageLabel(declaredMime)) fail("unsupported-format");
  const complete = bytes.byteLength === totalSize;
  let header: ImageHeader;

  if (equalPrefix(bytes, [0xff, 0xd8, 0xff])) {
    header = parseJpegHeader(bytes, complete);
  } else if (equalPrefix(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    header = parsePngHeader(bytes, complete, totalSize);
  } else if (
    bytes.byteLength >= 12 &&
    ascii(bytes, 0, 4) === "RIFF" &&
    ascii(bytes, 8, 4) === "WEBP"
  ) {
    header = parseWebpHeader(bytes, complete, totalSize);
  } else {
    fail("unsupported-format");
  }

  return Object.freeze(header);
}

export async function inspectImageHeader(file: Blob): Promise<ImageHeader> {
  if (file.size > MAX_FILE_BYTES) fail("file-too-large");
  if (file.size === 0) fail("malformed-header");
  const bytes = new Uint8Array(
    await file.slice(0, Math.min(file.size, MAX_HEADER_BYTES)).arrayBuffer(),
  );
  return parseImageHeaderBytes(bytes, file.size, file.type);
}

async function readAt(file: Blob, offset: number, length: number): Promise<Uint8Array> {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 0 ||
    offset + length > file.size
  ) {
    fail("malformed-structure");
  }
  const bytes = new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
  if (bytes.byteLength !== length) fail("malformed-structure");
  return bytes;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let value = 0; value < 256; value += 1) {
    let crc = value;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xed_b8_83_20 & -(crc & 1));
    }
    table[value] = crc >>> 0;
  }
  return table;
})();

const CRC_READ_BYTES = 65_536;

/** Streams the chunk's type and data through CRC-32 in constant-memory reads. */
async function assertChunkCrc(
  file: Blob,
  offset: number,
  length: number,
  checkDeadline: () => void,
): Promise<void> {
  let crc = 0xff_ff_ff_ff;
  let position = offset + 4;
  const end = offset + 8 + length;
  while (position < end) {
    checkDeadline();
    const bytes = await readAt(file, position, Math.min(CRC_READ_BYTES, end - position));
    for (const byte of bytes) {
      crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ byte) & 0xff]!;
    }
    position += bytes.byteLength;
  }
  if (((crc ^ 0xff_ff_ff_ff) >>> 0) !== u32be(await readAt(file, end, 4), 0)) {
    fail("malformed-structure");
  }
}

async function validatePngStructure(
  file: Blob,
  header: ImageHeader,
  checkDeadline: () => void,
): Promise<ImageHeader> {
  const signature = await readAt(file, 0, 8);
  if (!equalPrefix(signature, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    fail("malformed-structure");
  }

  let offset = 8;
  let chunkIndex = 0;
  let sawIdat = false;
  let idatEnded = false;
  let sawPlte = false;
  let sawTransparency = false;
  let colorType: number | null = null;

  while (offset < file.size) {
    checkDeadline();
    const chunkHeader = await readAt(file, offset, 8);
    const length = u32be(chunkHeader, 0);
    const type = ascii(chunkHeader, 4, 4);
    if (!validChunkType(type) || length > file.size - offset - 12) {
      fail("malformed-structure");
    }
    const chunkEnd = offset + 12 + length;

    if (type === "acTL") fail("animated-image");
    if (chunkIndex === 0 && (type !== "IHDR" || length !== 13)) {
      fail("malformed-structure");
    }
    if (chunkIndex > 0 && type === "IHDR") fail("malformed-structure");
    // The bounded header enforces a single eXIf up to the first IDAT.
    // PNG requires it to precede all image data.
    if (type === "eXIf" && sawIdat) fail("malformed-structure");
    if (/^[A-Z]/.test(type) && !["IHDR", "PLTE", "IDAT", "IEND"].includes(type)) {
      fail("malformed-structure");
    }
    await assertChunkCrc(file, offset, length, checkDeadline);
    if (type === "tRNS") sawTransparency = true;

    if (type === "IHDR") {
      const ihdr = await readAt(file, offset + 8, 13);
      const dimensions = validatePngIhdr(ihdr);
      if (dimensions.width !== header.width || dimensions.height !== header.height) {
        fail("malformed-structure");
      }
      colorType = ihdr[9]!;
    } else if (type === "PLTE") {
      if (sawPlte || sawIdat || length === 0 || length > 768 || length % 3 !== 0) {
        fail("malformed-structure");
      }
      sawPlte = true;
    } else if (type === "IDAT") {
      if (idatEnded) fail("malformed-structure");
      sawIdat = true;
    } else if (sawIdat) {
      idatEnded = true;
    }

    if (type === "IEND") {
      if (!sawIdat || length !== 0 || chunkEnd !== file.size) {
        fail("malformed-structure");
      }
      if (colorType === 3 && !sawPlte) fail("malformed-structure");
      if ((colorType === 0 || colorType === 4) && sawPlte) fail("malformed-structure");
      // PNG §6.2: grayscale, RGB and indexed images can still be transparent
      // through tRNS. Types 4 and 6 carry an alpha channel in their pixels.
      if (!sawTransparency && (colorType === 0 || colorType === 2 || colorType === 3)) {
        return { ...header, opaque: true };
      }
      return header;
    }

    offset = chunkEnd;
    chunkIndex += 1;
  }

  fail("malformed-structure");
}

// libwebp copies EXIF payloads out of 64 KiB-bounded JPEG APP1 segments, so
// a deferred-orientation chunk larger than that fails closed.
const MAX_DEFERRED_EXIF_BYTES = 65_536;

async function validateWebpStructure(
  file: Blob,
  header: ImageHeader,
  checkDeadline: () => void,
): Promise<ImageHeader> {
  const riff = await readAt(file, 0, 12);
  if (
    ascii(riff, 0, 4) !== "RIFF" ||
    ascii(riff, 8, 4) !== "WEBP" ||
    u32le(riff, 4) + 8 !== file.size
  ) {
    fail("malformed-structure");
  }

  let offset = 12;
  let index = 0;
  let declaresAlpha = false;
  let declaresExif = false;
  let sawExif = false;
  let primaryType: "VP8 " | "VP8L" | null = null;
  let sawAlpha = false;
  let deferredOrientation: number | null = null;
  let normalizedVp8xFlags: number | undefined;

  while (offset < file.size) {
    checkDeadline();
    const chunkHeader = await readAt(file, offset, 8);
    const type = ascii(chunkHeader, 0, 4);
    const length = u32le(chunkHeader, 4);
    if (!/^[\x20-\x7e]{4}$/.test(type) || length > file.size - offset - 8) {
      fail("malformed-structure");
    }
    const paddedLength = length + (length & 1);
    const chunkEnd = offset + 8 + paddedLength;
    if (chunkEnd > file.size) fail("malformed-structure");
    if (type === "ANIM" || type === "ANMF") fail("animated-image");

    if (type === "VP8X") {
      if (index !== 0 || length !== 10) fail("malformed-structure");
      const data = await readAt(file, offset + 8, 10);
      const extended = parseVp8x(data);
      if (extended.width !== header.width || extended.height !== header.height) {
        fail("malformed-structure");
      }
      if (u32le(data, 0) !== extended.flags) normalizedVp8xFlags = extended.flags;
      declaresAlpha = (extended.flags & 0x10) !== 0;
      declaresExif = (extended.flags & WEBP_EXIF_FLAG) !== 0;
    } else if (type === "ALPH") {
      if (sawAlpha || primaryType !== null) fail("malformed-structure");
      sawAlpha = true;
    } else if (type === "VP8 " || type === "VP8L") {
      if (primaryType !== null || (type === "VP8L" && sawAlpha)) fail("malformed-structure");
      const needed = type === "VP8 " ? 10 : 5;
      if (length < needed) fail("malformed-structure");
      const primary =
        type === "VP8 "
          ? parseVp8Dimensions(await readAt(file, offset + 8, needed))
          : parseVp8lDimensions(await readAt(file, offset + 8, needed));
      if (primary.width !== header.width || primary.height !== header.height) {
        fail("malformed-structure");
      }
      primaryType = type;
    } else if (type === "EXIF" && declaresExif) {
      // Check uniqueness even when the bounded read already resolved
      // orientation. Only deferred metadata needs another payload read.
      if (sawExif) fail("malformed-structure");
      sawExif = true;
      if (header.orientationUnresolved) {
        if (length > MAX_DEFERRED_EXIF_BYTES) fail("malformed-structure");
        deferredOrientation =
          parseWebpExifOrientation(await readAt(file, offset + 8, length)) ?? 1;
      }
    }

    if ((length & 1) !== 0) {
      const padding = await readAt(file, offset + 8 + length, 1);
      if (padding[0] !== 0) fail("malformed-structure");
    }
    offset = chunkEnd;
    index += 1;
  }

  if (primaryType === null || offset !== file.size) fail("malformed-structure");
  if ((declaresExif || header.orientationUnresolved) && !sawExif) fail("malformed-structure");

  // VP8 needs a separate ALPH chunk for transparency. Keep both backgrounds
  // if the extension flags and chunks disagree. VP8L can carry alpha in its
  // pixel stream even when the optional alpha hint is clear.
  const opaque = primaryType === "VP8 " && !sawAlpha && !declaresAlpha;
  if (deferredOrientation === null && normalizedVp8xFlags === undefined &&
      opaque === (header.opaque === true)) return header;
  return Object.freeze({
    format: header.format,
    mime: header.mime,
    width: header.width,
    height: header.height,
    orientation: (deferredOrientation ?? header.orientation) as ImageHeader["orientation"],
    ...(normalizedVp8xFlags === undefined ? {} : { normalizedVp8xFlags }),
    ...(opaque ? { opaque: true as const } : {}),
  });
}

/** Use only after validateStaticImageStructure. Give the native decoder
 * the validated format, regardless of filename. Some browser codecs reject
 * reserved bits even though WebP readers must ignore them. VP8X is always
 * first, after the 12-byte RIFF and 8-byte chunk headers. Preserve every
 * defined flag and all other bytes, without reading the whole file into JS. */
export function rasterSource(file: Blob, header: ImageHeader): Blob {
  if (header.format !== "webp" || header.normalizedVp8xFlags === undefined) {
    return file.type === header.mime ? file : file.slice(0, file.size, header.mime);
  }
  return new Blob([
    file.slice(0, 20), Uint8Array.of(header.normalizedVp8xFlags, 0, 0, 0), file.slice(24),
  ], { type: header.mime });
}

/**
 * Walks complete PNG/WebP structures with constant-memory reads, verifying
 * PNG chunk CRCs and resolving any WebP EXIF orientation the bounded header
 * read could not reach. JPEG structure beyond SOS is delegated to the
 * browser decoder after its bounded header pass. The walk yields to the
 * caller's cooperative deadline between reads and resolves to the header
 * with any deferred orientation settled.
 */
export async function validateStaticImageStructure(
  file: Blob,
  header: ImageHeader,
  checkDeadline: () => void = () => undefined,
): Promise<ImageHeader> {
  if (header.format === "png") {
    return validatePngStructure(file, header, checkDeadline);
  }
  if (header.format === "webp") {
    return validateWebpStructure(file, header, checkDeadline);
  }
  // JPEG has no transparency.
  return { ...header, opaque: true };
}

export function orientationCorrectedDimensions(header: ImageHeader): {
  readonly width: number;
  readonly height: number;
} {
  return header.orientation >= 5 && header.orientation <= 8
    ? { width: header.height, height: header.width }
    : { width: header.width, height: header.height };
}
