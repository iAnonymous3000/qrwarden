import { MAX_SELECTION_CODES } from "../decoder/limits";
import {
  matchConsecutiveFrames,
  type CameraDetection,
  type DetectionFrame,
} from "./matcher";
import { nextPresentation } from "./presentation";

const FRAME_INTERVAL_MS = 1000 / 6;
const ATTEMPT_TIMEOUT_MS = 5_000;
const USER_MEDIA_TIMEOUT_MS = 30_000;
const PLAYBACK_TIMEOUT_MS = 10_000;
const METADATA_TIMEOUT_MS = 10_000;
const PROBE_TIMEOUT_MS = 5_000;
const PRESENTATION_TIMEOUT_MS = 5_000;
const ENUMERATION_TIMEOUT_MS = 5_000;
const CONSTRAINT_TIMEOUT_MS = 5_000;
const MAX_INPUT_AXIS = 8_192;
const MAX_INPUT_PIXELS = 25_000_000;
const MAX_CAPTURE_AXIS = 2_048;
const EMPTY_DEVICES: readonly MediaDeviceInfo[] = Object.freeze([]);

export type CameraProblem =
  | "camera-unavailable"
  | "camera-access-needed"
  | "no-camera"
  | "camera-could-not-start"
  | "camera-stopped"
  | "camera-paused"
  | "reader-stopped"
  | "torch-unavailable"
  | "zoom-unavailable"
  | "camera-switch-unavailable";

export interface CameraDecodedDetection<Result> extends CameraDetection {
  readonly result: Result;
}

export type CameraDecodeResponse<Result> =
  | {
      readonly kind: "empty";
      readonly epoch: number;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly kind: "overflow";
      readonly epoch: number;
      readonly width: number;
      readonly height: number;
    }
  | {
      readonly kind: "detections";
      readonly epoch: number;
      readonly width: number;
      readonly height: number;
      readonly detections: readonly CameraDecodedDetection<Result>[];
    };

export interface CameraFrameDecoder<Result> {
  /**
   * Settles once the underlying reader can accept frames. Awaited outside the
   * per-frame deadline so a slow startup is bounded only by the decoder's own
   * startup budget; rejection means that budget expired or the reader died.
   */
  ready(): Promise<void>;
  decodeCameraFrame(
    bitmap: ImageBitmap,
    request: { readonly epoch: number; readonly width: number; readonly height: number },
  ): Promise<CameraDecodeResponse<Result>>;
  restart(): void;
  terminate(): void;
}

export interface CameraAccepted<Result> {
  readonly kind: "single" | "selection";
  readonly detections: readonly CameraDecodedDetection<Result>[];
  readonly width: number;
  readonly height: number;
  readonly epoch: number;
}

type CameraDispatch<Result> =
  | { readonly kind: "accepted"; readonly value: CameraAccepted<Result> }
  | { readonly kind: "overflow" };

export interface CameraControllerOptions<Result> {
  readonly video: HTMLVideoElement;
  readonly decoder: CameraFrameDecoder<Result>;
  readonly onAccepted: (accepted: CameraAccepted<Result>) => void;
  readonly onOverflow: () => void;
  readonly onProblem: (problem: CameraProblem) => void;
  readonly onDevices: (
    devices: readonly MediaDeviceInfo[],
    activeDeviceId: string | null,
    enumerating?: boolean,
  ) => void;
  readonly onCapabilities: (capabilities: {
    readonly zoom: { readonly min: number; readonly max: number; readonly step: number } | null;
    readonly zoomValue: number | null;
    readonly torch: boolean;
    readonly torchEnabled: boolean;
  }) => void;
}

interface ExtendedCapabilities extends MediaTrackCapabilities {
  readonly torch?: boolean;
  readonly zoom?: { readonly min?: number; readonly max?: number; readonly step?: number };
}

interface ExtendedSettings extends MediaTrackSettings {
  readonly torch?: boolean;
  readonly zoom?: number;
}

