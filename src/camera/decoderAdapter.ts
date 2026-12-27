import {
  DecoderWorkerClient,
  type DecodeResult,
  type DecoderOutcome,
  type DetectionFingerprint as DecoderFingerprint,
  type DetectionResult,
} from "../decoder";
import type {
  CameraDecodeResponse,
  CameraAccepted,
  CameraDecodedDetection,
  CameraFrameDecoder,
} from "./controller";

function supportedDetection(result: DecodeResult): DetectionResult {
  const fingerprint: DecoderFingerprint = Object.freeze({
    format: result.format,
    symbologyIdentifier: result.symbologyIdentifier,
    symbolVersion: result.symbolVersion,
    hasECI: result.hasECI,
    bytesECI: result.bytesECI,
    rawBytes: result.rawBytes,
    sequenceSize: result.structuredAppend?.size ?? -1,
    sequenceIndex: result.structuredAppend?.index ?? -1,
    sequenceId: result.structuredAppend?.id ?? "",
  });
  return Object.freeze({
    kind: "supported" as const,
    result,
    fingerprint,
    originalIndex: 0,
  });
}

function adaptDetection(
  detection: DetectionResult,
): CameraDecodedDetection<DetectionResult> {
  const interpretation = detection.kind === "supported" ? detection.result : detection;
  return Object.freeze({
    fingerprint: detection.fingerprint,
    interpretation,
    position: interpretation.position,
    originalIndex: detection.originalIndex,
    result: detection,
  });
}

function adaptOutcome(
  outcome: DecoderOutcome,
  width: number,
  height: number,
): CameraDecodeResponse<DetectionResult> {
  if (outcome.kind === "no-result") {
    return { kind: "empty", epoch: outcome.epoch, width, height };
  }
  if (outcome.kind === "overflow") {
    return { kind: "overflow", epoch: outcome.epoch, width, height };
  }
  if (outcome.kind === "unsupported") {
    return {
      kind: "detections",
      epoch: outcome.epoch,
      width,
      height,
      detections: [adaptDetection(outcome.detection)],
    };
  }
  if (outcome.kind === "single") {
    return {
      kind: "detections",
      epoch: outcome.epoch,
      width,
      height,
      detections: [adaptDetection(supportedDetection(outcome.result))],
    };
  }
  if (outcome.width !== width || outcome.height !== height) {
    throw new Error("Camera detections do not match the submitted frame");
  }
  return {
    kind: "detections",
    epoch: outcome.epoch,
    width,
    height,
    detections: outcome.detections.map(adaptDetection),
  };
}

export class CameraDecoderAdapter
  implements CameraFrameDecoder<DetectionResult>
{
  readonly #workerFactory: () => Worker;
  #client: DecoderWorkerClient;

  constructor(workerFactory: () => Worker) {
    this.#workerFactory = workerFactory;
    this.#client = new DecoderWorkerClient(workerFactory);
  }

  // Worker startup is bounded by the client's own startup deadline, which
  // rejects fail-closed if the WASM reader never becomes ready; the camera
  // controller awaits this outside its per-frame deadline so a slow first
  // fetch is not misread as a stopped reader.
  ready(): Promise<void> {
    return this.#client.start();
  }

  async decodeCameraFrame(
    bitmap: ImageBitmap,
    request: { readonly epoch: number; readonly width: number; readonly height: number },
  ): Promise<CameraDecodeResponse<DetectionResult>> {
    // decodeCamera owns the bitmap immediately and closes it if worker
    // readiness fails before the transfer can occur.
    const outcome = await this.#client.decodeCamera(bitmap, request.epoch);
    return adaptOutcome(outcome, request.width, request.height);
  }

  restart(): void {
    this.#client.dispose("reader-stopped");
    this.#client = new DecoderWorkerClient(this.#workerFactory);
  }

  terminate(): void {
    this.#client.dispose("cancelled");
  }
}

/** Return the matched frame in the same shape a file scan hands to the app.
 * Leave numbering to the picker for both input paths. */
export function acceptedCameraOutcome(
  accepted: CameraAccepted<DetectionResult>,
): DecoderOutcome | null {
  const { epoch, width, height } = accepted;
  if (accepted.kind === "single") {
    const detection = accepted.detections[0]?.result;
    if (detection === undefined) return null;
    return detection.kind === "supported"
      ? { kind: "single", result: detection.result, epoch }
      : { kind: "unsupported", detection, epoch };
  }
  return {
    kind: "multiple",
    epoch,
    detections: accepted.detections.map((entry) => entry.result),
    width,
    height,
  };
}
