import { centroid } from "../decoder/geometry";
import type { Quadrilateral } from "../decoder/types";

interface Positioned {
  readonly originalIndex: number;
  readonly position: Quadrilateral;
}

export interface RowPosition {
  readonly row: number;
  readonly column: number;
}

/**
 * Number the reports and their outlines together, once, after a file or the
 * final matched camera frame is accepted. Even subpixel jitter can otherwise
 * reverse neighbors when sorting strictly by y. A row starts at its highest
 * center. Use a quarter of the smaller symbol height as the tolerance and a
 * fixed anchor so a series of sloping centers cannot chain rows together.
 * This is presentation only. It never participates in camera matching.
 */
export function orderDetections<T extends Positioned>(
  entries: readonly T[],
): readonly (T & RowPosition)[] {
  const points = entries.map((entry) => {
    const { topLeft, topRight, bottomRight, bottomLeft } = entry.position;
    const ys = [topLeft.y, topRight.y, bottomRight.y, bottomLeft.y];
    return { entry, ...centroid(entry.position), height: Math.max(...ys) - Math.min(...ys) };
  });
  points.sort((a, b) => a.y - b.y || a.x - b.x || a.entry.originalIndex - b.entry.originalIndex);
  const rows: (typeof points)[] = [];
  for (const point of points) {
    const row = rows.at(-1);
    const anchor = row?.[0];
    if (row && anchor && point.y - anchor.y <= Math.min(point.height, anchor.height) / 4) {
      row.push(point);
    } else {
      rows.push([point]);
    }
  }
  return Object.freeze(rows.flatMap((row, rowIndex) =>
    row.sort((a, b) => a.x - b.x || a.y - b.y || a.entry.originalIndex - b.entry.originalIndex)
      .map(({ entry }, column) => ({ ...entry, row: rowIndex + 1, column: column + 1 })),
  ));
}

/** Every token requires a readable label in the picker. */
export type SelectionPosition =
  | "center"
  | "left"
  | "right"
  | "top"
  | "bottom"
  | "top left"
  | "top right"
  | "bottom left"
  | "bottom right";

/** Returns one bounded, stable relative-position token for accessible selection. */
export function selectionPositionLabel(
  position: Quadrilateral,
  width: number,
  height: number,
): SelectionPosition {
  const center = centroid(position);
  const horizontal = center.x < width / 3 ? "left" : center.x > (width * 2) / 3 ? "right" : "center";
  const vertical = center.y < height / 3 ? "top" : center.y > (height * 2) / 3 ? "bottom" : "middle";

  if (vertical === "middle" && horizontal === "center") return "center";
  if (vertical === "middle") return horizontal;
  if (horizontal === "center") return vertical;
  return `${vertical} ${horizontal}`;
}
