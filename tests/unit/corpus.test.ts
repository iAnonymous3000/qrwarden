import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";

import { makeReaderOptions } from "../../decoder-worker/readerOptions";
import { analyzeText } from "../../src/analyzer";
import { reviewFor } from "../../src/render/review";

const corpus = resolve(process.cwd(), "tests/corpus");

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function decode(name: string): Promise<readonly string[]> {
  const bytes = await readFile(resolve(corpus, name));
  const results = await readBarcodes(
    new Blob([bytes], { type: "image/png" }),
    makeReaderOptions("file"),
  );
  return results.filter((result) => result.isValid).map((result) => hex(result.bytes)).sort();
}

beforeAll(async () => {
  const wasm = await readFile(
    resolve(process.cwd(), "node_modules/zxing-wasm/dist/reader/zxing_reader.wasm"),
  );
  prepareZXingModule({ overrides: { wasmBinary: new Uint8Array(wasm).buffer } });
});

describe("normative QR image corpus", () => {
  // The moderator's answer key depends on both the source bytes and the
  // actual first-site decision. Passing this check says nothing about users.
  it.each([
    ["ordinary-site", "https://www.iana.org/", "www.iana.org", undefined, "neutral"],
    ["lookalike", "https://xn--bc-6kc.example/", "xn--bc-6kc.example", "confusable-label", "review"],
    ["shared-platform", "https://sites.google.com/view/qrwarden-fixture", "sites.google.com", "shared-platform", "neutral"],
    ["short-link", "https://forms.gle/QRWARDEN-FIXTURE", "forms.gle", "link-shortener", "review"],
    ["before-at", "https://catalogue.example.com@books.example.org/", "books.example.org", "userinfo", "unavailable"],
    ["possible-short-link", "bit.ly/QRWARDEN-FIXTURE-PRIVATE", null, "possible-web-address", "unavailable"],
  ] as const)("matches the comprehension study key for %s", async (name, source, host, reason, tone) => {
    const path = name === "before-at" ? "before-at.png" : `../browser/fixtures/${name}.png`;
    await expect(decode(path)).resolves.toEqual([Buffer.from(source).toString("hex")]);
    const decision = reviewFor(analyzeText(source));
    expect(decision.site?.host ?? null).toBe(host);
    expect(decision.status.primary).toBe(reason);
    expect(decision.status.tone).toBe(tone);
    expect(decision.policy).toBe(tone === "unavailable" ? "inspect-only" : "confirm-web");
    if (host === null) expect(decision.signals[0]?.privateHosts).toEqual(["bit.ly"]);
  });

  it("recovers the exact bytes of a steeply tilted payment sign", async () => {
    await expect(decode("../browser/fixtures/steep-angle.png")).resolves.toEqual([
      Buffer.from("https://meter-23.example.org/p/2").toString("hex"),
    ]);
  });

  it("reads a low-contrast code with periodic pixel noise from a file", async () => {
    await expect(decode("noisy.png")).resolves.toEqual([
      Buffer.from("READABLE-042").toString("hex"),
    ]);
  });

  it("decodes a network canary without relying on reader text", async () => {
    await expect(decode("canary-url.png")).resolves.toEqual([
      Buffer.from(
        "https://canary.invalid/qrwarden-no-fetch?token=should-stay-local",
      ).toString("hex"),
    ]);
  });

  it("returns both symbols from the selection fixture", async () => {
    await expect(decode("multi-selection.png")).resolves.toEqual(
      [
        Buffer.from("https://example.com/first").toString("hex"),
        Buffer.from(
          "WIFI:T:WPA;S:Private Test;P:correct horse battery staple;;",
        ).toString("hex"),
      ].sort(),
    );
  });

  it("preserves hostile binary bytes", async () => {
    await expect(decode("binary-bytes.png")).resolves.toEqual(["00ff80414243"]);
  });

  it("exercises the exact inversion option", async () => {
    await expect(decode("inverted-url.png")).resolves.toEqual([
      Buffer.from("https://example.net/inverted").toString("hex"),
    ]);
  });

  it("decodes each additional supported matrix symbology", async () => {
    await expect(decode("microqr-text.png")).resolves.toEqual([
      Buffer.from("HI123").toString("hex"),
    ]);
    await expect(decode("rmqr-url.png")).resolves.toEqual([
      Buffer.from("https://example.com/rmqr").toString("hex"),
    ]);
    await expect(decode("datamatrix-url.png")).resolves.toEqual([
      Buffer.from("https://example.com/dm").toString("hex"),
    ]);
    await expect(decode("aztec-url.png")).resolves.toEqual([
      Buffer.from("https://example.com/aztec").toString("hex"),
    ]);
  });
});
