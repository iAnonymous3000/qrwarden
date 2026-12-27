import type { CapturedReaderResult } from "../src/decoder/publicResultAdapter";
import {
  contentTypePolicy,
  type BinaryReason,
  type EciMetadata,
  type SupportedEci,
  type TextDecoding,
  type TextEncoding,
} from "../src/decoder/types";

const ASCII_BACKSLASH = 0x5c;
const PREFIX_LENGTH = 3;
const ECI_DIGITS = 6;

const ECI_ENCODINGS: Readonly<Record<SupportedEci, TextEncoding>> = Object.freeze({
  3: "iso-8859-1",
  20: "shift_jis",
  26: "utf-8",
});

/**
 * The reader reports the base AIM identifier on the public result (see
 * symbolProfiles.ts) but prefixes bytesECI with its ECI-modified form: QR
 * shifts its odd modifier to the next even value, while Data Matrix and
 * Aztec shift their modifiers by three.
 */
const ECI_SHIFTED_PREFIX: Readonly<Record<string, string>> = Object.freeze({
  "]Q1": "]Q2",
  "]Q3": "]Q4",
  "]Q5": "]Q6",
  "]d1": "]d4",
  "]d2": "]d5",
  "]d3": "]d6",
  "]z0": "]z3",
  "]z1": "]z4",
  "]z2": "]z5",
});

function binary(reason: BinaryReason): TextDecoding {
  return { kind: "binary", reason, eci: null };
}
function asciiBytes(value: string): Uint8Array {
  return Uint8Array.from(value, (character) => character.charCodeAt(0));
}

function startsWith(bytes: Uint8Array, prefix: Uint8Array): boolean {
  if (bytes.byteLength < prefix.byteLength) return false;
  return prefix.every((byte, index) => bytes[index] === byte);
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.byteLength === right.byteLength &&
    left.every((byte, index) => byte === right[index])
  );
}

function isAsciiDigit(byte: number | undefined): boolean {
  return byte !== undefined && byte >= 0x30 && byte <= 0x39;
}

function hasSixDigitMarker(bytes: Uint8Array, offset: number): boolean {
  if (bytes[offset] !== ASCII_BACKSLASH) return false;
  for (let index = 1; index <= ECI_DIGITS; index += 1) {
    if (!isAsciiDigit(bytes[offset + index])) return false;
  }
  return true;
}

function decodeAssignment(bytes: Uint8Array, offset: number): number {
  let assignment = 0;
  for (let index = 1; index <= ECI_DIGITS; index += 1) {
    assignment = assignment * 10 + bytes[offset + index]! - 0x30;
  }
  return assignment;
}

type EciParse =
  | { readonly kind: "ok"; readonly assignment: number; readonly payload: Uint8Array }
  | { readonly kind: "error"; readonly reason: BinaryReason };

export function parseBytesEci(
  publicIdentifier: string,
  rawBytes: Uint8Array,
  bytesECI: Uint8Array,
): EciParse {
  const shiftedIdentifier = ECI_SHIFTED_PREFIX[publicIdentifier];
  if (shiftedIdentifier === undefined) {
    return { kind: "error", reason: "malformed-eci" };
  }

  const expectedPrefix = asciiBytes(shiftedIdentifier);
  if (!startsWith(bytesECI, expectedPrefix)) {
    return { kind: "error", reason: "malformed-eci" };
  }

  if (!hasSixDigitMarker(bytesECI, PREFIX_LENGTH)) {
    return { kind: "error", reason: "malformed-eci" };
  }

  const assignment = decodeAssignment(bytesECI, PREFIX_LENGTH);
  const reconstructed: number[] = [];
  let offset = PREFIX_LENGTH + 1 + ECI_DIGITS;

  while (offset < bytesECI.byteLength) {
    const byte = bytesECI[offset]!;
    if (byte !== ASCII_BACKSLASH) {
      reconstructed.push(byte);
      offset += 1;
      continue;
    }

    if (bytesECI[offset + 1] === ASCII_BACKSLASH) {
      reconstructed.push(ASCII_BACKSLASH);
      offset += 2;
      continue;
    }

    if (hasSixDigitMarker(bytesECI, offset)) {
      return { kind: "error", reason: "mixed-eci" };
    }

    return { kind: "error", reason: "malformed-eci" };
  }

  const payload = Uint8Array.from(reconstructed);
  if (!equalBytes(payload, rawBytes)) {
    return { kind: "error", reason: "eci-payload-mismatch" };
  }

  return { kind: "ok", assignment, payload };
}

function validateNoEciBytes(
  publicIdentifier: string,
  rawBytes: Uint8Array,
  bytesECI: Uint8Array,
): BinaryReason | null {
  const expectedPrefix = asciiBytes(publicIdentifier);
  if (!startsWith(bytesECI, expectedPrefix)) {
    return "malformed-eci";
  }

  if (!equalBytes(bytesECI.subarray(PREFIX_LENGTH), rawBytes)) {
    return "eci-payload-mismatch";
  }

  return null;
}

function decodeIso88591(bytes: Uint8Array): string {
  let decoded = "";
  for (const byte of bytes) {
    decoded += String.fromCharCode(byte);
  }
  return decoded;
}

