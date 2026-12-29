/// <reference lib="webworker" />

import {
  prepareZXingModule,
  readBarcodes,
  type ReadResult,
} from "zxing-wasm/reader";
import readerWasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";
import { DEFAULT_DECODE_TIMEOUT_MS, MAX_IMAGE_TIMEOUT_MS } from "../src/decoder/limits";
import { decoderWorkerIdentity } from "../src/decoder/workerProtocol";
import type {
  DecodeImageRequest,
  DecoderFailureCode,
  DecoderRequest,
  DecoderResponse,
  WorkerDecoderOutcome,
} from "../src/decoder/workerProtocol";
import { prepareContrastRetry } from "./contrast";
import { captureReaderResults, buildWorkerOutcome } from "./decode";
import {
  ImageHeaderError,
  inspectImageHeader,
  rasterSource,
  validateStaticImageStructure,
} from "./imageHeaders";
import { createStrictLocateFile } from "./locateFile";
import { combineImageReads } from "./imageReads";
import { enforceResultCount } from "./model2";
import {
  PASS_1_MAX_EDGE,
  PASS_2_MAX_EDGE,
  PASS_2_MAX_PIXELS,
  RasterError,
  withCameraRaster,
  withRasterizedFile,
} from "./raster";
import { makeReaderOptions } from "./readerOptions";
import { createSmokeFixture, SMOKE_TEXT } from "./smokeFixture";

const workerScope = self as unknown as DedicatedWorkerGlobalScope;

class DeadlineError extends Error {}

interface Deadline {
  readonly startedAt: number;
  expiresAt: number;
}

function assertBefore(deadline: Deadline): number {
  const now = performance.now();
  if (now >= deadline.expiresAt) throw new DeadlineError();
  return now;
}

async function readCaptured(
  imageData: ImageData,
  pass: "file" | "file-contrast" | "camera",
): Promise<ReturnType<typeof captureReaderResults>> {
  const results: ReadResult[] = await readBarcodes(imageData, makeReaderOptions(pass));
  return captureReaderResults(results);
}

async function decodeImage(
  { file, jobId, epoch }: DecodeImageRequest,
  deadline: Deadline,
): Promise<WorkerDecoderOutcome> {
  assertBefore(deadline);
  const header = await inspectImageHeader(file);
  assertBefore(deadline);
  // The structure walk streams the whole file, so it shares the worker's
  // cooperative deadline; it also resolves any WebP EXIF orientation the
  // bounded header read could not reach.
  const resolved = await validateStaticImageStructure(file, header, () =>
    assertBefore(deadline),
  );
  assertBefore(deadline);
  const source = rasterSource(file, resolved);

  // When the background matters, both reads need the same detail. A small
  // light symbol can vanish on white and be unreadable at the lower scale.
  const opaque = resolved.opaque === true;
  const sameRaster = opaque &&
    Math.max(resolved.width, resolved.height) <= PASS_1_MAX_EDGE;
  const first = await withRasterizedFile(
    source,
    resolved,
    opaque ? PASS_1_MAX_EDGE : PASS_2_MAX_EDGE,
    opaque ? PASS_1_MAX_EDGE * PASS_1_MAX_EDGE : PASS_2_MAX_PIXELS,
    async (imageData) => {
      assertBefore(deadline);
      let results = await readCaptured(imageData, "file");
      assertBefore(deadline);
      if (!sameRaster) {
        const counted = enforceResultCount(results);
        if (counted.kind !== "overflow") {
          return {
            done: false as const, results, width: imageData.width, height: imageData.height,
            hasDetection: counted.kind === "results",
          };
        }
      }
      // A redraw at native size without transparency would repeat the
      // same read. Only adjust contrast after a clean miss. A detected
      // but unsupported code must still reach the user.
      if (sameRaster && results.length === 0) {
        const retry = prepareContrastRetry(imageData.data);
        assertBefore(deadline);
        if (retry) {
          results = await readCaptured(imageData, "file-contrast");
          assertBefore(deadline);
        }
      }
      return { done: true as const, outcome: buildWorkerOutcome(results, imageData) };
    },
  );
  if (first.done) return first.outcome;

  // Only bounded reader evidence survives. The first bitmap, canvas and
  // ImageData are released before allocating the second raster.
  const secondStart = assertBefore(deadline);
  if (first.hasDetection) {
    // Only a completed, productive first pass can start a verification
    // budget. The page enforces its own cap from before it sent the job.
    deadline.expiresAt = Math.min(
      deadline.startedAt + MAX_IMAGE_TIMEOUT_MS,
      secondStart + DEFAULT_DECODE_TIMEOUT_MS,
    );
    workerScope.postMessage({ type: "checking-image", jobId, epoch } satisfies DecoderResponse);
  }
  return withRasterizedFile(
    source,
    resolved,
    PASS_2_MAX_EDGE,
    PASS_2_MAX_PIXELS,
    async (imageData) => {
      assertBefore(deadline);
      const results = await readCaptured(imageData, "file");
      assertBefore(deadline);
      const combined = combineImageReads(first, { results, width: imageData.width, height: imageData.height });
      assertBefore(deadline);
      return buildWorkerOutcome(combined, imageData);
    },
    "white",
  );
}