function capabilitiesFor(track: MediaStreamTrack): ExtendedCapabilities {
  try {
    return typeof track.getCapabilities === "function"
      ? track.getCapabilities()
      : {};
  } catch {
    return {};
  }
}

function settingsFor(track: MediaStreamTrack): ExtendedSettings {
  try {
    return typeof track.getSettings === "function"
      ? track.getSettings()
      : {};
  } catch {
    return {};
  }
}

function stopStream(stream: MediaStream | null): void {
  for (const track of stream?.getTracks() ?? []) {
    track.stop();
  }
}

function trackEnded(track: MediaStreamTrack): boolean {
  // The state can change across an await before the browser dispatches ended.
  return track.readyState === "ended";
}

function mapStartError(error: unknown): CameraProblem {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "SecurityError") {
      return "camera-access-needed";
    }
    if (error.name === "NotFoundError") {
      return "no-camera";
    }
  }
  return "camera-could-not-start";
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("Operation aborted", "AbortError");
}

function withCancellableTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  milliseconds: number,
  parentSignal?: AbortSignal,
  releaseLate?: (value: T) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const controller = new AbortController();
    let settled = false;
    let timeout: number | null = null;

    const cleanup = (): void => {
      if (timeout !== null) {
        window.clearTimeout(timeout);
        timeout = null;
      }
      parentSignal?.removeEventListener("abort", onParentAbort);
    };
    const resolveOnce = (value: T): void => {
      if (settled) {
        // Native APIs can still hand us a live track or bitmap after abort.
        releaseLate?.(value);
        return;
      }
      settled = true;
      cleanup();
      resolve(value);
    };
    const rejectOnce = (error: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const cancel = (error: unknown): void => {
      if (!controller.signal.aborted) {
        controller.abort(error);
      }
      rejectOnce(error);
    };
    const onParentAbort = (): void => {
      if (parentSignal !== undefined) {
        cancel(abortReason(parentSignal));
      }
    };

    if (parentSignal?.aborted === true) {
      onParentAbort();
      return;
    }
    parentSignal?.addEventListener("abort", onParentAbort, { once: true });
    timeout = window.setTimeout(() => {
      cancel(new DOMException("Operation timed out", "TimeoutError"));
    }, milliseconds);

    try {
      void operation(controller.signal).then(resolveOnce, rejectOnce);
    } catch (error) {
      rejectOnce(error);
    }
  });
}

async function waitForMetadata(video: HTMLVideoElement, parentSignal: AbortSignal): Promise<void> {
  if (video.videoWidth > 0 && video.videoHeight > 0) {
    return;
  }
  await withCancellableTimeout(
    (signal) =>
      new Promise<void>((resolve, reject) => {
        let settled = false;
        function cleanup(): void {
          video.removeEventListener("loadedmetadata", onMetadata);
          video.removeEventListener("resize", onMetadata);
          video.removeEventListener("error", onError);
          signal.removeEventListener("abort", onAbort);
        }
        function resolveOnce(): void {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        }
        function rejectOnce(error: unknown): void {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        }
        function onMetadata(): void {
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            resolveOnce();
          }
        }
        function onError(): void {
          rejectOnce(new DOMException("Video metadata failed", "NotReadableError"));
        }
        function onAbort(): void {
          rejectOnce(abortReason(signal));
        }

        video.addEventListener("loadedmetadata", onMetadata);
        video.addEventListener("resize", onMetadata);
        video.addEventListener("error", onError);
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) {
          onAbort();
        } else {
          onMetadata();
        }
      }),
    METADATA_TIMEOUT_MS,
    parentSignal,
  );
}

function exactInitialConstraints(): MediaStreamConstraints {
  return {
    audio: false,
    video: {
      facingMode: { ideal: "environment" },
      width: { ideal: 1920 },
      height: { ideal: 1080 },
    },
  };
}

