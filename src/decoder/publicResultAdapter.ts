import type { ReadOutputBarcodeFormat } from "zxing-wasm/reader";
import { MAX_SYMBOL_BYTES, type Quadrilateral } from "./types";

/**
 * Deliberately mirrors only the public zxing-wasm fields QRWarden is allowed to
 * consume. Do not add convenience/deprecated result fields here.
 */
export interface PublicReaderResult {
  readonly isValid: boolean;
  readonly error: string;
  readonly format: string;
  readonly symbology: string;
  readonly bytes: Uint8Array;
  readonly bytesECI: Uint8Array;
  /** Compare against byte-derived readings only. Never capture or display this string. */
  readonly text?: string;
  readonly contentType: string;
  readonly hasECI: boolean;
  readonly position: Quadrilateral;
  readonly symbologyIdentifier: string;
  readonly sequenceSize: number;
  readonly sequenceIndex: number;
  readonly sequenceId: string;
  readonly extra: string;
}
export interface CapturedReaderResult {
  /** Absent unless all bytes are ASCII or verified QR Kanji pairs. */
  readonly matchesQrKanji?: boolean;
  /** Neither complete byte-mode nor complete Kanji interpretation agrees. */
  readonly conflictingQrText?: true;
  readonly isValid: boolean;
  readonly error: string;
  readonly format: string;
  readonly symbology: string;
  readonly bytes: Uint8Array;
  readonly bytesECI: Uint8Array;
  readonly contentType: string;
  readonly hasECI: boolean;
  readonly position: Quadrilateral;
  readonly symbologyIdentifier: string;
  readonly sequenceSize: number;
  readonly sequenceIndex: number;
  readonly sequenceId: string;
  readonly extra: string;
  readonly originalIndex: number;
}

// Reader options accept "rMQRCode", but results use the canonical "RMQRCode".
const QR_FORMATS: ReadonlySet<string> = new Set<ReadOutputBarcodeFormat>([
  "QRCode", "MicroQRCode", "RMQRCode",
]);

function qrPairAt(bytes: Uint8Array, index: number): boolean {
  const trail = bytes[index + 1];
  if (trail === undefined || trail < 0x40 || trail === 0x7f || trail > 0xfc) return false;
  const pair = bytes[index]! * 256 + trail;
  return (pair >= 0x8140 && pair <= 0x9ffc) || (pair >= 0xe040 && pair <= 0xebbf);
}

// In Plain mode with the UTF8 reader option, adjacent invalid bytes may
// produce one replacement in ZXing and several in TextDecoder. Allow only
// that difference, and only on malformed UTF-8. Neither lossy rendering
// supplies text to the application.
function agreesWithByteMode(bytes: Uint8Array, plain: string): boolean {
  if (plain.length > MAX_SYMBOL_BYTES) return false;
  const utf8 = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  if (utf8 === plain) return true;
  if (!utf8.includes("\uFFFD") || !plain.includes("\uFFFD")) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return false; // A literal U+FFFD in valid UTF-8 must match exactly.
  } catch {
    return plain.replace(/\uFFFD+/gu, "\uFFFD") === utf8.replace(/\uFFFD+/gu, "\uFFFD");
  }
}

/**
 * No-ECI byte and Kanji segments can have identical bytesECI. ASCII outside
 * the pairs is compatible with either reading. Only a strict decode of the
 * entire payload can supply text, with the reader corroborating it exactly.
 */
function qrKanjiEvidence(
  result: PublicReaderResult,
  bytes: Uint8Array,
): Pick<CapturedReaderResult, "matchesQrKanji" | "conflictingQrText"> {
  if (
    !result.isValid || result.hasECI || result.contentType !== "Text" ||
    !QR_FORMATS.has(result.format) ||
    bytes.length > MAX_SYMBOL_BYTES || !bytes.some((_, i) => qrPairAt(bytes, i))
  ) return {};

  let pairs = 0;
  let complete = true;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i]! <= 0x7f) continue;
    if (!qrPairAt(bytes, i)) {
      complete = false;
      break;
    }
    pairs++;
    i++;
  }

  const plain = result.text;
  let candidate: string | undefined;
  if (complete) {
    try {
      candidate = new TextDecoder("shift_jis", { fatal: true }).decode(bytes);
      if (candidate === plain) return { matchesQrKanji: true };
    } catch {
      // The QR ranges also contain unassigned Shift JIS pairs.
    }
  }

  // A mixture of UTF-8 and Kanji, or a mapping difference such as 0x8160
  // (wave dash vs fullwidth tilde), may match neither complete reading.
  // Never invent segment boundaries or make a fallback URL actionable.
  if (plain !== undefined && !agreesWithByteMode(bytes, plain)) {
    return { conflictingQrText: true };
  }

  // Require two actual pairs for the optional, masked byte-mode reading.
  // ASCII in a long prefix must not promote a single coincidental pair.
  return candidate !== undefined && pairs >= 2 &&
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(candidate)
    ? { matchesQrKanji: false }
    : {};
}

function copyPosition(position: Quadrilateral): Quadrilateral {
  return {
    topLeft: { x: position.topLeft.x, y: position.topLeft.y },
    topRight: { x: position.topRight.x, y: position.topRight.y },
    bottomRight: { x: position.bottomRight.x, y: position.bottomRight.y },
    bottomLeft: { x: position.bottomLeft.x, y: position.bottomLeft.y },
  };
}

/**
 * Copy only the bounded public surface. Never spread the upstream object,
 * which could expose a poisoned extra property.
 */
export function capturePublicResult(
  result: PublicReaderResult,
  originalIndex = 0,
): CapturedReaderResult {
  const bytes = new Uint8Array(result.bytes);
  return {
    isValid: result.isValid,
    error: result.error,
    format: result.format,
    symbology: result.symbology,
    bytes,
    ...qrKanjiEvidence(result, bytes),
    bytesECI: new Uint8Array(result.bytesECI),
    contentType: result.contentType,
    hasECI: result.hasECI,
    position: copyPosition(result.position),
    symbologyIdentifier: result.symbologyIdentifier,
    sequenceSize: result.sequenceSize,
    sequenceIndex: result.sequenceIndex,
    sequenceId: result.sequenceId,
    extra: result.extra,
    originalIndex,
  };
}
