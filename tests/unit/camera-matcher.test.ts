import { describe, expect, it } from "vitest";

import {
  matchConsecutiveFrames,
  type CameraDetection,
  type DetectionFrame,
} from "../../src/camera/matcher";

function detection(
  byte: string,
  x: number,
  y: number,
  originalIndex = 0,
): CameraDetection {
  const point = (dx: number, dy: number) => ({ x: x + dx, y: y + dy });
  return {
    fingerprint: {
      format: "QRCode",
      symbologyIdentifier: "]Q1",
      symbolVersion: 1,
      hasECI: false,
      bytesECI: { byteLength: 4, hex: `5d5131${byte}` },
      sequenceSize: -1,
      sequenceIndex: -1,
      sequenceId: "",
      rawBytes: { byteLength: 1, hex: byte },
    },
    interpretation: {
      contentType: "Text",
      decoding: { kind: "text", text: "a", encoding: "utf-8", eci: null },
    },
    position: {
      topLeft: point(-5, -5),
      topRight: point(5, -5),
      bottomRight: point(5, 5),
      bottomLeft: point(-5, 5),
    },
    originalIndex,
  };
}

function frame(detections: readonly CameraDetection[]): DetectionFrame {
  return { width: 1000, height: 500, detections };
}

describe("consecutive camera matching", () => {
  it("accepts one identical symbol under the 12 percent movement limit", () => {
    expect(
      matchConsecutiveFrames(frame([detection("aa", 100, 100)]), frame([detection("aa", 140, 110)])),
    ).toEqual({ kind: "accepted", currentByPrevious: [0] });
  });

  it("resets on identity, dimensions, and distance changes", () => {
    expect(
      matchConsecutiveFrames(frame([detection("aa", 100, 100)]), frame([detection("bb", 100, 100)])),
    ).toEqual({ kind: "reset" });
    expect(
      matchConsecutiveFrames(frame([detection("aa", 100, 100)]), {
        ...frame([detection("aa", 100, 100)]),
        width: 999,
      }),
    ).toEqual({ kind: "reset" });
    expect(
      matchConsecutiveFrames(frame([detection("aa", 100, 100)]), frame([detection("aa", 200, 100)])),
    ).toEqual({ kind: "reset" });
  });

  it("rejects an ambiguous perfect matching for identical nearby codes", () => {
    const previous = frame([
      detection("aa", 100, 100, 0),
      detection("aa", 120, 100, 1),
    ]);
    const current = frame([
      detection("aa", 105, 100, 0),
      detection("aa", 115, 100, 1),
    ]);
    expect(matchConsecutiveFrames(previous, current)).toEqual({ kind: "reset" });
  });

  it("distinguishes QR Kanji mode from unmarked byte mode even with identical bytes", () => {
    const symbol = detection("aa", 100, 100);
    const fingerprint = {
      ...symbol.fingerprint,
      rawBytes: { byteLength: 4, hex: "938c8b9e" },
      bytesECI: { byteLength: 7, hex: "5d5131938c8b9e" },
    };
    const kanji = frame([{
      ...symbol,
      fingerprint,
      interpretation: {
        contentType: "Text",
        decoding: { kind: "text", text: "東京", encoding: "shift_jis", eci: null },
      },
    }]);
    const bytes = frame([{
      ...symbol,
      fingerprint,
      interpretation: {
        contentType: "Text",
        decoding: {
          kind: "text", text: "\u0093\u008c\u008b\u009e", possibleShiftJis: "東京",
          encoding: "iso-8859-1", eci: null,
        },
      },
    }]);
    expect(matchConsecutiveFrames(kanji, bytes).kind).toBe("reset");
    expect(matchConsecutiveFrames(bytes, kanji).kind).toBe("reset");
    expect(matchConsecutiveFrames(kanji, kanji).kind).toBe("accepted");
  });

  it("requires the same content policy and support status for every choice", () => {
    const first = detection("aa", 100, 100);
    const second = detection("bb", 300, 100, 1);
    const interpretations: CameraDetection["interpretation"][] = [
      second.interpretation,
      { ...second.interpretation, contentType: "GS1" },
      { contentType: "Text", decoding: { kind: "binary", reason: "invalid-utf8", eci: null } },
      { contentType: "Text", reason: "unsupported-format" },
      { contentType: "Text", reason: "unsupported-version" },
    ];
    for (const a of interpretations) {
      for (const b of interpretations) {
        expect(matchConsecutiveFrames(
          frame([first, { ...second, interpretation: a }]),
          frame([{ ...second, interpretation: b }, first]),
        ).kind).toBe(a === b ? "accepted" : "reset");
      }
    }
  });
});
