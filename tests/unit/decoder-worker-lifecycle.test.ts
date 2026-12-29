import { describe, expect, it, vi } from "vitest";
import type {
  DecoderRequest,
  DecoderResponse,
  WorkerDecoderOutcome,
} from "../../src/decoder/workerProtocol";

const workerMocks = vi.hoisted(() => ({
  inspectImageHeader: vi.fn(),
  prepareZXingModule: vi.fn(),
  readBarcodes: vi.fn(),
  validateStaticImageStructure: vi.fn(),
  withCameraRaster: vi.fn(),
  withRasterizedFile: vi.fn(),
}));

vi.mock("zxing-wasm/reader", () => ({
  prepareZXingModule: workerMocks.prepareZXingModule,
  readBarcodes: workerMocks.readBarcodes,
}));
vi.mock("zxing-wasm/reader/zxing_reader.wasm?url", () => ({
  default: "/assets/zxing_reader.wasm",
}));
vi.mock("../../decoder-worker/imageHeaders", () => ({
  ImageHeaderError: class extends Error {
    readonly code = "invalid-image";
  },
  inspectImageHeader: workerMocks.inspectImageHeader,
  rasterSource: (source: Blob) => source,
  validateStaticImageStructure: workerMocks.validateStaticImageStructure,
}));
vi.mock("../../decoder-worker/raster", () => ({
  PASS_1_MAX_EDGE: 2_048,
  PASS_2_MAX_EDGE: 4_096,
  PASS_2_MAX_PIXELS: 16_777_216,
  RasterError: class extends Error {},
  withCameraRaster: workerMocks.withCameraRaster,
  withRasterizedFile: workerMocks.withRasterizedFile,
}));

type WorkerHandler = (event: { readonly data: DecoderRequest }) => void;

interface WorkerHarness {
  readonly messages: DecoderResponse[];
  dispatch(request: DecoderRequest): void;
}

const identity = "qrwarden-decoder:current";
async function loadWorker(name = identity): Promise<WorkerHarness> {
  vi.resetModules();
  workerMocks.prepareZXingModule.mockResolvedValue(undefined);
  workerMocks.inspectImageHeader.mockResolvedValue({});
  workerMocks.validateStaticImageStructure.mockResolvedValue({});

  const handlers = new Map<string, WorkerHandler>();
  const messages: DecoderResponse[] = [];
  vi.stubGlobal("__QRWARDEN_DECODER_ID__", identity);
  vi.stubGlobal("self", {
    name,
    location: { origin: "https://qrwarden.test" },
    addEventListener(type: string, handler: WorkerHandler): void {
      handlers.set(type, handler);
    },
    postMessage(message: DecoderResponse): void {
      messages.push(message);
    },
  });

  await import("../../decoder-worker/index");
  const messageHandler = handlers.get("message");
  expect(messageHandler !== undefined).toBe(name === identity);
  if (name === identity) expect(messages).toEqual([{ type: "ready", identity }]);
  return {
    messages,
    dispatch(request): void {
      messageHandler!({ data: request });
    },
  };
}

function fakeBitmap(): { readonly bitmap: ImageBitmap; readonly close: ReturnType<typeof vi.fn> } {
  const close = vi.fn();
  return {
    bitmap: { width: 1, height: 1, close } as unknown as ImageBitmap,
    close,
  };
}

function sampleCode(text: string) {
  const encoder = new TextEncoder();
  return {
    isValid: true, error: "", format: "QRCode", symbology: "QRCode",
    contentType: "Text", bytes: encoder.encode(text), bytesECI: encoder.encode("]Q1" + text), text,
    symbologyIdentifier: "]Q1", hasECI: false, extra: '{"Version":"2"}',
    sequenceSize: -1, sequenceIndex: -1, sequenceId: "",
    position: {
      topLeft: { x: 1, y: 1 }, topRight: { x: 60, y: 1 },
      bottomLeft: { x: 1, y: 60 }, bottomRight: { x: 60, y: 60 },
    },
  };
}

function mockImage({ width, height, opaque }: { width: number; height: number; opaque?: true }) {
  workerMocks.validateStaticImageStructure.mockResolvedValue({ width, height, opaque });
  workerMocks.withRasterizedFile.mockImplementation((
    _file, _header, _edge, _pixels, consume: (image: { width: number; height: number }) => Promise<unknown>,
  ) => consume({ width, height }));
}