async function decodeCamera(
  bitmap: ImageBitmap,
  deadline: Deadline,
): Promise<WorkerDecoderOutcome> {
  assertBefore(deadline);
  return withCameraRaster(bitmap, async (imageData) => {
    const results = await readCaptured(imageData, "camera");
    assertBefore(deadline);
    return buildWorkerOutcome(results, imageData);
  });
}

async function runSmoke(deadline: Deadline): Promise<void> {
  assertBefore(deadline);
  const fixture = createSmokeFixture();
  const results = captureReaderResults(await readBarcodes(fixture, makeReaderOptions()));
  assertBefore(deadline);
  const outcome = buildWorkerOutcome(results, fixture);
  if (
    outcome.kind !== "detections" ||
    outcome.detections.length !== 1 ||
    outcome.detections[0]?.kind !== "supported" ||
    outcome.detections[0].decoding.kind !== "text" ||
    outcome.detections[0].decoding.text !== SMOKE_TEXT
  ) {
    throw new Error("Bundled decoder smoke fixture did not round-trip");
  }
}

function failureCode(error: unknown): Exclude<DecoderFailureCode, "cancelled"> {
  if (error instanceof DeadlineError) return "took-too-long";
  if (error instanceof RasterError) return "image-unreadable";
  if (error instanceof ImageHeaderError) {
    if (error.code === "file-too-large" || error.code === "invalid-dimensions") {
      return "image-too-large";
    }
    if (error.code === "unsupported-format" || error.code === "animated-image") {
      return "unsupported-image-type";
    }
    return "image-unreadable";
  }
  return "reader-stopped";
}

function transferablesFor(outcome: WorkerDecoderOutcome): Transferable[] {
  if (outcome.kind !== "detections" && outcome.kind !== "selection") return [];
  const transfers = new Set<Transferable>();
  for (const detection of outcome.detections) {
    transfers.add(detection.rawBytes.buffer as ArrayBuffer);
    transfers.add(detection.bytesECI.buffer as ArrayBuffer);
  }
  return [...transfers];
}

function closeCameraBitmap(request: DecoderRequest): void {
  if (request.type === "decode-camera") request.bitmap.close();
}

let busy = false;

async function handleRequest(request: DecoderRequest): Promise<void> {
  if (busy) {
    try {
      workerScope.postMessage({
        type: "failure",
        jobId: request.jobId,
        epoch: request.epoch,
        code: "reader-stopped",
      } satisfies DecoderResponse);
    } finally {
      closeCameraBitmap(request);
    }
    return;
  }
  busy = true;
  const startedAt = performance.now();
  const deadline = { startedAt, expiresAt: startedAt + DEFAULT_DECODE_TIMEOUT_MS };
  try {
    if (request.type === "smoke") {
      await runSmoke(deadline);
      workerScope.postMessage({
        type: "smoke-ok",
        jobId: request.jobId,
        epoch: request.epoch,
      } satisfies DecoderResponse);
      return;
    }

    const outcome =
      request.type === "decode-image"
        ? await decodeImage(request, deadline)
        : await decodeCamera(request.bitmap, deadline);
    assertBefore(deadline);
    const response: DecoderResponse = {
      type: "result",
      jobId: request.jobId,
      epoch: request.epoch,
      outcome,
    };
    workerScope.postMessage(response, transferablesFor(outcome));
  } catch (error) {
    workerScope.postMessage({
      type: "failure",
      jobId: request.jobId,
      epoch: request.epoch,
      code: failureCode(error),
    } satisfies DecoderResponse);
  } finally {
    closeCameraBitmap(request);
    busy = false;
  }
}

function receiveRequest(event: MessageEvent<DecoderRequest>): void {
  const request = event.data;
  if (
    request?.type !== "decode-image" &&
    request?.type !== "decode-camera" &&
    request?.type !== "smoke"
  ) {
    return;
  }
  void handleRequest(request);
}

async function start(): Promise<void> {
  // Reject even legacy documents, which would accept an unrecognized
  // identity in a ready reply. Never open the request channel on mismatch.
  const identity = decoderWorkerIdentity();
  if (workerScope.name !== identity) throw new Error("Decoder build mismatch");
  const wasmHref = new URL(readerWasmUrl, workerScope.location.origin).href;
  await prepareZXingModule({
    overrides: {
      locateFile: createStrictLocateFile(wasmHref, workerScope.location.origin),
    },
    fireImmediately: true,
  });
  workerScope.addEventListener("message", receiveRequest);
  workerScope.postMessage({ type: "ready", identity } satisfies DecoderResponse);
}

void start().catch(() => {
  workerScope.postMessage({ type: "fatal", code: "reader-stopped" } satisfies DecoderResponse);
});
