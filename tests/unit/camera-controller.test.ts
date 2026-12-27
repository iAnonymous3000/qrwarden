import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import {
  CameraController,
  type CameraDecodeResponse,
  type CameraFrameDecoder,
} from "../../src/camera/controller";

interface BitmapDouble {
  readonly width: number;
  readonly height: number;
  readonly close: Mock<() => void>;
}

class CanvasDouble {
  width = 0;
  height = 0;
  readonly context = {
    clearRect: vi.fn(),
    drawImage: vi.fn(),
    imageSmoothingEnabled: false,
    imageSmoothingQuality: "low",
  };
  readonly setAttribute = vi.fn();

  getContext(): CanvasRenderingContext2D {
    return this.context as unknown as CanvasRenderingContext2D;
  }
}

class VideoDouble extends EventTarget {
  videoWidth = 640;
  videoHeight = 480;
  muted = false;
  playsInline = false;
  srcObject: MediaProvider | null = null;
  readonly play = vi.fn(async () => undefined);
  readonly pause = vi.fn();
  readonly #listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  override addEventListener(
    type: string,
    callback: EventListenerOrEventListenerObject | null,
    options?: AddEventListenerOptions | boolean,
  ): void {
    super.addEventListener(type, callback, options);
    if (callback !== null) {
      const listeners = this.#listeners.get(type) ?? new Set();
      listeners.add(callback);
      this.#listeners.set(type, listeners);
    }
  }

  override removeEventListener(
    type: string,
    callback: EventListenerOrEventListenerObject | null,
    options?: EventListenerOptions | boolean,
  ): void {
    super.removeEventListener(type, callback, options);
    if (callback !== null) {
      this.#listeners.get(type)?.delete(callback);
    }
  }

  listenerCount(type: string): number {
    return this.#listeners.get(type)?.size ?? 0;
  }
}

class TrackDouble extends EventTarget {
  readonly stop = vi.fn();
  readonly settings: {
    deviceId: string;
    torch: boolean;
    zoom: number;
  };
  readonly capabilities = {
    torch: true,
    zoom: { min: 1, max: 4, step: 0.5 },
  };
  readonly getSettings = vi.fn(() => ({ ...this.settings }));
  readonly getCapabilities = vi.fn(() => ({ ...this.capabilities }));
  readonly applyConstraints = vi.fn(async (constraints: MediaTrackConstraints) => {
    const advanced = constraints.advanced?.[0] as
      | { readonly torch?: boolean; readonly zoom?: number }
      | undefined;
    if (advanced?.torch !== undefined) this.settings.torch = advanced.torch;
    if (advanced?.zoom !== undefined) this.settings.zoom = advanced.zoom;
  });

  constructor(deviceId = "front") {
    super();
    this.settings = { deviceId, torch: false, zoom: 1 };
  }
}

class MediaDevicesDouble extends EventTarget {
  readonly getUserMedia = vi.fn<
    (constraints: MediaStreamConstraints) => Promise<MediaStream>
  >();
  readonly enumerateDevices = vi.fn<() => Promise<MediaDeviceInfo[]>>();
}

function streamFor(track: TrackDouble): MediaStream {
  return {
    getTracks: vi.fn(() => [track as unknown as MediaStreamTrack]),
    getVideoTracks: vi.fn(() => [track as unknown as MediaStreamTrack]),
  } as unknown as MediaStream;
}

function mediaDevice(
  deviceId: string,
  kind: MediaDeviceKind = "videoinput",
): MediaDeviceInfo {
  return {
    deviceId,
    groupId: "group",
    kind,
    label: deviceId,
    toJSON: () => ({ deviceId, kind }),
  };
}

