import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_DECODE_TIMEOUT_MS,
  DecoderFailure,
  DecoderWorkerClient,
  MAX_IMAGE_TIMEOUT_MS,
  STARTUP_TIMEOUT_MS,
} from "../../src/decoder";
import { CameraDecoderAdapter } from "../../src/camera/decoderAdapter";
import type { DecoderResponse, WorkerDetection } from "../../src/decoder/workerProtocol";

const identity = "qrwarden-decoder:test";
beforeEach(() => {
  vi.stubGlobal("__QRWARDEN_DECODER_ID__", identity);
});

class FakeDecoderWorker extends EventTarget {
  readonly postMessage = vi.fn();
  readonly terminate = vi.fn();

  emit(response: DecoderResponse): void {
    this.dispatchEvent(new MessageEvent("message", { data: response }));
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe("decoder worker client startup deadline", () => {
  it.each([
    { type: "ready" },
    { type: "ready", identity: "qrwarden-decoder:different" },
  ])("rejects an incompatible worker before sending any data ($identity)", async (reply) => {
    const worker = new FakeDecoderWorker();
    const client = new DecoderWorkerClient(() => worker as unknown as Worker);
    const close = vi.fn();
    const requests = [
      client.start(),
      client.smoke(0),
      client.decodeCamera({ close } as unknown as ImageBitmap, 1),
      client.decodeImage(new File(["private"], "photo.png"), 2),
    ];
    worker.dispatchEvent(new MessageEvent("message", { data: reply }));
    worker.emit({ type: "ready", identity });
    await Promise.all(requests.map((request) =>
      expect(request).rejects.toMatchObject({ code: "reader-stopped" })));
    expect(client.identityMismatch).toBe(true);
    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it("rejects every waiting caller at the deadline when the worker stays silent", async () => {
    vi.useFakeTimers();
    const worker = new FakeDecoderWorker();
    const client = new DecoderWorkerClient(() => worker as unknown as Worker);
    let startFailure: unknown = null;
    const started = client.start().catch((error: unknown) => {
      startFailure = error;
    });
    let decodeFailure: unknown = null;
    const decode = client
      .decodeImage(new File(["x"], "code.png", { type: "image/png" }), 0)
      .catch((error: unknown) => {
        decodeFailure = error;
      });

    await vi.advanceTimersByTimeAsync(STARTUP_TIMEOUT_MS - 1);
    expect(startFailure).toBeNull();
    expect(decodeFailure).toBeNull();
    expect(worker.terminate).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await started;
    await decode;
    expect(client.identityMismatch).toBe(false);
    expect(startFailure).toBeInstanceOf(DecoderFailure);
    expect((startFailure as DecoderFailure).code).toBe("reader-stopped");
    expect(decodeFailure).toBeInstanceOf(DecoderFailure);
    expect((decodeFailure as DecoderFailure).code).toBe("reader-stopped");
    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it("clears the deadline once the worker reports ready", async () => {
    vi.useFakeTimers();
    const worker = new FakeDecoderWorker();
    const client = new DecoderWorkerClient(() => worker as unknown as Worker);
    const started = client.start();
    worker.emit({ type: "ready", identity });
    await expect(started).resolves.toBeUndefined();

    await vi.advanceTimersByTimeAsync(STARTUP_TIMEOUT_MS);
    expect(worker.terminate).not.toHaveBeenCalled();

    const smoke = client.smoke(0);
    await Promise.resolve();
    await Promise.resolve();
    expect(worker.postMessage).toHaveBeenCalledWith({
      type: "smoke",
      jobId: 1,
      epoch: 0,
    });
    worker.emit({ type: "smoke-ok", jobId: 1, epoch: 0 });
    await expect(smoke).resolves.toBeUndefined();
    client.dispose("cancelled");
  });

  it("cancels the deadline for a client disposed before startup settles", async () => {
    vi.useFakeTimers();
    const worker = new FakeDecoderWorker();
    const client = new DecoderWorkerClient(() => worker as unknown as Worker);
    const started = client.start();
    client.dispose("cancelled");

    await expect(started).rejects.toMatchObject({ code: "cancelled" });
    await vi.advanceTimersByTimeAsync(STARTUP_TIMEOUT_MS);
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it.each(["cancelled", "reader-stopped"] as const)(
    "disposes an unstarted client with %s without an unhandled rejection",
    async (code) => {
      const rejections: unknown[] = [];
      const capture = (reason: unknown): void => {
        rejections.push(reason);
      };
      const previous = process.listeners("unhandledRejection");
      process.removeAllListeners("unhandledRejection");
      process.on("unhandledRejection", capture);
      try {
        const worker = new FakeDecoderWorker();
        const client = new DecoderWorkerClient(() => worker as unknown as Worker);
        // Dispose before any caller attaches to readiness, mirroring a camera
        // view cancelled (or a permission denial) before the first frame.
        client.dispose(code);
        await new Promise((resolve) => setTimeout(resolve, 0));
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(rejections).toEqual([]);
        expect(worker.terminate).toHaveBeenCalledOnce();
        await expect(client.start()).rejects.toMatchObject({ code });
      } finally {
        process.off("unhandledRejection", capture);
        for (const listener of previous) {
          process.on("unhandledRejection", listener);
        }
      }
    },
  );

  it("keeps the fatal-init rejection ahead of the deadline", async () => {
    vi.useFakeTimers();
    const worker = new FakeDecoderWorker();
    const client = new DecoderWorkerClient(() => worker as unknown as Worker);
    const started = client.start();
    worker.emit({ type: "fatal", code: "reader-stopped" });

    await expect(started).rejects.toMatchObject({ code: "reader-stopped" });
    await vi.advanceTimersByTimeAsync(STARTUP_TIMEOUT_MS);
    expect(worker.terminate).toHaveBeenCalledOnce();
  });
});

describe("multi-code worker geometry", () => {
  const detection = (originalIndex: number): WorkerDetection => ({
    kind: "unsupported", reason: "structured-append", originalIndex,
    rawBytes: new Uint8Array([65]), bytesECI: new Uint8Array([65]),
    contentType: "Text", format: "QRCode", symbologyIdentifier: "]Q1",
    symbolVersion: 1, hasECI: false, sequenceSize: 2, sequenceId: "AA", sequenceIndex: originalIndex,
    position: {
      topLeft: { x: 10, y: 10 }, topRight: { x: 40, y: 10 },
      bottomLeft: { x: 10, y: 40 }, bottomRight: { x: 40, y: 40 },
    },
  });

  it.each([[0, 100, 2], [100, NaN, 2], [100, 100, 1], [100, 100, 9]])(
    "rejects a %s × %s selection containing %s codes", async (width, height, count) => {
      const worker = new FakeDecoderWorker();
      const client = new DecoderWorkerClient(() => worker as unknown as Worker);
      worker.emit({ type: "ready", identity });
      await client.start();
      const decoded = client.decodeImage(new File(["x"], "codes.png"), 4);
      await Promise.resolve();
      worker.emit({
        type: "result", epoch: 4, jobId: 1,
        outcome: { kind: "selection", width, height,
          detections: Array.from({ length: count }, (_, i) => detection(i)) },
      });
      await expect(decoded).rejects.toMatchObject({ code: "reader-stopped" });
      client.dispose("cancelled");
    },
  );

  it("does not place codes from one frame on a differently sized camera frame", async () => {
    const worker = new FakeDecoderWorker();
    const adapter = new CameraDecoderAdapter(() => worker as unknown as Worker);
    worker.emit({ type: "ready", identity });
    await adapter.ready();
    const decoded = adapter.decodeCameraFrame({} as ImageBitmap, { width: 640, height: 480, epoch: 4 });
    await Promise.resolve();
    worker.emit({
      type: "result", epoch: 4, jobId: 1,
      outcome: { kind: "selection", width: 480, height: 640, detections: [detection(0), detection(1)] },
    });
    await expect(decoded).rejects.toThrow(/frame/);
    adapter.terminate();
  });
});

describe("decoder worker client request deadline", () => {
  const checking = { type: "checking-image", jobId: 1, epoch: 7 } as const;
  const complete = { type: "result", jobId: 1, epoch: 7, outcome: { kind: "no-result" } } as const;

  async function start(source: "image" | "camera" | "smoke" = "image", timeoutMs?: number) {
    vi.useFakeTimers();
    const worker = new FakeDecoderWorker();
    const client = new DecoderWorkerClient(() => worker as unknown as Worker, timeoutMs);
    worker.emit({ type: "ready", identity });
    const request = source === "image" ? client.decodeImage(new File(["x"], "photo.jpg"), 7)
      : source === "camera" ? client.decodeCamera({ close: vi.fn() } as unknown as ImageBitmap, 7)
      : client.smoke(7);
    await Promise.resolve();
    expect(worker.postMessage).toHaveBeenCalledOnce();
    return { worker, client, request };
  }

  it("allows an image with a second check to finish after five seconds", async () => {
    const { worker, client, request } = await start();
    await vi.advanceTimersByTimeAsync(4_000);
    worker.emit(checking);
    await vi.advanceTimersByTimeAsync(3_999);
    worker.emit(complete);
    await expect(request).resolves.toEqual({ kind: "no-result", epoch: 7 });
    expect(vi.getTimerCount()).toBe(0);
    client.dispose();
  });

  it.each([
    [1_000, 6_000],
    [4_999, 8_000],
  ])("only extends once at %d ms, up to %d ms total", async (firstMs, deadline) => {
    expect(MAX_IMAGE_TIMEOUT_MS).toBe(8_000);
    const { worker, request } = await start();
    const failure = expect(request).rejects.toMatchObject({ code: "took-too-long", unconfirmedImage: true });
    await vi.advanceTimersByTimeAsync(firstMs);
    worker.emit(checking);
    await vi.advanceTimersByTimeAsync(1_000);
    worker.emit(checking);
    await vi.advanceTimersByTimeAsync(deadline - firstMs - 1_001);
    expect(worker.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await failure;
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["image-unreadable", true, true],
    ["took-too-long", true, true],
    ["reader-stopped", true, false],
    ["image-unreadable", false, false],
    ["took-too-long", false, false],
  ] as const)("reports %s after detection=%s without disclosing the interim read", async (code, detected, unconfirmedImage) => {
    const { worker, request, client } = await start();
    if (detected) worker.emit(checking);
    worker.emit({ type: "failure", jobId: 1, epoch: 7, code });
    await expect(request).rejects.toMatchObject({ code, unconfirmedImage });
    expect(vi.getTimerCount()).toBe(0);
    client.dispose();
  });

  it.each(["camera", "smoke", "image"] as const)(
    "ignores progress for another job, epoch or request type (%s)", async (source) => {
      const { worker, request } = await start(source);
      const failure = expect(request).rejects.toMatchObject({ code: "took-too-long", unconfirmedImage: false });
      await vi.advanceTimersByTimeAsync(3_000);
      worker.emit({ ...checking, jobId: 2 });
      worker.emit({ ...checking, epoch: 6 });
      if (source !== "image") worker.emit(checking);
      await vi.advanceTimersByTimeAsync(2_000);
      await failure;
      expect(worker.terminate).toHaveBeenCalledOnce();
    },
  );

  it("honors a custom deadline even during verification", async () => {
    const { worker, request } = await start("image", 500);
    const failure = expect(request).rejects.toMatchObject({ code: "took-too-long" });
    await vi.advanceTimersByTimeAsync(100);
    worker.emit(checking);
    await vi.advanceTimersByTimeAsync(400);
    await failure;
  });

  it.each([checking, complete])("expires $type queued ahead of a delayed timeout callback", async (message) => {
    const { worker, request } = await start();
    vi.spyOn(performance, "now").mockReturnValue(5_000);
    worker.emit(message);
    await expect(request).rejects.toMatchObject({ code: "took-too-long", unconfirmedImage: false });
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a pending verification, including its extended timer", async () => {
    const { worker, client, request } = await start();
    await vi.advanceTimersByTimeAsync(1_000);
    worker.emit(checking);
    client.dispose();
    worker.emit(checking);
    worker.emit(complete);
    await expect(request).rejects.toMatchObject({ code: "cancelled" });
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("terminates a ready worker when a hostile image decode stays silent", async () => {
    vi.useFakeTimers();
    const worker = new FakeDecoderWorker();
    const client = new DecoderWorkerClient(() => worker as unknown as Worker);
    worker.emit({ type: "ready", identity });
    await expect(client.start()).resolves.toBeUndefined();

    const file = new File(["hostile"], "hostile.png", { type: "image/png" });
    let decodeFailure: unknown = null;
    const decode = client.decodeImage(file, 7).catch((error: unknown) => {
      decodeFailure = error;
    });
    await Promise.resolve();

    expect(worker.postMessage).toHaveBeenCalledWith({
      type: "decode-image",
      jobId: 1,
      epoch: 7,
      file,
    });
    await vi.advanceTimersByTimeAsync(DEFAULT_DECODE_TIMEOUT_MS - 1);
    expect(decodeFailure).toBeNull();
    expect(worker.terminate).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await decode;
    expect(decodeFailure).toBeInstanceOf(DecoderFailure);
    expect((decodeFailure as DecoderFailure).code).toBe("took-too-long");
    expect(worker.terminate).toHaveBeenCalledOnce();
  });
});
