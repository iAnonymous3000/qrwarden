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
  /** Plain reader output can corroborate a byte-derived QR Kanji reading only. */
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
  /** Absent unless the complete payload is a candidate for QR Kanji mode. */
  readonly matchesQrKanji?: boolean;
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

/**
 * With no ECI, QR Kanji segments and ordinary byte segments can produce
 * identical bytesECI. ZXing renders the former as Shift JIS, while our
 * explicit UTF8 fallback applies to the latter. Only compare plain text for
 * whole double-byte Kanji-mode candidates. Never capture the reader string.
 */
function qrKanjiMatch(result: PublicReaderResult, bytes: Uint8Array): boolean | undefined {
  if (
    !result.isValid || result.hasECI || result.contentType !== "Text" ||
    !QR_FORMATS.has(result.format) ||
    bytes.length === 0 || bytes.length % 2 !== 0 || bytes.length > MAX_SYMBOL_BYTES
  ) return undefined;

  for (let i = 0; i < bytes.length; i += 2) {
    const pair = bytes[i]! * 256 + bytes[i + 1]!;
    if (!(pair >= 0x8140 && pair <= 0x9ffc) && !(pair >= 0xe040 && pair <= 0xebbf)) {
      return undefined;
    }
  }
  let decoded: string;
  try {
    decoded = new TextDecoder("shift_jis", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(decoded)) {
    return undefined;
  }
  return result.text === decoded;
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
 * Copies the bounded public surface and intentionally performs no object spread.
 * A poisoned extra property on the upstream object therefore cannot be observed.
 */
export function capturePublicResult(
  result: PublicReaderResult,
  originalIndex = 0,
): CapturedReaderResult {
  const bytes = new Uint8Array(result.bytes);
  const matchesQrKanji = qrKanjiMatch(result, bytes);
  return {
    isValid: result.isValid,
    error: result.error,
    format: result.format,
    symbology: result.symbology,
    bytes,
    ...(matchesQrKanji === undefined ? {} : { matchesQrKanji }),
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