function exactDeviceConstraints(deviceId: string): MediaStreamConstraints {
  return {
    audio: false,
    video: {
      deviceId: { exact: deviceId },
      width: { ideal: 1920 },
      height: { ideal: 1080 },
    },
  };
}

export class CameraController<Result> {
  readonly #video: HTMLVideoElement;
  readonly #decoder: CameraFrameDecoder<Result>;
  readonly #captureCanvas = document.createElement("canvas");
  readonly #onAccepted: CameraControllerOptions<Result>["onAccepted"];
  readonly #onOverflow: CameraControllerOptions<Result>["onOverflow"];
  readonly #onProblem: CameraControllerOptions<Result>["onProblem"];
  readonly #onDevices: CameraControllerOptions<Result>["onDevices"];
  readonly #onCapabilities: CameraControllerOptions<Result>["onCapabilities"];

  #stream: MediaStream | null = null;
  #activeDeviceId: string | null = null;
  #epoch = 0;
  #timer: number | null = null;
  #inFlight = false;
  #decodeJob: Promise<CameraDecodeResponse<Result>> | null = null;
  #startupAbort: AbortController | null = null;
  #streamAbort: AbortController | null = null;
  #enumerationAbort: AbortController | null = null;
  #frameAbort: AbortController | null = null;
  #awaitingPresentation = false;
  #presentedFrames = 0;
  #pendingFrame: DetectionFrame | null = null;
  #suspended = false;
  #adjusting = false;
  #lastZoom: number | null = null;
  #zoomTarget: number | null = null;
  #zoomTask: Promise<number | null> | null = null;
  #torch = false;
  #deviceChangeInstalled = false;

  constructor(options: CameraControllerOptions<Result>) {
    this.#video = options.video;
    this.#decoder = options.decoder;
    this.#onAccepted = options.onAccepted;
    this.#onOverflow = options.onOverflow;
    this.#onProblem = options.onProblem;
    this.#onDevices = options.onDevices;
    this.#onCapabilities = options.onCapabilities;
    this.#captureCanvas.setAttribute("aria-hidden", "true");
  }

  get epoch(): number {
    return this.#epoch;
  }

  get active(): boolean {
    return this.#stream !== null;
  }

  get pendingZoom(): number | null {
    return this.#zoomTarget;
  }

