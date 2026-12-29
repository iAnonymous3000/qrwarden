import type { WorkerDecodeResult } from "./frozenBytes";
import type {
  DecodeResult,
  DetectionFingerprint,
  Quadrilateral,
  TextDecoding,
} from "./types";

declare const __QRWARDEN_DECODER_ID__: string;

/** Public build identity, independent of the scan or user. */
export function decoderWorkerIdentity(): string {
  return __QRWARDEN_DECODER_ID__;
}

export type DecoderFailureCode =
  | "image-too-large"
  | "unsupported-image-type"
  | "image-unreadable"
  | "took-too-long"
  | "reader-stopped"
  | "cancelled";

export type DecodeImageRequest = {
  readonly type: "decode-image";
  readonly jobId: number;
  readonly epoch: number;
  readonly file: File;
};

export type DecodeCameraRequest = {
  readonly type: "decode-camera";
  readonly jobId: number;
  readonly epoch: number;
  readonly bitmap: ImageBitmap;
};

export type DecoderSmokeRequest = {
  readonly type: "smoke";
  readonly jobId: number;
  readonly epoch: number;
};

export type DecoderRequest =
  | DecodeImageRequest
  | DecodeCameraRequest
  | DecoderSmokeRequest;

export interface WorkerDetectionBase {
  readonly rawBytes: Uint8Array;
  readonly bytesECI: Uint8Array;
  readonly hasECI: boolean;
  readonly contentType: string;
  readonly format: string;
  readonly symbologyIdentifier: string;
  readonly sequenceSize: number;
  readonly sequenceIndex: number;
  readonly sequenceId: string;
  readonly position: Quadrilateral;
  readonly originalIndex: number;
}

export interface WorkerSupportedDetection extends WorkerDetectionBase {
  readonly kind: "supported";
  readonly symbolVersion: number;
  readonly decoding: TextDecoding;
}

export interface WorkerUnsupportedDetection extends WorkerDetectionBase {
  readonly kind: "unsupported";
  readonly symbolVersion: number | null;
  readonly reason: string;
}

export type WorkerDetection =
  | WorkerSupportedDetection
  | WorkerUnsupportedDetection;

export type WorkerDecoderOutcome =
  | { readonly kind: "no-result" }
  | { readonly kind: "overflow" }
  | { readonly kind: "detections"; readonly detections: readonly WorkerDetection[] }
  | {
      readonly kind: "selection";
      readonly detections: readonly WorkerDetection[];
      readonly width: number;
      readonly height: number;
    };

export type DecoderResponse =
  | { readonly type: "ready"; readonly identity: string }
  // No partial evidence leaves the worker. A second pass can find
  // additional codes, or a conflict that invalidates the first reading.
  | {
      readonly type: "checking-image";
      readonly jobId: number;
      readonly epoch: number;
    }
  | {
      readonly type: "smoke-ok";
      readonly jobId: number;
      readonly epoch: number;
    }
  | {
      readonly type: "result";
      readonly jobId: number;
      readonly epoch: number;
      readonly outcome: WorkerDecoderOutcome;
    }
  | {
      readonly type: "failure";
      readonly jobId: number;
      readonly epoch: number;
      readonly code: Exclude<DecoderFailureCode, "cancelled">;
    }
  | { readonly type: "fatal"; readonly code: "reader-stopped" };

export interface UnsupportedDetection {
  readonly kind: "unsupported";
  readonly reason: string;
  readonly fingerprint: DetectionFingerprint;
  readonly contentType: string;
  readonly position: Quadrilateral;
  readonly originalIndex: number;
}

export interface SupportedDetection {
  readonly kind: "supported";
  readonly result: DecodeResult;
  readonly fingerprint: DetectionFingerprint;
  readonly originalIndex: number;
}

export type DetectionResult = SupportedDetection | UnsupportedDetection;

export type DecoderOutcome =
  | { readonly kind: "no-result"; readonly epoch: number }
  | { readonly kind: "overflow"; readonly epoch: number }
  | {
      readonly kind: "unsupported";
      readonly epoch: number;
      readonly detection: UnsupportedDetection;
    }
  | { readonly kind: "single"; readonly epoch: number; readonly result: DecodeResult }
  | {
      readonly kind: "multiple";
      readonly epoch: number;
      readonly detections: readonly DetectionResult[];
      /** Coordinates refer to the successful decode raster. No source pixels cross back. */
      readonly width: number;
      readonly height: number;
    };

export class DecoderFailure extends Error {
  readonly code: DecoderFailureCode;
  readonly unconfirmedImage: boolean;

  constructor(code: DecoderFailureCode, options?: ErrorOptions & { checkingImage?: boolean }) {
    super(code, options);
    this.name = "DecoderFailure";
    this.code = code;
    // Keep the original failure reason. Only a validated progress message
    // for this image can distinguish an unfinished check from an initial miss.
    this.unconfirmedImage = options?.checkingImage === true &&
      (code === "took-too-long" || code === "image-unreadable");
  }
}

export function supportedDetectionToWorkerResult(
  detection: WorkerSupportedDetection,
  source: DecodeResult["source"],
): WorkerDecodeResult {
  return {
    rawBytes: detection.rawBytes,
    bytesECI: detection.bytesECI,
    hasECI: detection.hasECI,
    contentType: detection.contentType,
    format: detection.format,
    symbologyIdentifier: detection.symbologyIdentifier,
    symbolVersion: detection.symbolVersion,
    structuredAppend: null,
    decoding: detection.decoding,
    source,
    position: detection.position,
  };
}