function bitmapDouble(): BitmapDouble {
  return {
    width: 1,
    height: 1,
    close: vi.fn<() => void>(),
  };
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

interface Harness {
  readonly controller: CameraController<string>;
  readonly video: VideoDouble;
  readonly track: TrackDouble;
  readonly stream: MediaStream;
  readonly mediaDevices: MediaDevicesDouble;
  readonly canvases: CanvasDouble[];
  readonly bitmaps: BitmapDouble[];
  readonly createBitmap: ReturnType<typeof vi.fn>;
  readonly decoder: {
    readonly ready: ReturnType<typeof vi.fn>;
    readonly decodeCameraFrame: ReturnType<typeof vi.fn>;
    readonly restart: ReturnType<typeof vi.fn>;
    readonly terminate: ReturnType<typeof vi.fn>;
  };
  readonly onAccepted: ReturnType<typeof vi.fn>;
  readonly onOverflow: ReturnType<typeof vi.fn>;
  readonly onProblem: ReturnType<typeof vi.fn>;
  readonly onDevices: ReturnType<typeof vi.fn>;
  readonly onCapabilities: ReturnType<typeof vi.fn>;
  readonly addDeviceListener: ReturnType<typeof vi.spyOn>;
  readonly removeDeviceListener: ReturnType<typeof vi.spyOn>;
}

function createHarness(): Harness {
  const video = new VideoDouble();
  const track = new TrackDouble();
  const stream = streamFor(track);
  const mediaDevices = new MediaDevicesDouble();
  const cameras = [
    mediaDevice("front"),
    mediaDevice("front"),
    mediaDevice(""),
    mediaDevice("microphone", "audioinput"),
    mediaDevice("rear"),
  ];
  mediaDevices.getUserMedia.mockResolvedValue(stream);
  mediaDevices.enumerateDevices.mockResolvedValue(cameras);
  const addDeviceListener = vi.spyOn(mediaDevices, "addEventListener");
  const removeDeviceListener = vi.spyOn(mediaDevices, "removeEventListener");

  const canvases: CanvasDouble[] = [];
  const documentDouble = {
    visibilityState: "visible",
    createElement: vi.fn((tagName: string) => {
      if (tagName !== "canvas") throw new Error(`Unexpected element ${tagName}`);
      const canvas = new CanvasDouble();
      canvases.push(canvas);
      return canvas;
    }),
  };
  const windowDouble = {
    isSecureContext: true,
    setTimeout: (handler: TimerHandler, milliseconds?: number): number =>
      globalThis.setTimeout(handler as () => void, milliseconds) as unknown as number,
    clearTimeout: (handle: number): void => globalThis.clearTimeout(handle),
  };
  const bitmaps: BitmapDouble[] = [];
  const createBitmap = vi.fn(async () => {
    const bitmap = bitmapDouble();
    bitmaps.push(bitmap);
    return bitmap;
  });
  vi.stubGlobal("document", documentDouble);
  vi.stubGlobal("window", windowDouble);
  vi.stubGlobal("navigator", { mediaDevices });
  vi.stubGlobal("createImageBitmap", createBitmap);

  const decoder = {
    ready: vi.fn(async () => undefined),
    decodeCameraFrame: vi.fn(
      async (
        bitmap: ImageBitmap,
        request: { readonly epoch: number; readonly width: number; readonly height: number },
      ): Promise<CameraDecodeResponse<string>> => {
        bitmap.close();
        return { kind: "empty", ...request };
      },
    ),
    restart: vi.fn(),
    terminate: vi.fn(),
  };
  const onAccepted = vi.fn();
  const onOverflow = vi.fn();
  const onProblem = vi.fn();
  const onDevices = vi.fn();
  const onCapabilities = vi.fn();
  const controller = new CameraController<string>({
    video: video as unknown as HTMLVideoElement,
    decoder: decoder as unknown as CameraFrameDecoder<string>,
    onAccepted,
    onOverflow,
    onProblem,
    onDevices,
    onCapabilities,
  });

  return {
    controller,
    video,
    track,
    stream,
    mediaDevices,
    canvases,
    bitmaps,
    createBitmap,
    decoder,
    onAccepted,
    onOverflow,
    onProblem,
    onDevices,
    onCapabilities,
    addDeviceListener,
    removeDeviceListener,
  };
}

function expectNoMetadataListeners(video: VideoDouble): void {
  expect(video.listenerCount("loadedmetadata")).toBe(0);
  expect(video.listenerCount("resize")).toBe(0);
  expect(video.listenerCount("error")).toBe(0);
}

async function beginMetadataWait(harness: Harness): Promise<{ readonly starting: Promise<void> }> {
  harness.video.videoWidth = 0;
  harness.video.videoHeight = 0;
  const starting = harness.controller.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(harness.video.listenerCount("loadedmetadata")).toBe(1);
  expect(harness.video.listenerCount("resize")).toBe(1);
  expect(harness.video.listenerCount("error")).toBe(1);
  expect(vi.getTimerCount()).toBe(1);
  return { starting };
}

async function beginSlowDecode(harness: Harness): Promise<{
  readonly resolveDecode: (response: CameraDecodeResponse<string>) => void;
  readonly epoch: number;
}> {
  const decode = deferred<CameraDecodeResponse<string>>();
  let pending = false;
  const settle = (): void => {
    pending = false;
  };
  void decode.promise.then(settle, settle);
  harness.decoder.decodeCameraFrame.mockImplementation(
    async (
      bitmap: ImageBitmap,
      request: { readonly epoch: number; readonly width: number; readonly height: number },
    ): Promise<CameraDecodeResponse<string>> => {
      // Mirror DecoderWorkerClient's single-flight guard: a busy worker
      // rejects a second job instead of queueing it.
      if (pending) {
        bitmap.close();
        throw new Error("Only one decoder request may be in flight");
      }
      if (harness.decoder.decodeCameraFrame.mock.calls.length === 1) {
        pending = true;
        return decode.promise;
      }
      bitmap.close();
      return { kind: "empty", ...request };
    },
  );
  await harness.controller.start();
  const epoch = harness.controller.epoch;
  await vi.advanceTimersToNextTimerAsync();
  expect(harness.decoder.decodeCameraFrame).toHaveBeenCalledOnce();
  return { resolveDecode: decode.resolve, epoch };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("CameraController lifecycle", () => {
  it("starts with exact constraints, probes capture, publishes bounded devices, and tears down", async () => {
    const harness = createHarness();

    await harness.controller.start();

    expect(harness.mediaDevices.getUserMedia).toHaveBeenCalledExactlyOnceWith({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    });
    expect(harness.controller.active).toBe(true);
    expect(harness.controller.epoch).toBe(1);
    expect(harness.video.srcObject).toBe(harness.stream);
    expect(harness.video.muted).toBe(true);
    expect(harness.video.playsInline).toBe(true);
    expect(harness.video.play).toHaveBeenCalledOnce();
    expect(harness.bitmaps[0]?.close).toHaveBeenCalledOnce();
    expect(harness.canvases[1]).toMatchObject({ width: 0, height: 0 });
    expect(harness.onCapabilities).toHaveBeenCalledWith({
      zoom: { min: 1, max: 4, step: 0.5 },
      zoomValue: 1,
      torch: true,
      torchEnabled: false,
    });
    expect(harness.onDevices).toHaveBeenNthCalledWith(1, [], "front");
    expect(harness.onDevices).toHaveBeenNthCalledWith(
      2,
      [
        expect.objectContaining({ deviceId: "front" }),
        expect.objectContaining({ deviceId: "rear" }),
      ],
      "front",
    );
    expect(harness.addDeviceListener).toHaveBeenCalledWith(
      "devicechange",
      expect.any(Function),
    );

    harness.controller.cancel();

    expect(harness.decoder.terminate).toHaveBeenCalledOnce();
    expect(harness.track.stop).toHaveBeenCalledOnce();
    expect(harness.video.pause).toHaveBeenCalledOnce();
    expect(harness.video.srcObject).toBeNull();
    expect(harness.controller.active).toBe(false);
    expect(harness.removeDeviceListener).toHaveBeenCalledWith(
      "devicechange",
      expect.any(Function),
    );
    expect(harness.onCapabilities).toHaveBeenLastCalledWith({
      zoom: null,
      zoomValue: null,
      torch: false,
      torchEnabled: false,
    });
    expect(harness.canvases[0]).toMatchObject({ width: 0, height: 0 });
  });

  it("starts without optional track capability APIs", async () => {
    const harness = createHarness();
    Object.defineProperties(harness.track, {
      getCapabilities: { configurable: true, value: undefined },
      getSettings: { configurable: true, value: undefined },
    });

    await harness.controller.start();

    expect(harness.controller.active).toBe(true);
    expect(harness.onProblem).not.toHaveBeenCalled();
    expect(harness.onCapabilities).toHaveBeenCalledWith({
      zoom: null,
      zoomValue: null,
      torch: false,
      torchEnabled: false,
    });

    harness.controller.cancel();
    expect(harness.track.stop).toHaveBeenCalledOnce();
  });

  it("starts when device-change events are unavailable", async () => {
    const harness = createHarness();
    Object.defineProperties(harness.mediaDevices, {
      addEventListener: { configurable: true, value: undefined },
      removeEventListener: { configurable: true, value: undefined },
    });

    await harness.controller.start();

    expect(harness.controller.active).toBe(true);
    expect(harness.onProblem).not.toHaveBeenCalled();
    harness.controller.cancel();
    expect(harness.track.stop).toHaveBeenCalledOnce();
  });

  it.each([
    ["NotAllowedError", "camera-access-needed"],
    ["SecurityError", "camera-access-needed"],
    ["NotFoundError", "no-camera"],
    ["NotReadableError", "camera-could-not-start"],
  ])("maps %s start failures to %s", async (name, expected) => {
    const harness = createHarness();
    harness.mediaDevices.getUserMedia.mockRejectedValueOnce(new DOMException("failed", name));

    await harness.controller.start();

    expect(harness.controller.active).toBe(false);
    expect(harness.onProblem).toHaveBeenCalledExactlyOnceWith(expected);
    expect(harness.decoder.terminate).not.toHaveBeenCalled();
  });

  it("fails closed before permission when camera APIs are unavailable", async () => {
    const harness = createHarness();
    vi.stubGlobal("window", {
      isSecureContext: false,
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    });

    await harness.controller.start();

    expect(harness.onProblem).toHaveBeenCalledExactlyOnceWith("camera-unavailable");
    expect(harness.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });

  it("settles cancellation before a late permission result and stops the late stream", async () => {
    const harness = createHarness();
    const lateTrack = new TrackDouble("late");
    const lateStream = streamFor(lateTrack);
    const permission = deferred<MediaStream>();
    harness.mediaDevices.getUserMedia.mockReturnValueOnce(permission.promise);

    const starting = harness.controller.start();
    harness.controller.cancel();
    await starting;

    expect(lateTrack.stop).not.toHaveBeenCalled();
    expect(harness.controller.active).toBe(false);
    expect(harness.onProblem).not.toHaveBeenCalled();
    expect(harness.decoder.terminate).toHaveBeenCalledOnce();

    permission.resolve(lateStream);
    await Promise.resolve();
    await Promise.resolve();
    expect(lateTrack.stop).toHaveBeenCalledOnce();
  });

  it("bounds a camera request that never settles and stops a late stream", async () => {
    vi.useFakeTimers();
    const harness = createHarness();
    const permission = deferred<MediaStream>();
    const lateTrack = new TrackDouble("late-after-timeout");
    harness.mediaDevices.getUserMedia.mockReturnValueOnce(permission.promise);

    const starting = harness.controller.start();
    await vi.advanceTimersByTimeAsync(30_000);
    await starting;

    expect(harness.controller.active).toBe(false);
    expect(harness.onProblem).toHaveBeenCalledExactlyOnceWith(
      "camera-could-not-start",
    );

    permission.resolve(streamFor(lateTrack));
    await Promise.resolve();
    expect(lateTrack.stop).toHaveBeenCalledOnce();
  });

  it("keeps camera startup alive when the viewport changes before metadata is ready", async () => {
    const harness = createHarness();
    const { starting } = await beginMetadataWait(harness);
    const startupEpoch = harness.controller.epoch;

    harness.controller.orientationChanged();

    expect(harness.controller.epoch).toBe(startupEpoch);
    harness.video.videoWidth = 480;
    harness.video.videoHeight = 640;
    harness.video.dispatchEvent(new Event("resize"));
    await starting;

    expect(harness.controller.active).toBe(true);
    expect(harness.video.srcObject).toBe(harness.stream);
    expect(harness.onProblem).not.toHaveBeenCalled();
    harness.controller.cancel();
  });

  it("does not publish stale startup state when cancelled during the capture probe", async () => {
    const harness = createHarness();
    const probe = deferred<BitmapDouble>();
    harness.createBitmap.mockReset().mockReturnValueOnce(probe.promise);

    const starting = harness.controller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.createBitmap).toHaveBeenCalledOnce();
    const startupEpoch = harness.controller.epoch;

    harness.controller.orientationChanged();
    expect(harness.controller.epoch).toBe(startupEpoch);
    harness.controller.cancel();
    harness.onCapabilities.mockClear();
    harness.addDeviceListener.mockClear();

    const bitmap = bitmapDouble();
    probe.resolve(bitmap);
    await starting;

    expect(bitmap.close).toHaveBeenCalledOnce();
    expect(harness.controller.active).toBe(false);
    expect(harness.onCapabilities).not.toHaveBeenCalled();
    expect(harness.onDevices).not.toHaveBeenCalled();
    expect(harness.addDeviceListener).not.toHaveBeenCalled();
    expect(harness.onProblem).not.toHaveBeenCalled();
  });

  it("starts decoding without waiting for slow device enumeration", async () => {
    const harness = createHarness();
    const enumeration = deferred<MediaDeviceInfo[]>();
    harness.mediaDevices.enumerateDevices.mockReset().mockReturnValueOnce(enumeration.promise);

    await harness.controller.start();

    expect(harness.controller.active).toBe(true);
    expect(harness.mediaDevices.enumerateDevices).toHaveBeenCalledOnce();
    expect(harness.addDeviceListener).toHaveBeenCalledWith(
      "devicechange",
      expect.any(Function),
    );
    expect(vi.getTimerCount()).toBe(1);
    expect(harness.onDevices).toHaveBeenCalledExactlyOnceWith([], "front");

    harness.controller.cancel();
    expect(harness.removeDeviceListener).toHaveBeenCalledWith(
      "devicechange",
      expect.any(Function),
    );
    enumeration.resolve([]);
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.onDevices).toHaveBeenCalledExactlyOnceWith([], "front");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("hides stale choices and publishes the active camera before switched enumeration", async () => {
    const harness = createHarness();
    await harness.controller.start();
    harness.onDevices.mockClear();

    const rearTrack = new TrackDouble("rear");
    const rearStream = streamFor(rearTrack);
    const enumeration = deferred<MediaDeviceInfo[]>();
    harness.mediaDevices.getUserMedia.mockResolvedValueOnce(rearStream);
    harness.mediaDevices.enumerateDevices.mockReset().mockReturnValueOnce(enumeration.promise);

    await harness.controller.switchDevice("rear");

    expect(harness.video.srcObject).toBe(rearStream);
    expect(harness.onDevices).toHaveBeenCalledExactlyOnceWith([], "rear");

    enumeration.resolve([mediaDevice("front"), mediaDevice("rear")]);
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.onDevices).toHaveBeenLastCalledWith(
      [
        expect.objectContaining({ deviceId: "front" }),
        expect.objectContaining({ deviceId: "rear" }),
      ],
      "rear",
    );
    harness.controller.cancel();
  });

  it("removes work once on suspension and reports only a hidden suspension", async () => {
    const harness = createHarness();
    await harness.controller.start();

    harness.controller.suspend(false);
    harness.controller.suspend(true);

    expect(harness.decoder.terminate).toHaveBeenCalledOnce();
    expect(harness.track.stop).toHaveBeenCalledOnce();
    expect(harness.onProblem).not.toHaveBeenCalled();
    expect(harness.controller.active).toBe(false);
  });

  it("reports a hidden suspension as camera-paused after releasing the camera", async () => {
    const harness = createHarness();
    await harness.controller.start();

    harness.controller.suspend(true);

    expect(harness.decoder.terminate).toHaveBeenCalledOnce();
    expect(harness.track.stop).toHaveBeenCalledOnce();
    expect(harness.controller.active).toBe(false);
    expect(harness.onProblem).toHaveBeenCalledExactlyOnceWith("camera-paused");
  });

  it("tears down and reports when the active video track ends", async () => {
    const harness = createHarness();
    await harness.controller.start();
    const epoch = harness.controller.epoch;

    harness.track.dispatchEvent(new Event("ended"));

    expect(harness.controller.epoch).toBe(epoch + 1);
    expect(harness.controller.active).toBe(false);
    expect(harness.track.stop).toHaveBeenCalledOnce();
    expect(harness.onProblem).toHaveBeenCalledExactlyOnceWith("camera-stopped");
    expect(harness.removeDeviceListener).toHaveBeenCalledWith(
      "devicechange",
      expect.any(Function),
    );
  });

  it("re-enumerates visible device changes and ignores them after teardown", async () => {
    const harness = createHarness();
    await harness.controller.start();
    const epoch = harness.controller.epoch;

    harness.mediaDevices.dispatchEvent(new Event("devicechange"));
    await Promise.resolve();

    expect(harness.controller.epoch).toBe(epoch + 1);
    expect(harness.mediaDevices.enumerateDevices).toHaveBeenCalledTimes(2);

    harness.controller.cancel();
    harness.mediaDevices.dispatchEvent(new Event("devicechange"));
    await Promise.resolve();
    expect(harness.mediaDevices.enumerateDevices).toHaveBeenCalledTimes(2);
  });
});

describe("CameraController timeout and constraints", () => {
  it.each(["resolved", "rejected"] as const)(
    "clears a frame deadline after a %s decode",
    async (outcome) => {
      const harness = createHarness();
      await harness.controller.start();
      if (outcome === "rejected") {
        harness.decoder.decodeCameraFrame.mockRejectedValueOnce(new Error("decode failed"));
      }

      await vi.advanceTimersToNextTimerAsync();

      expect(harness.decoder.decodeCameraFrame).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(1);
      harness.controller.cancel();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("cancels an in-flight frame deadline during teardown", async () => {
    const harness = createHarness();
    await harness.controller.start();
    harness.decoder.decodeCameraFrame.mockImplementationOnce(() => new Promise(() => undefined));

    await vi.advanceTimersToNextTimerAsync();
    expect(harness.decoder.decodeCameraFrame).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(1);

    harness.controller.cancel();
    await vi.advanceTimersByTimeAsync(0);

    expect(vi.getTimerCount()).toBe(0);
    expect(harness.decoder.restart).not.toHaveBeenCalled();
    expect(harness.onProblem).not.toHaveBeenCalled();
  });

  it("cleans metadata listeners and its deadline after metadata succeeds", async () => {
    const harness = createHarness();
    const { starting } = await beginMetadataWait(harness);

    harness.video.videoWidth = 640;
    harness.video.videoHeight = 480;
    harness.video.dispatchEvent(new Event("loadedmetadata"));
    await starting;

    expectNoMetadataListeners(harness.video);
    expect(vi.getTimerCount()).toBe(1);
    harness.controller.cancel();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cleans metadata listeners and its deadline after a metadata error", async () => {
    const harness = createHarness();
    const { starting } = await beginMetadataWait(harness);

    harness.video.dispatchEvent(new Event("error"));
    await starting;

    expectNoMetadataListeners(harness.video);
    expect(vi.getTimerCount()).toBe(0);
    expect(harness.onProblem).toHaveBeenCalledExactlyOnceWith("camera-could-not-start");
  });

  it("cleans metadata listeners when metadata times out", async () => {
    const harness = createHarness();
    const { starting } = await beginMetadataWait(harness);

    await vi.advanceTimersByTimeAsync(10_000);
    await starting;

    expectNoMetadataListeners(harness.video);
    expect(vi.getTimerCount()).toBe(0);
    expect(harness.onProblem).toHaveBeenCalledExactlyOnceWith("camera-could-not-start");
  });

  it("cleans metadata listeners and its deadline when startup is aborted", async () => {
    const harness = createHarness();
    const { starting } = await beginMetadataWait(harness);

    harness.controller.cancel();
    await starting;

    expectNoMetadataListeners(harness.video);
    expect(vi.getTimerCount()).toBe(0);
    expect(harness.onProblem).not.toHaveBeenCalled();
  });

  it("bounds a stuck frame, replaces the decoder, and clears confirmation state", async () => {
    const harness = createHarness();
    await harness.controller.start();
    harness.decoder.decodeCameraFrame.mockImplementationOnce(() => new Promise(() => undefined));
    const epoch = harness.controller.epoch;

    await vi.advanceTimersToNextTimerAsync();
    expect(harness.decoder.decodeCameraFrame).toHaveBeenCalledOnce();
    await vi.advanceTimersToNextTimerAsync();

    expect(harness.controller.epoch).toBe(epoch + 1);
    expect(harness.decoder.restart).toHaveBeenCalledOnce();
    expect(harness.onProblem).toHaveBeenCalledExactlyOnceWith("reader-stopped");
    expect(harness.onAccepted).not.toHaveBeenCalled();
    expect(harness.onOverflow).not.toHaveBeenCalled();

    harness.controller.cancel();
  });

  it("stops the camera when decoder replacement fails", async () => {
    const harness = createHarness();
    await harness.controller.start();
    harness.decoder.decodeCameraFrame.mockRejectedValueOnce(new Error("decode failed"));
    harness.decoder.restart.mockImplementationOnce(() => {
      throw new DOMException("Worker unavailable", "NotSupportedError");
    });

    await vi.advanceTimersToNextTimerAsync();

    expect(harness.decoder.restart).toHaveBeenCalledOnce();
    expect(harness.controller.active).toBe(false);
    expect(harness.track.stop).toHaveBeenCalledOnce();
    expect(harness.onProblem).toHaveBeenCalledExactlyOnceWith("reader-stopped");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not restart the reader when an overflow observer throws", async () => {
    const harness = createHarness();
    const failure = new Error("overflow observer failed");
    const rejections: unknown[] = [];
    const capture = (reason: unknown): void => {
      rejections.push(reason);
    };
    const previous = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", capture);
    try {
      harness.onOverflow.mockImplementationOnce(() => {
        throw failure;
      });
      harness.decoder.decodeCameraFrame.mockImplementationOnce(
        async (bitmap: ImageBitmap, request: { readonly epoch: number; readonly width: number; readonly height: number }) => {
          bitmap.close();
          return { kind: "overflow", ...request };
        },
      );
      await harness.controller.start();

      await vi.advanceTimersToNextTimerAsync();
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(rejections).toEqual([failure]);
      expect(harness.onOverflow).toHaveBeenCalledOnce();
      expect(harness.decoder.restart).not.toHaveBeenCalled();
      expect(harness.onProblem).not.toHaveBeenCalled();
      expect(harness.controller.active).toBe(false);
    } finally {
      process.off("unhandledRejection", capture);
      for (const listener of previous) {
        process.on("unhandledRejection", listener);
      }
    }
  });

  it("waits beyond the frame deadline for a decoder that is not ready yet", async () => {
    const harness = createHarness();
    const readiness = deferred<void>();
    harness.decoder.ready.mockReturnValue(readiness.promise);
    await harness.controller.start();

    await vi.advanceTimersToNextTimerAsync();
    expect(harness.decoder.ready).toHaveBeenCalledOnce();
    expect(harness.decoder.decodeCameraFrame).not.toHaveBeenCalled();
    // No attempt deadline may run while readiness is pending; the decoder's
    // own startup budget bounds this wait.
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(harness.decoder.restart).not.toHaveBeenCalled();
    expect(harness.onProblem).not.toHaveBeenCalled();
    expect(harness.decoder.decodeCameraFrame).not.toHaveBeenCalled();

    readiness.resolve();
    await vi.advanceTimersByTimeAsync(0);

    expect(harness.decoder.decodeCameraFrame).toHaveBeenCalled();
    expect(harness.decoder.restart).not.toHaveBeenCalled();
    expect(harness.onProblem).not.toHaveBeenCalled();
    harness.controller.cancel();
  });

  it("replaces the decoder and reports when readiness ultimately fails", async () => {
    const harness = createHarness();
    harness.decoder.ready.mockRejectedValueOnce(new Error("took-too-long"));
    await harness.controller.start();
    const epoch = harness.controller.epoch;

    await vi.advanceTimersToNextTimerAsync();

    expect(harness.decoder.decodeCameraFrame).not.toHaveBeenCalled();
    expect(harness.controller.epoch).toBe(epoch + 1);
    expect(harness.decoder.restart).toHaveBeenCalledOnce();
    expect(harness.onProblem).toHaveBeenCalledExactlyOnceWith("reader-stopped");
    harness.controller.cancel();
  });

  it("reports nothing when the camera is cancelled while awaiting readiness", async () => {
    const harness = createHarness();
    const readiness = deferred<void>();
    harness.decoder.ready.mockReturnValue(readiness.promise);
    await harness.controller.start();

    await vi.advanceTimersToNextTimerAsync();
    expect(harness.decoder.decodeCameraFrame).not.toHaveBeenCalled();

    harness.controller.cancel();
    readiness.reject(new Error("cancelled"));
    await vi.advanceTimersByTimeAsync(0);

    expect(harness.decoder.restart).not.toHaveBeenCalled();
    expect(harness.onProblem).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds a conformance probe that never settles and stops the stream", async () => {
    const harness = createHarness();
    harness.createBitmap.mockReset().mockReturnValueOnce(new Promise(() => undefined));

    const starting = harness.controller.start();
    await vi.advanceTimersByTimeAsync(5_000);
    await starting;

    expect(harness.controller.active).toBe(false);
    expect(harness.track.stop).toHaveBeenCalledOnce();
    expect(harness.onProblem).toHaveBeenCalledExactlyOnceWith("camera-could-not-start");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds a frame whose bitmap creation never settles", async () => {
    const harness = createHarness();
    await harness.controller.start();
    harness.createBitmap.mockImplementationOnce(() => new Promise(() => undefined));
    const epoch = harness.controller.epoch;

    await vi.advanceTimersToNextTimerAsync();
    expect(harness.decoder.decodeCameraFrame).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);

    expect(harness.controller.epoch).toBe(epoch + 1);
    expect(harness.decoder.restart).toHaveBeenCalledOnce();
    expect(harness.onProblem).toHaveBeenCalledExactlyOnceWith("reader-stopped");
    harness.controller.cancel();
  });

  it("closes a frame bitmap delivered after the capture deadline", async () => {
    const harness = createHarness();
    await harness.controller.start();
    const late = deferred<BitmapDouble>();
    harness.createBitmap.mockReturnValueOnce(late.promise);

    await vi.advanceTimersToNextTimerAsync();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(harness.onProblem).toHaveBeenCalledExactlyOnceWith("reader-stopped");
    harness.controller.cancel();

    const bitmap = bitmapDouble();
    late.resolve(bitmap);
    await vi.advanceTimersByTimeAsync(0);

    expect(bitmap.close).toHaveBeenCalledOnce();
    expect(harness.decoder.decodeCameraFrame).not.toHaveBeenCalled();
  });

  it("rejects oversized live dimensions and stops the stream before decoding", async () => {
    const harness = createHarness();
    harness.video.videoWidth = 8_193;
    harness.video.videoHeight = 1;
    await harness.controller.start();

    await vi.advanceTimersToNextTimerAsync();

    expect(harness.decoder.decodeCameraFrame).not.toHaveBeenCalled();
    expect(harness.track.stop).toHaveBeenCalledOnce();
    expect(harness.controller.active).toBe(false);
    expect(harness.onProblem).toHaveBeenCalledExactlyOnceWith("camera-could-not-start");
  });

  it("applies torch and zoom, then preserves prior settings on constraint failure", async () => {
    const harness = createHarness();
    await harness.controller.start();

    await expect(harness.controller.setTorch(true)).resolves.toBe(true);
    expect(harness.track.applyConstraints).toHaveBeenLastCalledWith({
      advanced: [{ torch: true }],
    });
    await expect(harness.controller.setZoom(3)).resolves.toBe(3);
    expect(harness.track.applyConstraints).toHaveBeenLastCalledWith({
      advanced: [{ zoom: 3 }],
    });

    harness.track.applyConstraints.mockRejectedValueOnce(new Error("torch failed"));
    await expect(harness.controller.setTorch(false)).resolves.toBe(true);
    expect(harness.onProblem).toHaveBeenCalledWith("torch-unavailable");

    harness.track.applyConstraints.mockRejectedValueOnce(new Error("zoom failed"));
    await expect(harness.controller.setZoom(4)).resolves.toBe(3);
    expect(harness.onProblem).toHaveBeenCalledWith("zoom-unavailable");

    harness.controller.cancel();
  });

  it("reads back both controls if the device silently skips an advanced constraint", async () => {
    const harness = createHarness();
    await harness.controller.start();
    harness.track.applyConstraints.mockResolvedValueOnce(undefined);
    await expect(harness.controller.setTorch(true)).resolves.toBe(false);
    expect(harness.onProblem).toHaveBeenCalledWith("torch-unavailable");

    await harness.controller.setTorch(true);
    harness.track.applyConstraints.mockImplementationOnce(async () => {
      harness.track.settings.torch = false;
    });
    await expect(harness.controller.setZoom(3)).resolves.toBe(1);
    expect(harness.onProblem).toHaveBeenCalledWith("zoom-unavailable");
    expect(harness.onCapabilities).toHaveBeenLastCalledWith(expect.objectContaining({
      torchEnabled: false, zoomValue: 1,
    }));
    harness.controller.cancel();
  });

  it("refreshes from a late track change only while that same camera is active", async () => {
    const harness = createHarness();
    await harness.controller.start();
    const late = deferred<void>();
    harness.track.applyConstraints.mockImplementationOnce(() => late.promise);
    const task = harness.controller.setTorch(true);
    await vi.advanceTimersByTimeAsync(5_001);
    await expect(task).resolves.toBe(false);
    harness.track.settings.torch = true;
    late.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.onCapabilities).toHaveBeenLastCalledWith(expect.objectContaining({
      torchEnabled: true,
    }));

    const stopped = deferred<void>();
    harness.track.applyConstraints.mockImplementationOnce(() => stopped.promise);
    const zoom = harness.controller.setZoom(2);
    harness.controller.cancel();
    harness.onCapabilities.mockClear();
    stopped.resolve();
    await zoom;
    expect(harness.onCapabilities).not.toHaveBeenCalled();
  });

  it("keeps scanning when a constraint call never settles", async () => {
    // setTorch/setZoom advance the epoch first, which cancels the scan loop's
    // pending timer, and only reschedule it once applyConstraints returns. A
    // constraint that never settles — torch and zoom stall on real Android
    // hardware — would otherwise end scanning for the session: the preview
    // stays live while nothing is ever decoded again, with no error shown.
    vi.useFakeTimers();
    const harness = createHarness();
    await harness.controller.start();
    await vi.advanceTimersByTimeAsync(0);

    harness.track.applyConstraints.mockReturnValueOnce(new Promise<void>(() => undefined));
    const pending = harness.controller.setTorch(true);

    const before = harness.decoder.decodeCameraFrame.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(harness.decoder.decodeCameraFrame.mock.calls.length).toBe(before);

    // The deadline expires, the control is reported unavailable, and the loop
    // restarts rather than staying dead behind the unsettled call.
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(pending).resolves.toBe(false);
    expect(harness.onProblem).toHaveBeenCalledWith("torch-unavailable");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(harness.decoder.decodeCameraFrame.mock.calls.length).toBeGreaterThan(before);

    harness.controller.cancel();
    vi.useRealTimers();
  });

  it("recovers the previous device after a failed switch", async () => {
    const harness = createHarness();
    const recoveryTrack = new TrackDouble("front");
    const recoveryStream = streamFor(recoveryTrack);
    harness.mediaDevices.getUserMedia
      .mockReset()
      .mockResolvedValueOnce(harness.stream)
      .mockRejectedValueOnce(new DOMException("rear failed", "NotReadableError"))
      .mockResolvedValueOnce(recoveryStream);
    await harness.controller.start();

    await harness.controller.switchDevice("rear");

    expect(harness.mediaDevices.getUserMedia).toHaveBeenNthCalledWith(2, {
      audio: false,
      video: {
        deviceId: { exact: "rear" },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    });
    expect(harness.mediaDevices.getUserMedia).toHaveBeenNthCalledWith(3, {
      audio: false,
      video: {
        deviceId: { exact: "front" },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    });
    expect(harness.track.stop).toHaveBeenCalledOnce();
    expect(harness.controller.active).toBe(true);
    expect(harness.video.srcObject).toBe(recoveryStream);
    expect(harness.onProblem).toHaveBeenCalledExactlyOnceWith("camera-switch-unavailable");

    harness.controller.cancel();
    expect(recoveryTrack.stop).toHaveBeenCalledOnce();
  });

  it("keeps scanning when torch toggles during a slow decode", async () => {
    const harness = createHarness();
    const { resolveDecode, epoch } = await beginSlowDecode(harness);

    await expect(harness.controller.setTorch(true)).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(500);

    expect(harness.decoder.decodeCameraFrame).toHaveBeenCalledOnce();
    expect(harness.createBitmap).toHaveBeenCalledTimes(2);
    expect(harness.decoder.restart).not.toHaveBeenCalled();
    expect(harness.onProblem).not.toHaveBeenCalled();
    expect(harness.track.settings.torch).toBe(true);

    resolveDecode({ kind: "empty", epoch, width: 640, height: 480 });
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersToNextTimerAsync();

    expect(harness.decoder.decodeCameraFrame).toHaveBeenCalledTimes(2);
    expect(harness.onProblem).not.toHaveBeenCalled();
    harness.controller.cancel();
  });

  it("keeps scanning when zoom changes during a slow decode", async () => {
    const harness = createHarness();
    const { resolveDecode, epoch } = await beginSlowDecode(harness);

    await expect(harness.controller.setZoom(3)).resolves.toBe(3);
    await vi.advanceTimersByTimeAsync(500);

    expect(harness.decoder.decodeCameraFrame).toHaveBeenCalledOnce();
    expect(harness.decoder.restart).not.toHaveBeenCalled();
    expect(harness.onProblem).not.toHaveBeenCalled();
    expect(harness.track.settings.zoom).toBe(3);

    resolveDecode({ kind: "empty", epoch, width: 640, height: 480 });
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersToNextTimerAsync();

    expect(harness.decoder.decodeCameraFrame).toHaveBeenCalledTimes(2);
    expect(harness.onProblem).not.toHaveBeenCalled();
    harness.controller.cancel();
  });

  it("keeps scanning when the orientation changes during a slow decode", async () => {
    const harness = createHarness();
    const { resolveDecode, epoch } = await beginSlowDecode(harness);

    harness.controller.orientationChanged();
    await vi.advanceTimersByTimeAsync(500);

    expect(harness.decoder.decodeCameraFrame).toHaveBeenCalledOnce();
    expect(harness.decoder.restart).not.toHaveBeenCalled();
    expect(harness.onProblem).not.toHaveBeenCalled();

    resolveDecode({ kind: "empty", epoch, width: 640, height: 480 });
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersToNextTimerAsync();

    expect(harness.decoder.decodeCameraFrame).toHaveBeenCalledTimes(2);
    expect(harness.onProblem).not.toHaveBeenCalled();
    harness.controller.cancel();
  });

  it("ignores a late pair after rotation without blocking the next scan", async () => {
    const harness = createHarness();
    const { resolveDecode, epoch } = await beginSlowDecode(harness);

    harness.controller.orientationChanged();
    await vi.advanceTimersByTimeAsync(0);

    const detections = [100, 400].map((x, index) => ({
      originalIndex: index,
      result: String(index),
      fingerprint: {
        format: "QRCode", symbologyIdentifier: "]Q1", symbolVersion: 1, hasECI: false,
        bytesECI: { byteLength: 4, hex: `5d51313${index}` },
        rawBytes: { byteLength: 1, hex: `3${index}` },
        sequenceSize: -1, sequenceIndex: -1, sequenceId: "",
      },
      position: {
        topLeft: { x, y: 60 }, topRight: { x: x + 80, y: 60 },
        bottomLeft: { x, y: 140 }, bottomRight: { x: x + 80, y: 140 },
      },
    }));
    resolveDecode({ kind: "detections", epoch, width: 640, height: 480, detections });
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.onAccepted).not.toHaveBeenCalled();
    expect(harness.onProblem).not.toHaveBeenCalled();

    await vi.advanceTimersToNextTimerAsync();
    expect(harness.decoder.decodeCameraFrame).toHaveBeenCalledTimes(2);
    harness.controller.cancel();
  });

  it("completes a slow decode normally when nothing reconfigures the camera", async () => {
    const harness = createHarness();
    const { resolveDecode, epoch } = await beginSlowDecode(harness);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(harness.decoder.decodeCameraFrame).toHaveBeenCalledOnce();

    resolveDecode({ kind: "empty", epoch, width: 640, height: 480 });
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersToNextTimerAsync();

    expect(harness.decoder.decodeCameraFrame).toHaveBeenCalledTimes(2);
    expect(harness.decoder.restart).not.toHaveBeenCalled();
    expect(harness.onProblem).not.toHaveBeenCalled();
    harness.controller.cancel();
  });

  it("does not let an older device switch tear down the newest stream", async () => {
    const harness = createHarness();
    await harness.controller.start();

    const rearTrack = new TrackDouble("rear");
    const rearStream = streamFor(rearTrack);
    const wideTrack = new TrackDouble("wide");
    const wideStream = streamFor(wideTrack);
    const rearPermission = deferred<MediaStream>();
    const widePermission = deferred<MediaStream>();
    harness.mediaDevices.getUserMedia
      .mockReset()
      .mockReturnValueOnce(rearPermission.promise)
      .mockReturnValueOnce(widePermission.promise);

    const switchingRear = harness.controller.switchDevice("rear");
    const switchingWide = harness.controller.switchDevice("wide");
    widePermission.resolve(wideStream);
    await switchingWide;
    rearPermission.resolve(rearStream);
    await switchingRear;

    expect(harness.controller.active).toBe(true);
    expect(harness.video.srcObject).toBe(wideStream);
    expect(rearTrack.stop).toHaveBeenCalledOnce();
    expect(wideTrack.stop).not.toHaveBeenCalled();
    expect(harness.onProblem).not.toHaveBeenCalled();

    harness.controller.cancel();
    expect(wideTrack.stop).toHaveBeenCalledOnce();
  });
});