  async start(): Promise<void> {
    if (
      !window.isSecureContext ||
      navigator.mediaDevices === undefined ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      this.#onProblem("camera-unavailable");
      return;
    }
    this.#suspended = false;
    const epoch = this.#advanceEpoch();
    if (this.#stream !== null) this.#teardownStream();
    try {
      await this.#startStream(exactInitialConstraints(), epoch);
    } catch (error) {
      if (epoch === this.#epoch) {
        this.#teardownStream();
        this.#onProblem(mapStartError(error));
      }
    }
  }

  async switchDevice(deviceId: string): Promise<void> {
    if (deviceId.length === 0 || deviceId === this.#activeDeviceId) {
      return;
    }
    const previousId = this.#activeDeviceId;
    const switchEpoch = this.#advanceEpoch();
    this.#teardownStream();
    try {
      await this.#startStream(exactDeviceConstraints(deviceId), switchEpoch);
      return;
    } catch {
      if (switchEpoch !== this.#epoch) {
        return;
      }
      this.#teardownStream();
    }

    if (previousId !== null) {
      const recoveryEpoch = this.#advanceEpoch();
      try {
        await this.#startStream(exactDeviceConstraints(previousId), recoveryEpoch);
        this.#onProblem("camera-switch-unavailable");
        return;
      } catch {
        if (recoveryEpoch !== this.#epoch) {
          return;
        }
        this.#teardownStream();
      }
    }
    this.#onProblem("camera-could-not-start");
  }

  async setTorch(enabled: boolean): Promise<boolean> {
    await this.#adjust({ torch: enabled });
    return this.#torch;
  }

  setZoom(value: number): Promise<number | null> {
    const stream = this.#stream;
    if (stream === null || !Number.isFinite(value)) return Promise.resolve(this.#lastZoom);
    this.#zoomTarget = value;
    this.#zoomTask ??= this.#applyZoom(stream);
    return this.#zoomTask;
  }

  // Keep just the latest slider position while the device is busy. All input
  // in a gesture shares one task, scoped to the stream that received it.
  async #applyZoom(stream: MediaStream): Promise<number | null> {
    try {
      while (this.#stream === stream && this.#zoomTarget !== null) {
        const requested = this.#zoomTarget;
        await this.#adjust({ zoom: requested });
        if (requested === this.#zoomTarget) break;
      }
      return this.#stream === stream ? this.#lastZoom : null;
    } finally {
      if (this.#stream === stream) {
        this.#zoomTask = null;
        this.#zoomTarget = null;
      }
    }
  }

  // Advanced constraints can be skipped, and applying one setting may reset
  // the other. Only the current track can report what actually changed.
  async #adjust(request: { torch: boolean } | { zoom: number }): Promise<void> {
    const track = this.#stream?.getVideoTracks()[0];
    const lifetime = this.#streamAbort;
    if (track === undefined || lifetime === null || this.#startupAbort !== null || this.#adjusting) return;
    const current = (): boolean => !lifetime.signal.aborted && this.#stream?.getVideoTracks()[0] === track;
    this.#adjusting = true;
    this.#advanceEpoch();
    let failed = false;
    try {
      await withCancellableTimeout(
        async (signal) => {
          await track.applyConstraints({ advanced: [request as MediaTrackConstraintSet] });
          // Expiration can resume scanning but cannot cancel a device change.
          // Re-read the active track, never replay an old requested value.
          if (signal.aborted && current()) {
            this.#publishCapabilities(track);
            this.#invalidateObservations();
          }
        },
        CONSTRAINT_TIMEOUT_MS,
        lifetime.signal,
      );
    } catch {
      failed = true;
    } finally {
      if (this.#streamAbort === lifetime) {
        this.#adjusting = false;
        this.#schedule(0);
      }
    }
    if (!current()) return;
    this.#publishCapabilities(track);
    if ("torch" in request) {
      if (failed || this.#torch !== request.torch) this.#onProblem("torch-unavailable");
    } else if (request.zoom === this.#zoomTarget && (failed || this.#lastZoom !== request.zoom)) {
      this.#onProblem("zoom-unavailable");
    }
  }

  orientationChanged(): void {
    this.#invalidateObservations();
  }

  #invalidateObservations(): void {
    if (this.#stream === null) {
      return;
    }
    // A resize is one of the events that can make video metadata usable. Do not
    // abort that startup wait; doing so would make the original start stale and
    // leave the camera view mounted without a live stream or an error.
    if (this.#startupAbort !== null) {
      return;
    }
    // Before the draw there are no sampled pixels to discard. Keep this
    // stream's pending presentation and its original stall deadline, even
    // during a continuous resize. A new frame must start a new match.
    if (this.#awaitingPresentation) {
      this.#pendingFrame = null;
      return;
    }
    this.#advanceEpoch();
    this.#schedule(0);
  }

  suspend(hidden = true): void {
    if (this.#suspended) {
      return;
    }
    this.#suspended = true;
    this.#advanceEpoch();
    this.#decodeJob = null;
    this.#decoder.terminate();
    this.#teardownStream();
    if (hidden) {
      this.#onProblem("camera-paused");
    }
  }

  cancel(): void {
    this.#suspended = true;
    this.#advanceEpoch();
    this.#decodeJob = null;
    this.#decoder.terminate();
    this.#teardownStream();
  }

  async #startStream(
    constraints: MediaStreamConstraints,
    epoch: number,
  ): Promise<void> {
    const startupAbort = new AbortController();
    this.#startupAbort = startupAbort;
    try {
      const stream = await withCancellableTimeout(
        () => navigator.mediaDevices.getUserMedia(constraints),
        USER_MEDIA_TIMEOUT_MS,
        startupAbort.signal,
        stopStream,
      );
      if (this.#isStale(epoch) || document.visibilityState !== "visible") {
        stopStream(stream);
        throw new DOMException("Stale camera start", "AbortError");
      }

      // From this point the session owns the stream. Its normal teardown
      // handles startup errors, cancellation and switching exactly once.
      this.#stream = stream;
      this.#streamAbort = startupAbort;
      const track = stream.getVideoTracks()[0];
      if (track === undefined) {
        throw new DOMException("No video track", "NotFoundError");
      }
      const assertLive = (): void => {
        if (
          startupAbort.signal.aborted || this.#isStale(epoch, stream) ||
          trackEnded(track) || document.visibilityState !== "visible"
        ) throw new DOMException("Camera start interrupted", "AbortError");
      };
      track.addEventListener("ended", () => {
        if (this.#stream !== stream) return;
        if (this.#startupAbort === startupAbort) {
          // Let the existing switch recovery path try the previous device.
          startupAbort.abort(new DOMException("Camera ended during startup", "NotReadableError"));
        } else {
          this.#cameraStopped();
        }
      }, { once: true, signal: startupAbort.signal });
      // Invalidate a pending observation, including a decode in progress.
      // The presentation wait tolerates a brief mute but bounds a lasting one.
      track.addEventListener("mute", () => this.#invalidateObservations(), { signal: startupAbort.signal });
      assertLive();
      this.#activeDeviceId = settingsFor(track).deviceId ?? null;
      this.#video.muted = true;
      this.#video.playsInline = true;
      this.#video.srcObject = stream;

      await withCancellableTimeout(
        () => this.#video.play(),
        PLAYBACK_TIMEOUT_MS,
        startupAbort.signal,
      );
      assertLive();
      await waitForMetadata(this.#video, startupAbort.signal);
      assertLive();
      // createImageBitmap has no abort support, so bound the wait; a stalled
      // probe otherwise leaves the camera live forever with startup frozen.
      // The probe closes its own bitmap if one arrives after the deadline.
      await withCancellableTimeout(
        () => this.#captureConformanceProbe(),
        PROBE_TIMEOUT_MS,
        startupAbort.signal,
      );
      assertLive();
      this.#publishCapabilities(track);
      assertLive();
      // Hide choices from the previous stream until fresh enumeration completes,
      // while synchronously publishing which camera is actually active.
      this.#onDevices(EMPTY_DEVICES, this.#activeDeviceId, true);
      assertLive();
      this.#installDeviceChange();
      this.#schedule(0);
      void this.#enumerateDevices();
    } finally {
      if (this.#startupAbort === startupAbort) {
        this.#startupAbort = null;
      }
    }
  }

  async #captureConformanceProbe(): Promise<void> {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", { alpha: false });
    if (context === null) {
      throw new DOMException("Canvas unavailable", "NotSupportedError");
    }
    try {
      context.drawImage(this.#video, 0, 0, 1, 1);
      const bitmap = await createImageBitmap(canvas);
      bitmap.close();
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  #isStale(epoch: number, stream?: MediaStream): boolean {
    return (
      epoch !== this.#epoch ||
      this.#suspended ||
      (stream !== undefined && this.#stream !== stream)
    );
  }

  #publishCapabilities(track: MediaStreamTrack): void {
    const capabilities = capabilitiesFor(track);
    const settings = settingsFor(track);
    const rawZoom = capabilities.zoom;
    const zoom =
      rawZoom !== undefined &&
      typeof settings.zoom === "number" && Number.isFinite(settings.zoom) &&
      typeof rawZoom.min === "number" && Number.isFinite(rawZoom.min) &&
      typeof rawZoom.max === "number" && Number.isFinite(rawZoom.max) &&
      rawZoom.max > rawZoom.min
        ? {
            min: rawZoom.min,
            max: rawZoom.max,
            step: typeof rawZoom.step === "number" && rawZoom.step > 0 ? rawZoom.step : 0.1,
          }
        : null;
    this.#lastZoom = settings.zoom ?? zoom?.min ?? null;
    this.#torch = settings.torch ?? false;
    this.#onCapabilities({
      zoom,
      zoomValue: this.#lastZoom,
      torch: capabilities.torch === true && typeof settings.torch === "boolean",
      torchEnabled: this.#torch,
    });
  }

  async #enumerateDevices(): Promise<void> {
    // Enumeration belongs to a stream and the latest devicechange request,
    // independent of the frame epochs used for zoom, torch and rotation.
    this.#enumerationAbort?.abort();
    if (
      document.visibilityState !== "visible" ||
      typeof navigator.mediaDevices.enumerateDevices !== "function"
    ) {
      this.#onDevices(EMPTY_DEVICES, this.#activeDeviceId);
      return;
    }
    const request = new AbortController();
    this.#enumerationAbort = request;
    try {
      const devices = await withCancellableTimeout(
        () => navigator.mediaDevices.enumerateDevices(),
        ENUMERATION_TIMEOUT_MS,
        request.signal,
      );
      if (request.signal.aborted) return;
      const seen = new Set<string>();
      const cameras = devices.filter((device) => {
        if (
          device.kind !== "videoinput" ||
          device.deviceId.length === 0 ||
          seen.has(device.deviceId)
        ) {
          return false;
        }
        seen.add(device.deviceId);
        return true;
      });
      this.#onDevices(Object.freeze(cameras), this.#activeDeviceId);
    } catch {
      if (!request.signal.aborted) {
        this.#onDevices(EMPTY_DEVICES, this.#activeDeviceId);
      }
    } finally {
      if (this.#enumerationAbort === request) this.#enumerationAbort = null;
    }
  }

  #installDeviceChange(): void {
    if (
      this.#deviceChangeInstalled ||
      typeof navigator.mediaDevices.addEventListener !== "function"
    ) {
      return;
    }
    this.#deviceChangeInstalled = true;
    navigator.mediaDevices.addEventListener("devicechange", this.#onDeviceChange);
  }

  #schedule(delay: number): void {
    // A cancelled presentation or resize can settle while a constraint
    // is still changing the track. Resume only after its settings settle.
    if (this.#stream === null || this.#suspended || this.#inFlight || this.#adjusting) {
      return;
    }
    if (this.#timer !== null) {
      window.clearTimeout(this.#timer);
    }
    this.#timer = window.setTimeout(() => {
      this.#timer = null;
      void this.#capture();
    }, Math.max(0, delay));
  }

  async #capture(): Promise<void> {
    if (this.#inFlight || this.#stream === null || this.#suspended || this.#startupAbort !== null) {
      return;
    }
    const started = performance.now();
    const epoch = this.#epoch;
    const track = this.#stream.getVideoTracks()[0];
    if (track === undefined || trackEnded(track)) {
      this.#cameraStopped();
      return;
    }
    if (this.#decodeJob !== null) {
      // A decode abandoned by an earlier epoch still occupies the worker's
      // single in-flight slot. Submitting another job would trip its
      // single-flight guard and read as a stopped reader; skip this frame and
      // let the decoder's own job deadline bound the wait.
      this.#schedule(FRAME_INTERVAL_MS);
      return;
    }

    let context: CanvasRenderingContext2D | null = null;
    let bitmap: ImageBitmap | null = null;
    let submitted: Promise<CameraDecodeResponse<Result>> | null = null;
    let dispatch: CameraDispatch<Result> | null = null;
    const frameAbort = new AbortController();
    this.#frameAbort = frameAbort;
    this.#inFlight = true;
    try {
      // Worker startup (a first visit downloads and compiles the WASM reader)
      // is governed by the decoder's own startup deadline. Await it before
      // arming the per-frame deadline so a slow start is not misread as a
      // stopped reader; readiness failure still lands in the catch below.
      await this.#decoder.ready();
      if (this.#isStale(epoch)) return;
      // Wait after reader startup so the presentation we observe is the
      // one drawn below. A frozen preview is a camera failure, not a reason
      // to keep reading the same bitmap or restart a healthy worker.
      let presented: number;
      this.#awaitingPresentation = true;
      try {
        presented = await withCancellableTimeout(
          (signal) => nextPresentation(this.#video, track, this.#presentedFrames, FRAME_INTERVAL_MS, signal),
          PRESENTATION_TIMEOUT_MS,
          frameAbort.signal,
        );
      } catch {
        if (!this.#isStale(epoch)) this.#cameraStopped();
        return;
      } finally {
        this.#awaitingPresentation = false;
      }
      if (this.#isStale(epoch)) return;
      this.#presentedFrames = presented;
      const inputWidth = this.#video.videoWidth;
      const inputHeight = this.#video.videoHeight;
      if (
        inputWidth > MAX_INPUT_AXIS ||
        inputHeight > MAX_INPUT_AXIS ||
        inputWidth * inputHeight > MAX_INPUT_PIXELS
      ) {
        this.#advanceEpoch();
        this.#teardownStream();
        this.#onProblem("camera-could-not-start");
        return;
      }
      const scale = Math.min(1, MAX_CAPTURE_AXIS / Math.max(inputWidth, inputHeight));
      const width = Math.max(1, Math.floor(inputWidth * scale));
      const height = Math.max(1, Math.floor(inputHeight * scale));
      this.#captureCanvas.width = width;
      this.#captureCanvas.height = height;
      context = this.#captureCanvas.getContext("2d", { alpha: false });
      if (context === null) throw new DOMException("Canvas unavailable", "NotSupportedError");
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(this.#video, 0, 0, width, height);
      // createImageBitmap has no abort support; bound the wait so a stalled
      // capture fails like a stuck decode instead of freezing the scan loop
      // with the camera live, and close a bitmap delivered after the deadline.
      bitmap = await withCancellableTimeout(
        () => createImageBitmap(this.#captureCanvas),
        ATTEMPT_TIMEOUT_MS,
        frameAbort.signal,
        (captured) => captured.close(),
      );
      context.clearRect(0, 0, width, height);
      const ownedBitmap = bitmap;
      const response = await withCancellableTimeout(
        () => {
          const decoding = this.#decoder.decodeCameraFrame(ownedBitmap, { epoch, width, height });
          submitted = decoding;
          this.#decodeJob = decoding;
          bitmap = null;
          return decoding;
        },
        ATTEMPT_TIMEOUT_MS,
        frameAbort.signal,
      );
      if (this.#decodeJob === submitted) {
        this.#decodeJob = null;
      }
      if (epoch !== this.#epoch || response.epoch !== epoch) {
        return;
      }
      if (trackEnded(track)) {
        this.#cameraStopped();
        return;
      }
      if (track.muted) {
        this.#pendingFrame = null;
        return;
      }
      dispatch = this.#handleResponse(response);
    } catch {
      bitmap?.close();
      this.#pendingFrame = null;
      if (submitted !== null) {
        // The worker may still hold this job even though the frame settled;
        // wait for its slot to free without accepting the stale result.
        this.#reapAbandonedDecode(submitted);
      }
      if (epoch === this.#epoch) {
        this.#advanceEpoch();
        this.#decodeJob = null;
        try {
          this.#decoder.restart();
        } catch {
          this.#teardownStream();
        }
        this.#onProblem("reader-stopped");
      }
    } finally {
      if (this.#frameAbort === frameAbort) {
        this.#frameAbort = null;
      }
      this.#inFlight = false;
      context?.clearRect(0, 0, this.#captureCanvas.width, this.#captureCanvas.height);
      if (this.#stream === null || this.#suspended) {
        this.#clearCanvas();
      } else {
        const elapsed = performance.now() - started;
        this.#schedule(Math.max(0, FRAME_INTERVAL_MS - elapsed));
      }
    }
    if (dispatch?.kind === "accepted") {
      this.#onAccepted(dispatch.value);
    } else if (dispatch?.kind === "overflow") {
      this.#onOverflow();
    }
  }

  #handleResponse(response: CameraDecodeResponse<Result>): CameraDispatch<Result> | null {
    if (response.kind === "empty") {
      this.#pendingFrame = null;
      return null;
    }
    if (response.kind === "overflow") {
      this.#pendingFrame = null;
      this.#advanceEpoch();
      this.#teardownStream();
      return { kind: "overflow" };
    }

    if (response.detections.length < 1 || response.detections.length > MAX_SELECTION_CODES) {
      this.#pendingFrame = null;
      return null;
    }

    const current: DetectionFrame = {
      width: response.width,
      height: response.height,
      detections: response.detections,
    };
    const previous = this.#pendingFrame;
    if (previous === null) {
      this.#pendingFrame = current;
      return null;
    }

    const match = matchConsecutiveFrames(previous, current);
    if (match.kind !== "accepted") {
      this.#pendingFrame = current;
      return null;
    }

    this.#pendingFrame = null;
    const acceptedEpoch = response.epoch;
    this.#advanceEpoch();
    this.#teardownStream();
    return {
      kind: "accepted",
      value: {
        kind: response.detections.length > 1 ? "selection" : "single",
        detections: response.detections,
        width: response.width,
        height: response.height,
        epoch: acceptedEpoch,
      },
    };
  }

  // A decode abandoned by an abort may settle long after its frame.
  // Only release the slot if another job has not taken its place.
  #reapAbandonedDecode(job: Promise<CameraDecodeResponse<Result>>): void {
    const release = (): void => {
      if (this.#decodeJob === job) {
        this.#decodeJob = null;
      }
    };
    void job.then(release, release);
  }

  #advanceEpoch(): number {
    this.#epoch += 1;
    this.#pendingFrame = null;
    const abort = new DOMException("Camera operation superseded", "AbortError");
    this.#startupAbort?.abort(abort);
    this.#startupAbort = null;
    this.#frameAbort?.abort(abort);
    this.#frameAbort = null;
    if (this.#timer !== null) {
      window.clearTimeout(this.#timer);
      this.#timer = null;
    }
    return this.#epoch;
  }

  #cameraStopped(): void {
    this.#advanceEpoch();
    this.#teardownStream();
    this.#onProblem("camera-stopped");
  }

  #teardownStream(): void {
    this.#streamAbort?.abort();
    this.#streamAbort = null;
    this.#enumerationAbort?.abort();
    this.#enumerationAbort = null;
    this.#adjusting = false;
    this.#zoomTarget = null;
    this.#zoomTask = null;
    if (this.#deviceChangeInstalled) {
      if (typeof navigator.mediaDevices.removeEventListener === "function") {
        navigator.mediaDevices.removeEventListener("devicechange", this.#onDeviceChange);
      }
      this.#deviceChangeInstalled = false;
    }
    stopStream(this.#stream);
    this.#stream = null;
    // A mute, resize or constraint change invalidates the match, but the
    // same frame can still be on screen. Only a new stream restarts its count.
    this.#presentedFrames = 0;
    this.#activeDeviceId = null;
    this.#video.pause();
    this.#video.srcObject = null;
    this.#torch = false;
    this.#lastZoom = null;
    this.#onCapabilities({
      zoom: null,
      zoomValue: null,
      torch: false,
      torchEnabled: false,
    });
    this.#clearCanvas();
  }

  readonly #onDeviceChange = (): void => {
    if (document.visibilityState !== "visible" || this.#stream === null || this.#suspended) {
      return;
    }
    this.#invalidateObservations();
    void this.#enumerateDevices();
  };

  #clearCanvas(): void {
    this.#captureCanvas.width = 0;
    this.#captureCanvas.height = 0;
  }
}
