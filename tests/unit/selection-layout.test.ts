import { describe, expect, it } from "vitest";

import { layoutMarkers, selectionFrame } from "../../src/render/selectionLayout";

function square(x: number, y: number, edge: number) {
  return {
    position: {
      topLeft: { x, y },
      topRight: { x: x + edge, y },
      bottomRight: { x: x + edge, y: y + edge },
      bottomLeft: { x, y: y + edge },
    },
  };
}

describe("fitting the numbered preview", () => {
  it("keeps the entire image when the two symbols span the frame", () => {
    const entries = [square(5, 5, 20), square(950, 940, 25)];
    const frame = selectionFrame(entries, 1000, 1000);
    expect(frame).toEqual({ x: 0, y: 0, width: 1000, height: 1000, cropped: false });
  });

  it("maps the cropped origin and both axes into the displayed image", () => {
    const entries = [square(200, 1300, 130), square(420, 1300, 130)];
    const frame = selectionFrame(entries, 1200, 2500);
    expect(frame.cropped).toBe(true);
    expect(frame.x).toBeGreaterThan(0);
    expect(frame.y).toBeGreaterThan(0);
    const image = { x: 20, y: 10, width: frame.width / 2, height: frame.height / 2 };
    const markers = layoutMarkers(entries, frame, image, { width: 300, height: 180 });
    expect(markers.map(({ badge }) => badge)).toEqual([
      { x: 20 + (265 - frame.x) / 2, y: 10 + (1365 - frame.y) / 2 },
      { x: 20 + (485 - frame.x) / 2, y: 10 + (1365 - frame.y) / 2 },
    ]);
  });

  it("does not cross the leaders when two small symbols compete for the same slot", () => {
    const entries = [square(179, 95, 14), square(29, 120, 14), square(45, 148, 14)];
    const frame = { x: 0, y: 0, width: 280, height: 166 };
    const [, upper, lower] = layoutMarkers(entries, frame, frame, frame);
    expect(upper!.badge.y).toBeLessThan(lower!.badge.y);
  });

  it("keeps the eight labels inside the surface and ties each to the correct symbol", () => {
    const entries = Array.from({ length: 8 }, (_, i) => square(i * 100, 0, 40));
    const frame = selectionFrame(entries, 800, 200);
    const image = { x: 20, y: 40, width: 200, height: 50 };
    const stage = { width: 240, height: 128 };
    const markers = layoutMarkers(entries, frame, image, stage);
    expect(markers).toHaveLength(8);
    for (const [index, { badge, center }] of markers.entries()) {
      expect(center).toEqual({ x: 25 * index + 25, y: 45 });
      expect(badge.x).toBeGreaterThanOrEqual(16);
      expect(badge.x).toBeLessThanOrEqual(stage.width - 16);
      expect(badge.y).toBeGreaterThanOrEqual(16);
      expect(badge.y).toBeLessThanOrEqual(stage.height - 16);
      for (const { badge: other } of markers.slice(index + 1)) {
        expect(Math.hypot(other.x - badge.x, other.y - badge.y)).toBeGreaterThanOrEqual(32);
      }
    }
  });
});
