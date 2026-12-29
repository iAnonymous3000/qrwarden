import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import {
  UNICODE_DATA_METADATA,
  bidiClass,
  bidiMirror,
  canonicalCombiningClass,
  canonicalComposition,
  canonicalDecomposition,
  confusablePrototype,
  idnaEntry,
  isDefaultIgnorable,
  isGraphic,
  isIdentifierAllowed,
  isMark,
  joiningType,
  pairedBracket,
  scriptExtensions,
} from "../../src/analyzer/unicodeData";

describe("packed Unicode 17 accessors", () => {
  it("agrees on every graphic scalar, including the First/Last ranges in UnicodeData", async () => {
    const source = await readFile(new URL("../../data-src/unicode/UnicodeData.txt", import.meta.url), "utf8");
    // Unassigned points are absent from the source. Exclude all other C*
    // categories (including format controls and private use) and separators.
    const graphic = new Uint8Array(0x110000);
    let rangeStart = -1;
    for (const line of source.trimEnd().split("\n")) {
      const [hex = "", name = "", category = ""] = line.split(";", 3);
      const point = Number.parseInt(hex, 16);
      if (name.endsWith(", First>")) {
        rangeStart = point;
        continue;
      }
      if (!category.startsWith("C") && !category.startsWith("Z")) {
        graphic.fill(1, name.endsWith(", Last>") ? rangeStart : point, point + 1);
      }
      rangeStart = -1;
    }
    expect(graphic.reduce((sum, value) => sum + value, 0)).toBe(159_612);
    for (let point = 0; point < graphic.length; point += 1) {
      if (point >= 0xd800 && point <= 0xdfff) continue;
      if (isGraphic(point) !== Boolean(graphic[point])) {
        throw new Error("Graphic membership differs at U+" + point.toString(16));
      }
    }
  });

  it("matches every UnicodeData mark and every non-mark across the scalar range", async () => {
    // Independent of the generator and packed representation. Unicode 17
    // lists all Mark characters individually, with no First/Last ranges.
    const source = await readFile(new URL("../../data-src/unicode/UnicodeData.txt", import.meta.url), "utf8");
    const marks = new Set<number>();
    for (const line of source.trimEnd().split("\n")) {
      const [hex = "", name = "", category] = line.split(";", 3);
      if (category !== "Mn" && category !== "Mc" && category !== "Me") continue;
      if (/, (?:First|Last)>$/u.test(name)) throw new Error("Review mark range in UnicodeData");
      marks.add(Number.parseInt(hex, 16));
    }
    expect(marks.size).toBe(2_543);
    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
      if (isMark(codePoint) !== marks.has(codePoint)) {
        throw new Error("Mark membership differs at U+" + codePoint.toString(16));
      }
    }
  });

  it("publishes immutable source-set metadata", () => {
    expect(UNICODE_DATA_METADATA).toEqual({
      unicodeVersion: "17.0.0",
      uts39Revision: 32,
      uts46Revision: 35,
      captured: "2026-12-26",
      sourceSetSha256:
        "0b98ba743b2ad8b628ca0366802653154ecd7f528125641dadec73f6b0b4aa35",
      completeness: "complete",
    });
    expect(Object.isFrozen(UNICODE_DATA_METADATA)).toBe(true);
  });

  it("looks up UTS 46 status and mappings, including empty deviations", () => {
    expect(idnaEntry(0x0041)).toEqual({ status: "mapped", mapping: [0x0061] });
    expect(idnaEntry(0x00ad)).toEqual({ status: "ignored", mapping: [] });
    expect(idnaEntry(0x00df)).toEqual({
      status: "deviation",
      mapping: [0x0073, 0x0073],
    });
    expect(idnaEntry(0x200c)).toEqual({ status: "deviation", mapping: [] });
  });

  it("looks up canonical normalization data", () => {
    expect(canonicalCombiningClass(0x0301)).toBe(230);
    expect(canonicalCombiningClass(0x0041)).toBe(0);
    expect(canonicalDecomposition(0x00e9)).toEqual([0x0065, 0x0301]);
    expect(canonicalDecomposition(0x0041)).toBeNull();
    expect(canonicalComposition(0x0065, 0x0301)).toBe(0x00e9);
    expect(canonicalComposition(0x0065, 0x0300)).toBe(0x00e8);
    expect(canonicalComposition(0x0065, 0x0041)).toBeNull();
  });

  it("looks up profile properties and unified Script_Extensions", () => {
    expect(isMark(0x0301)).toBe(true);
    expect(isMark(0x0041)).toBe(false);
    expect(isDefaultIgnorable(0x200b)).toBe(true);
    expect(isDefaultIgnorable(0x0041)).toBe(false);
    expect(isIdentifierAllowed(0x0041)).toBe(true);
    expect(isIdentifierAllowed(0x1f600)).toBe(false);
    expect(scriptExtensions(0x0041)).toEqual(["Latn"]);
    expect(scriptExtensions(0x3105)).toEqual(["Bopo"]);
    expect(scriptExtensions(0x0378)).toEqual(["Zzzz"]);
  });

  it("looks up bidi, joining, bracket, and confusable data", () => {
    expect(bidiClass(0x0041)).toBe("L");
    expect(bidiClass(0x05d0)).toBe("R");
    expect(bidiClass(0x0628)).toBe("AL");
    expect(joiningType(0x0041)).toBe("U");
    expect(joiningType(0x0628)).toBe("D");
    expect(bidiMirror(0x0028)).toBe(0x0029);
    expect(bidiMirror(0x0041)).toBeNull();
    expect(pairedBracket(0x0028)).toEqual({ codePoint: 0x0029, type: "open" });
    expect(pairedBracket(0x0029)).toEqual({ codePoint: 0x0028, type: "close" });
    expect(confusablePrototype(0x0430)).toEqual([0x0061]);
    expect(confusablePrototype(0x0041)).toBeNull();
  });

  it.each([-1, 0xd800, 0x110000, 1.5, Number.NaN])(
    "rejects non-scalar lookup input %s",
    (codePoint) => {
      expect(() => idnaEntry(codePoint)).toThrow(RangeError);
      expect(() => scriptExtensions(codePoint)).toThrow(RangeError);
    },
  );
});
