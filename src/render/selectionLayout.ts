import { centroid } from "../decoder/geometry";
import type { Point, Quadrilateral } from "../decoder/types";

export interface Frame {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

type Located = { readonly position: Quadrilateral };
export const markerDiameter = 44;
const step = markerDiameter + 4;

function corners({ position }: Located): readonly Point[] {
  return [position.topLeft, position.topRight, position.bottomLeft, position.bottomRight];
}

/**
 * When a photo has a tight group of small codes, spend the available area on
 * the group. Keep a margin for orientation. Cropping changes the map’s
 * coordinate system only. It cannot affect analysis or numbering.
 */
export function selectionFrame(entries: readonly Located[], width: number, height: number) {
  const full = { x: 0, y: 0, width, height, cropped: false };
  if (entries.length < 2) return full;
  const points = entries.flatMap(corners);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const right = Math.max(...xs);
  const bottom = Math.max(...ys);
  const edge = Math.max(right - left, bottom - top);
  const padding = Math.max(12, edge * .16);
  const x = Math.max(0, Math.floor(left - padding));
  const y = Math.max(0, Math.floor(top - padding));
  const w = Math.min(width, Math.ceil(right + padding)) - x;
  const h = Math.min(height, Math.ceil(bottom + padding)) - y;
  if (w < 1 || h < 1 || Math.max(w, h) > .7 * Math.max(width, height)) return full;
  return { x, y, width: w, height: h, cropped: true };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Keep numbers centered on their outlines. If labels would hide a small
 * outline, collide or clip, use the nearest separate spots and draw
 * leaders back to the measured centers. At most eight symbols are admitted.
 * All inputs here are CSS pixels except the source frame and code corners.
 */
export function layoutMarkers(
  entries: readonly Located[],
  frame: Frame,
  image: Frame,
  stage: { width: number; height: number },
) {
  const project = (point: Point): Point => ({
    x: image.x + (point.x - frame.x) * image.width / frame.width,
    y: image.y + (point.y - frame.y) * image.height / frame.height,
  });
  const centers = entries.map(({ position }) => project(centroid(position)));
  const small = entries.map((entry, index) =>
    corners(entry).some((point) => distance(project(point), centers[index]!) < markerDiameter / 2 + 3),
  );
  const fits = centers.every(({ x, y }, i) =>
    !small[i] && Math.min(x, y, stage.width - x, stage.height - y) >= step / 2 &&
    centers.slice(i + 1).every((other) => distance(centers[i]!, other) >= step),
  );
  if (fits) return centers.map((center) => ({ center, badge: center }));

  const columns = Math.max(1, Math.floor(stage.width / step));
  const rows = Math.max(Math.ceil(entries.length / columns), Math.floor(stage.height / step));
  const slots = Array.from({ length: columns * rows }, (_, i) => ({
    x: ((i % columns) + .5) * stage.width / columns,
    y: (Math.floor(i / columns) + .5) * stage.height / rows,
  }));
  const markers = centers.map((center, index) => {
    const cost = (slot: Point) => {
      const hidesCode = centers.some((point, i) =>
        (i !== index || small[i]) && distance(slot, point) < markerDiameter / 2 + 3,
      );
      return distance(slot, center) + (hidesCode ? step * 2 : 0);
    };
    const best = slots.reduce((a, b) => cost(a) <= cost(b) ? a : b);
    slots.splice(slots.indexOf(best), 1);
    return { center, badge: best };
  });

  // Two crossing segments have a shorter uncrossed pairing. Swap only
  // the label positions, never the reports, outlines or centers. Bound
  // even repeated resizes to at most eight passes over 28 pairs.
  for (let pass = 0; pass < markers.length; pass++) {
    let improved = false;
    for (const [index, a] of markers.entries()) {
      for (const b of markers.slice(index + 1)) {
        const before = distance(a.center, a.badge) + distance(b.center, b.badge);
        const after = distance(a.center, b.badge) + distance(b.center, a.badge);
        if (after + .01 < before) {
          [a.badge, b.badge] = [b.badge, a.badge];
          improved = true;
        }
      }
    }
    if (!improved) break;
  }
  return markers;
}
