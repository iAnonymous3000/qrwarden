import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { IMAGE_TYPES } from "../../src/image/policy";
import { parseSharedImage } from "../../src/sw/sharedImage";

function stalledShare(declaredBytes?: number) {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({ cancel });
  const headers = new Headers({ "Content-Type": "multipart/form-data; boundary=QW" });
  if (declaredBytes !== undefined) headers.set("Content-Length", String(declaredBytes));
  const init = { method: "POST", headers, body, duplex: "half" };
  return { cancel, request: new Request("https://qrwarden.test/share-target", init) };
}

describe("shared image intake", () => {
  it("offers the same one-file types to the system and the picker", () => {
    const manifest = JSON.parse(readFileSync("public/app.webmanifest", "utf8")) as {
      share_target: { params: { files: unknown } };
    };
    expect(manifest.share_target.params.files).toEqual([{ name: "image", accept: IMAGE_TYPES }]);
  });

  it("cancels an oversized declared body without waiting for any bytes", async () => {
    const { cancel, request } = stalledShare(26_000_000);
    await expect(parseSharedImage(request)).resolves.toEqual({ kind: "rejected", reason: "too-large" });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("also cancels the upstream read on a missed deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { cancel, request } = stalledShare();
      const delivery = parseSharedImage(request);
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(delivery).resolves.toEqual({ kind: "rejected", reason: "unreadable" });
      expect(cancel).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