function decodeFatal(bytes: Uint8Array, encoding: "utf-8" | "shift_jis"): string {
  // Treat an initial UTF-8 BOM as payload. Silently consuming it can turn
  // nonempty bytes into an empty report or expose an actionable URL.
  return new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes);
}

// JIS X 0201 and the web decoder disagree on single-byte yen and overline.
// Six JIS X 0208 punctuation mappings also differ (e.g. 81 60 can mean
// U+301C or U+FF5E). Windows extensions and private-use mappings have no
// standard Shift JIS reading. Check only at character boundaries:
// 5C and 7E can be perfectly ordinary trailing bytes of two-byte characters.
const DISPUTED_81_TRAILS = new Set([0x60, 0x61, 0x7c, 0x91, 0x92, 0xca]);

function hasAmbiguousShiftJis(bytes: Uint8Array): boolean {
  let index = 0;
  while (index < bytes.byteLength) {
    const byte = bytes[index]!;
    // ICU in our pinned Node runtime permutes these three controls,
    // while all three browser engines preserve them literally.
    if (byte === 0x1a || byte === 0x1c || byte === 0x7f) return true;
    if (byte === ASCII_BACKSLASH || byte === 0x7e || byte === 0x80) return true;
    if ((byte >= 0x81 && byte <= 0x9f) || (byte >= 0xe0 && byte <= 0xfc)) {
      if (byte === 0x87 || byte >= 0xed) return true;
      if (byte === 0x81 && DISPUTED_81_TRAILS.has(bytes[index + 1] ?? -1)) return true;
      index += 2;
      continue;
    }
    index += 1;
  }
  return false;
}

function textResult(
  text: string,
  encoding: TextEncoding,
  eci: EciMetadata | null,
): TextDecoding {
  return { kind: "text", text, encoding, eci };
}

/** Derive every displayed string from validated bytes, including QR Kanji. */
export function decodeCapturedPayload(result: CapturedReaderResult): TextDecoding {
  const { bytes: rawBytes, bytesECI } = result;

  if (rawBytes.byteLength === 0) {
    if (bytesECI.byteLength === 0 && result.hasECI === false) {
      if (!contentTypePolicy(result.contentType).renderText) {
        return binary("reader-content-type");
      }
      return textResult("", "utf-8", null);
    }
    return binary("malformed-eci");
  }

  if (!contentTypePolicy(result.contentType).renderText) {
    return binary("reader-content-type");
  }

  if (!result.hasECI) {
    const invalid = validateNoEciBytes(
      result.symbologyIdentifier,
      rawBytes,
      bytesECI,
    );
    if (invalid !== null) return binary(invalid);

    if (result.conflictingQrText) return binary("ambiguous-qr-text");
    if (result.matchesQrKanji === true) {
      if (hasAmbiguousShiftJis(rawBytes)) return binary("ambiguous-qr-text");
      return textResult(decodeFatal(rawBytes, "shift_jis"), "shift_jis", null);
    }

    try {
      return textResult(decodeFatal(rawBytes, "utf-8"), "utf-8", null);
    } catch {
      // ISO/IEC 18004:2015 section 7.4.5: byte mode without an ECI defaults
      // to ECI 000003 (ISO/IEC 8859-1). UTF-8 stays the primary reading
      // because most writers emit it without an ECI; the spec-default
      // fallback maps every byte, so it cannot fail.
      const text = decodeIso88591(rawBytes);
      // Keep unmarked byte mode ambiguous. Offer a second reading only
      // for multiple matching pairs where Latin-1 would show C1 controls.
      if (result.matchesQrKanji === false &&
          rawBytes.some((byte) => byte >= 0x80 && byte <= 0x9f)) {
        if (hasAmbiguousShiftJis(rawBytes)) return binary("ambiguous-qr-text");
        return {
          kind: "text", text, encoding: "iso-8859-1", eci: null,
          possibleShiftJis: decodeFatal(rawBytes, "shift_jis"),
        };
      }
      return textResult(text, "iso-8859-1", null);
    }
  }

  const parsed = parseBytesEci(
    result.symbologyIdentifier,
    rawBytes,
    bytesECI,
  );
  if (parsed.kind === "error") return binary(parsed.reason);

  if (parsed.assignment !== 3 && parsed.assignment !== 20 && parsed.assignment !== 26) {
    return binary("unsupported-eci");
  }

  const assignment: SupportedEci = parsed.assignment;
  const encoding = ECI_ENCODINGS[assignment];
  const metadata: EciMetadata = {
    assignment,
    encoding,
    source: "bytesECI",
  };

  if (assignment === 20 && hasAmbiguousShiftJis(parsed.payload)) {
    return binary("ambiguous-eci-text");
  }

  try {
    if (assignment === 3) {
      return textResult(decodeIso88591(parsed.payload), encoding, metadata);
    }
    return textResult(
      decodeFatal(parsed.payload, assignment === 20 ? "shift_jis" : "utf-8"),
      encoding,
      metadata,
    );
  } catch {
    return binary("invalid-eci-text");
  }
}
