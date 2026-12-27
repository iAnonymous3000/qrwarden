import { MAX_SELECTION_CODES } from "../src/decoder/limits";
import type { CapturedReaderResult } from "../src/decoder/publicResultAdapter";
import type { Point, Quadrilateral } from "../src/decoder/types";
import { RasterError, type RasterSize } from "./raster";
import { parseCanonicalSymbolVersion } from "./symbolProfiles";

export interface ImageRead extends RasterSize {
  readonly results: readonly CapturedReaderResult[];
}

function project(position: Quadrilateral, source: RasterSize, target: RasterSize): Quadrilateral {
  const scale = ({ x, y }: Point): Point => ({
    x: x * target.width / source.width,
    y: y * target.height / source.height,
  });
  return {
    topLeft: scale(position.topLeft), topRight: scale(position.topRight),
    bottomLeft: scale(position.bottomLeft), bottomRight: scale(position.bottomRight),
  };
}

function cross(a: Point, b: Point, p: Point): number {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

function polygonArea(points: readonly Point[]): number {
  let twiceArea = 0;
  for (let i = 2; i < points.length; i++) {
    twiceArea += cross(points[0]!, points[i - 1]!, points[i]!);
  }
  return Math.abs(twiceArea) / 2;
}

function footprint({ topLeft, topRight, bottomRight, bottomLeft }: Quadrilateral) {
  const corners = [topLeft, topRight, bottomRight, bottomLeft];
  // The reader can start at any corner and can reverse the winding.
  // Clipping needs a convex outline with the interior on the same side.
  if (cross(topLeft, topRight, bottomRight) < 0) corners.reverse();
  for (let i = 0; i < corners.length; i++) {
    const turn = cross(corners[i]!, corners[(i + 1) % 4]!, corners[(i + 2) % 4]!);
    if (!Number.isFinite(turn) || turn <= 0) throw new RasterError();
  }
  return { corners, area: polygonArea(corners) };
}

// Parallel, rotated rMQR strips can be far apart even when their enclosing
// rectangles nearly coincide. Clip one actual outline against each edge of
// the other (Sutherland–Hodgman). Two convex quads yield at most eight points.
function sameLocation(a: ReturnType<typeof footprint>, b: ReturnType<typeof footprint>): boolean {
  let clipped = a.corners;
  for (const [i, start] of b.corners.entries()) {
    const end = b.corners[(i + 1) % 4]!;
    const next: Point[] = [];
    let previous = clipped.at(-1)!;
    let from = cross(start, end, previous);
    for (const current of clipped) {
      const to = cross(start, end, current);
      if ((from < 0 && to > 0) || (from > 0 && to < 0)) {
        const fraction = from / (from - to);
        next.push({
          x: previous.x + fraction * (current.x - previous.x),
          y: previous.y + fraction * (current.y - previous.y),
        });
      }
      if (to >= 0) next.push(current);
      previous = current;
      from = to;
    }
    if (next.length < 3) return false;
    clipped = next;
  }
  const overlap = polygonArea(clipped);
  if (overlap === 0) return false;
  // Allow finder jitter, but never guess which code occupies a partly
  // shared location or silently merge it into a single actionable result.
  if (!Number.isFinite(overlap) || overlap < 0.6 * (a.area + b.area - overlap)) {
    throw new RasterError();
  }
  return true;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

// Ignore per-read diagnostics such as the number of corrected errors. All
// inputs that affect interpretation, support or navigation must agree.
function samePayload(a: CapturedReaderResult, b: CapturedReaderResult): boolean {
  return a.format === b.format && a.symbologyIdentifier === b.symbologyIdentifier &&
    parseCanonicalSymbolVersion(a.format, a.extra) === parseCanonicalSymbolVersion(b.format, b.extra) &&
    a.contentType === b.contentType && a.matchesQrKanji === b.matchesQrKanji &&
    a.conflictingQrText === b.conflictingQrText &&
    a.hasECI === b.hasECI && equalBytes(a.bytesECI, b.bytesECI) && equalBytes(a.bytes, b.bytes) &&
    a.sequenceSize === b.sequenceSize && a.sequenceIndex === b.sequenceIndex && a.sequenceId === b.sequenceId;
}

/** Preserve distinct physical symbols, including identical payloads in different places. */
export function combineImageReads(first: ImageRead, second: ImageRead): readonly CapturedReaderResult[] {
  const earlier = first.results.filter((item) => item.isValid);
  const later = second.results.filter((item) => item.isValid);
  // Leave overflow intact for the common pre-filter count gate.
  if (earlier.length > MAX_SELECTION_CODES) return earlier;
  if (later.length > MAX_SELECTION_CODES) return later;
  const locations = later.map((result) => footprint(result.position));
  const merged = [...later];
  const matched = new Set<number>();
  for (const result of earlier) {
    const position = project(result.position, first, second);
    const area = footprint(position);
    const matches = locations.flatMap((other, i) => sameLocation(area, other) ? [i] : []);
    const match = matches[0];
    if (match === undefined) {
      merged.push({ ...result, position });
    } else if (matches.length > 1 || matched.has(match) || !samePayload(result, later[match]!)) {
      // Two readings that compete for the same marker cannot be safely
      // presented as an ordinary single-code action. Ask for another image.
      throw new RasterError();
    } else {
      matched.add(match);
    }
  }
  return merged.map((result, originalIndex) => ({ ...result, originalIndex }));
}
