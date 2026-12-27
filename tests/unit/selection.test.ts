import { describe, expect, it } from "vitest";

import {
  orderDetections,
  selectionPositionLabel,
  type SelectionPosition,
} from "../../src/app/selection";
import { COPY } from "../../src/copy";
import type { Quadrilateral } from "../../src/decoder/types";

function square(x: number, y: number): Quadrilateral {
  return {
    topLeft: { x, y },
    topRight: { x: x + 10, y },
    bottomRight: { x: x + 10, y: y + 10 },
    bottomLeft: { x, y: y + 10 },
  };
}

describe("selection order across camera and image input", () => {
  const symbol = (x: number, y: number, originalIndex: number) => ({
    position: square(x, y), originalIndex, report: "result" + originalIndex,
  });

  it("numbers each row from the left and breaks exact ties by reader index", () => {
    const entries = [symbol(200, 200, 2), symbol(200, 100, 1), symbol(100, 100, 0), symbol(100, 100, 3)];
    expect(orderDetections(entries).map((entry) => entry.originalIndex)).toEqual([0, 3, 1, 2]);
    expect(entries[0]?.originalIndex).toBe(2);
  });

  it("keeps a report with its outline when resampling tilts a row", () => {
    const left = symbol(0, 20.25, 1);
    const right = symbol(30, 20, 0);
    const otherRow = symbol(5, 42, 2);
    expect(orderDetections([right, otherRow, left])).toEqual([
      { ...left, row: 1, column: 1 },
      { ...right, row: 1, column: 2 },
      { ...otherRow, row: 2, column: 1 },
    ]);
  });

  it("does not chain a sequence of near neighbours into one row", () => {
    expect(orderDetections([symbol(0, 4, 0), symbol(10, 2, 1), symbol(20, 0, 2)])
      .map((entry) => entry.originalIndex)).toEqual([1, 2, 0]);
  });
});

describe("selection position labels", () => {
  it("maps bounded geometry to stable relative positions", () => {
    expect(selectionPositionLabel(square(5, 5), 100, 100)).toBe("top left");
    expect(selectionPositionLabel(square(45, 45), 100, 100)).toBe("center");
    expect(selectionPositionLabel(square(85, 85), 100, 100)).toBe("bottom right");
  });

  it("includes a readable name for every reachable position token", () => {
    const tokens = new Set<SelectionPosition>();
    for (const x of [5, 45, 85]) {
      for (const y of [5, 45, 85]) {
        tokens.add(selectionPositionLabel(square(x, y), 100, 100));
      }
    }
    // Nine cells, nine distinct tokens: the union is fully reachable.
    expect(tokens.size).toBe(9);
    expect([...tokens].sort()).toEqual(Object.keys(COPY.positionLabels).sort());
    for (const token of tokens) {
      expect(COPY.positionLabels[token]).toBe(token);
    }
  });
});
