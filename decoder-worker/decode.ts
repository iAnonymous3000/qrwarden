import type { ReadResult } from "zxing-wasm/reader";
import { capturePublicResult, type CapturedReaderResult } from "../src/decoder/publicResultAdapter";
import type {
  WorkerDecoderOutcome,
  WorkerDetection,
} from "../src/decoder/workerProtocol";
import { decodeCapturedPayload } from "./eci";
import { enforceResultCount } from "./model2";
import type { RasterSize } from "./raster";
import {
  checkSupportedSymbol,
  parseCanonicalSymbolVersion,
} from "./symbolProfiles";

export function captureReaderResults(
  results: readonly ReadResult[],
): CapturedReaderResult[] {
  return results.map((result, index) => capturePublicResult(result, index));
}
function detectionFrom(result: CapturedReaderResult): WorkerDetection {
  const base = {
    rawBytes: result.bytes,
    bytesECI: result.bytesECI,
    hasECI: result.hasECI,
    contentType: result.contentType,
    format: result.format,
    symbologyIdentifier: result.symbologyIdentifier,
    sequenceSize: result.sequenceSize,
    sequenceIndex: result.sequenceIndex,
    sequenceId: result.sequenceId,
    position: result.position,
    originalIndex: result.originalIndex,
  } as const;
  const check = checkSupportedSymbol(result);
  if (check.kind === "unsupported") {
    return {
      ...base,
      kind: "unsupported",
      symbolVersion: parseCanonicalSymbolVersion(result.format, result.extra),
      reason: check.reason,
    };
  }

  return {
    ...base,
    kind: "supported",
    symbolVersion: check.version,
    decoding: decodeCapturedPayload(result),
  };
}

export function buildWorkerOutcome(
  results: readonly CapturedReaderResult[],
  { width, height }: RasterSize,
): WorkerDecoderOutcome {
  const counted = enforceResultCount(results);
  if (counted.kind === "none") return { kind: "no-result" };
  if (counted.kind === "overflow") return { kind: "overflow" };

  const detections = counted.results.map(detectionFrom);
  if (detections.length === 1) {
    return { kind: "detections", detections };
  }
  // Only coordinates and the exact dimensions those coordinates use. A
  // scaled thumbnail would still contain readable codes and the surrounding photo.
  return { kind: "selection", detections, width, height };
}