describe("decoder worker request lifecycle", () => {
  it.each(["qrwarden-decoder", "qrwarden-decoder:old", ""])(
    "refuses a mismatched document (%s) before loading the reader or listening", async (name) => {
      const { messages } = await loadWorker(name);
      expect(messages).toEqual([{ type: "fatal", code: "reader-stopped" }]);
      expect(workerMocks.prepareZXingModule).not.toHaveBeenCalled();
    },
  );

  it.each([
    { name: "a full-size opaque file", width: 2048, opaque: true, redraw: false },
    { name: "an image that can have alpha", width: 640, opaque: false, redraw: true },
    { name: "a large image that can have alpha", width: 4096, opaque: false, redraw: true },
    { name: "a large opaque file", width: 2049, opaque: true, redraw: true },
  ])("uses at most two reads on a miss for $name", async ({ width, opaque, redraw }) => {
    const harness = await loadWorker();
    const original = {
      width: Math.min(width, opaque ? 2048 : 4096), height: 400,
      data: new Uint8ClampedArray([64, 64, 64, 255, 80, 80, 80, 255]),
    };
    const retry = { ...original, width, data: original.data.slice() };
    workerMocks.validateStaticImageStructure.mockResolvedValue({ width, height: 400, opaque });
    workerMocks.withRasterizedFile.mockImplementation((
      _file, _header, _edge, _pixels, consume: (image: typeof original) => Promise<unknown>, background,
    ) => consume(background === "white" ? retry : original));
    workerMocks.readBarcodes.mockResolvedValue([]);
    harness.dispatch({ type: "decode-image", jobId: 7, epoch: 5, file: {} as File });
    await vi.waitFor(() => expect(harness.messages).toContainEqual({
      type: "result", jobId: 7, epoch: 5, outcome: { kind: "no-result" },
    }));

    expect(workerMocks.readBarcodes).toHaveBeenCalledTimes(2);
    expect(harness.messages.some((message) => message.type === "checking-image")).toBe(false);
    expect(workerMocks.readBarcodes.mock.calls[0]![0]).toBe(original);
    expect(workerMocks.readBarcodes.mock.calls[1]![0]).toBe(redraw ? retry : original);
    expect(workerMocks.readBarcodes.mock.calls[0]![1]).toMatchObject({ binarizer: "LocalAverage" });
    expect(workerMocks.readBarcodes.mock.calls[1]![1]).toMatchObject({
      binarizer: redraw ? "LocalAverage" : "FixedThreshold",
    });
    expect(workerMocks.withRasterizedFile).toHaveBeenCalledTimes(redraw ? 2 : 1);
    expect(workerMocks.withRasterizedFile.mock.calls[0]!.slice(2, 4)).toEqual(
      opaque ? [2048, 2048 ** 2] : [4096, 4096 ** 2],
    );
    if (redraw) {
      expect(workerMocks.withRasterizedFile.mock.calls[1]!.slice(2, 4)).toEqual([4096, 4096 ** 2]);
      expect(workerMocks.withRasterizedFile.mock.calls[1]![5]).toBe("white");
      expect(original.data).toEqual(retry.data);
    } else {
      expect(original.data[0]).toBeLessThan(128);
      expect(original.data[4]).toBeGreaterThanOrEqual(128);
    }
  });

  it.each([
    { first: 4_999, last: 7_999, second: "match", expected: "success" },
    { first: 4_999, last: 8_000, second: "match", expected: "took-too-long" },
    { first: 1_000, last: 6_000, second: "match", expected: "took-too-long" },
    { first: 5_000, last: 5_100, second: "match", expected: "took-too-long" },
    { first: 2_500, last: 6_000, second: "conflict", expected: "image-unreadable" },
  ])("keeps partial data in the worker at $first/$last ms ($second)", async ({
    first, last, second, expected,
  }) => {
    const harness = await loadWorker();
    let clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    // Two backgrounds over the same geometry. The reader and clock are
    // controlled, while the real capture, comparison and outcome code runs.
    mockImage({ width: 400, height: 300 });
    const address = "https://example.org/";
    workerMocks.readBarcodes.mockImplementationOnce(() => {
      clock = first;
      return [sampleCode(address)];
    }).mockImplementationOnce(() => {
      clock = last;
      return [sampleCode(second === "match" ? address : "https://example.net/")];
    });

    harness.dispatch({ type: "decode-image", jobId: 12, epoch: 8, file: {} as File });
    await vi.waitFor(() => expect(harness.messages.at(-1)?.type).toMatch(/^(result|failure)$/u));
    expect(workerMocks.readBarcodes).toHaveBeenCalledTimes(first === 5_000 ? 1 : 2);
    expect(harness.messages.slice(1, -1)).toEqual(first === 5_000 ? [] : [
      { type: "checking-image", jobId: 12, epoch: 8 },
    ]);
    if (expected === "success") {
      expect(harness.messages.at(-1)).toMatchObject({
        type: "result", jobId: 12, epoch: 8,
        outcome: { kind: "detections", detections: [
          { kind: "supported", decoding: { kind: "text", text: address } },
        ] },
      });
    } else {
      expect(harness.messages.at(-1)).toEqual({ type: "failure", jobId: 12, epoch: 8, code: expected });
    }
  });

  it.each([
    { count: 1, valid: false, reads: 2, outcome: "no-result" },
    { count: 9, valid: true, reads: 1, outcome: "overflow" },
  ])("does not extend the budget for $outcome", async ({ count, valid, reads, outcome }) => {
    const harness = await loadWorker();
    mockImage({ width: 400, height: 300 });
    workerMocks.readBarcodes.mockResolvedValue([]).mockResolvedValueOnce(
      Array.from({ length: count }, () => ({ ...sampleCode("text"), isValid: valid })),
    );
    harness.dispatch({ type: "decode-image", jobId: 12, epoch: 8, file: {} as File });
    await vi.waitFor(() => expect(harness.messages.slice(1)).toEqual([
      { type: "result", jobId: 12, epoch: 8, outcome: { kind: outcome } },
    ]));
    expect(workerMocks.readBarcodes).toHaveBeenCalledTimes(reads);
  });

  it("finishes after one miss on a nearly uniform opaque image", async () => {
    const harness = await loadWorker();
    const size = { width: 2, height: 1 };
    workerMocks.validateStaticImageStructure.mockResolvedValue({ ...size, opaque: true });
    workerMocks.withRasterizedFile.mockImplementation((
      _file, _header, _edge, _pixels, consume: (image: typeof size & { data: Uint8ClampedArray }) => Promise<unknown>,
    ) => consume({ ...size, data: new Uint8ClampedArray([126, 126, 126, 255, 129, 129, 129, 255]) }));
    workerMocks.readBarcodes.mockResolvedValue([]);
    harness.dispatch({ type: "decode-image", jobId: 9, epoch: 3, file: {} as File });
    await vi.waitFor(() => expect(harness.messages).toContainEqual({
      type: "result", jobId: 9, epoch: 3, outcome: { kind: "no-result" },
    }));
    expect(workerMocks.readBarcodes).toHaveBeenCalledOnce();
    expect(workerMocks.withRasterizedFile).toHaveBeenCalledOnce();
  });

  it("does not replace an unsupported detection with a different contrast reading", async () => {
    const harness = await loadWorker();
    mockImage({ width: 640, height: 480, opaque: true });
    workerMocks.readBarcodes.mockResolvedValue([{
      ...sampleCode("A"), sequenceSize: 2, sequenceIndex: 0, sequenceId: "AA",
    }]);
    harness.dispatch({ type: "decode-image", jobId: 8, epoch: 6, file: {} as File });
    await vi.waitFor(() => expect(harness.messages.at(-1)).toMatchObject({
      type: "result", outcome: { kind: "detections", detections: [
        { kind: "unsupported", reason: "structured-append" },
      ] },
    }));
    expect(workerMocks.readBarcodes).toHaveBeenCalledOnce();
    expect(workerMocks.withRasterizedFile).toHaveBeenCalledOnce();
  });

  it("closes a transferred camera bitmap exactly once when rejecting a busy request", async () => {
    let finishActiveRequest!: (value: {
      readonly done: true;
      readonly outcome: WorkerDecoderOutcome;
    }) => void;
    workerMocks.withRasterizedFile.mockReturnValue(new Promise((resolve) => {
      finishActiveRequest = resolve;
    }));
    const harness = await loadWorker();

    harness.dispatch({
      type: "decode-image",
      jobId: 10,
      epoch: 2,
      file: {} as File,
    });
    await vi.waitFor(() => expect(workerMocks.withRasterizedFile).toHaveBeenCalledOnce());

    const rejected = fakeBitmap();
    harness.dispatch({
      type: "decode-camera",
      jobId: 11,
      epoch: 3,
      bitmap: rejected.bitmap,
    });

    expect(harness.messages).toContainEqual({
      type: "failure",
      jobId: 11,
      epoch: 3,
      code: "reader-stopped",
    });
    expect(rejected.close).toHaveBeenCalledOnce();

    finishActiveRequest({ done: true, outcome: { kind: "no-result" } });
    await vi.waitFor(() => expect(harness.messages).toContainEqual({
      type: "result",
      jobId: 10,
      epoch: 2,
      outcome: { kind: "no-result" },
    }));
  });

  it("retains exactly-once bitmap cleanup for an accepted camera request", async () => {
    workerMocks.withCameraRaster.mockResolvedValue({ kind: "no-result" });
    const harness = await loadWorker();
    const accepted = fakeBitmap();

    harness.dispatch({
      type: "decode-camera",
      jobId: 20,
      epoch: 4,
      bitmap: accepted.bitmap,
    });

    await vi.waitFor(() => expect(harness.messages).toContainEqual({
      type: "result",
      jobId: 20,
      epoch: 4,
      outcome: { kind: "no-result" },
    }));
    expect(accepted.close).toHaveBeenCalledOnce();
  });

  it("leaves a caller-owned camera bitmap open after rasterization", async () => {
    class FakeOffscreenCanvas {
      width: number;
      height: number;

      constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
      }

      getContext(): OffscreenCanvasRenderingContext2D {
        return {
          drawImage: vi.fn(),
          getImageData: vi.fn(() => ({} as ImageData)),
          imageSmoothingEnabled: false,
          imageSmoothingQuality: "low",
        } as unknown as OffscreenCanvasRenderingContext2D;
      }
    }
    vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
    const { withCameraRaster } = await vi.importActual<
      typeof import("../../decoder-worker/raster")
    >("../../decoder-worker/raster");
    const callerOwned = fakeBitmap();
    const consume = vi.fn(async () => "decoded");

    await expect(withCameraRaster(callerOwned.bitmap, consume)).resolves.toBe("decoded");

    expect(consume).toHaveBeenCalledOnce();
    expect(callerOwned.close).not.toHaveBeenCalled();
  });
});
