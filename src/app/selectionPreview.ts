import type { SelectionPreview } from "../decoder";
import { centroid } from "../decoder/geometry";
import type { Quadrilateral } from "../decoder/types";
import { WorkState } from "./workState";

export interface OwnedSelectionPreview extends SelectionPreview {
  readonly disposed: boolean;
  /** Transfers lifecycle ownership to the rendered selection canvas. */
  readonly attachCanvas: (canvas: HTMLCanvasElement) => boolean;
  /** Closes the transferred bitmap after its one permitted draw. */
  readonly consumeBitmap: () => void;
  /** Closes the bitmap, clears an attached canvas, and releases ownership. */
  readonly dispose: () => void;
}

/**
 * Registers a transferred selection bitmap before UI state is scheduled.
 * This closes the ownership gap between receiving the worker message and the
 * deferred canvas effect that consumes it.
 */
export function retainSelectionPreview(
  work: WorkState,
  preview: SelectionPreview,
): OwnedSelectionPreview {
  let disposed = false;
  let bitmapClosed = false;
  let canvas: HTMLCanvasElement | null = null;
  let release = (): void => undefined;
  const consumeBitmap = (): void => {
    if (bitmapClosed) return;
    bitmapClosed = true;
    preview.bitmap.close();
  };
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    release();
    consumeBitmap();
    if (canvas !== null) {
      canvas.width = 0;
      canvas.height = 0;
      canvas = null;
    }
  };
  const attachCanvas = (next: HTMLCanvasElement): boolean => {
    if (disposed || bitmapClosed) {
      next.width = 0;
      next.height = 0;
      return false;
    }
    canvas = next;
    return true;
  };
  release = work.retain(dispose);

  return Object.freeze({
    get disposed() {
      return disposed;
    },
    bitmap: preview.bitmap,
    width: preview.width,
    height: preview.height,
    attachCanvas,
    consumeBitmap,
    dispose,
  });
}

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
