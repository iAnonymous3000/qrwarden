import type { RefObject } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AnalysisReport } from "../analyzer";
import { centroid, selectionPositionLabel, type OwnedSelectionPreview } from "../app/selectionPreview";
import { COPY } from "../copy";
import { firstSite, kindLabel } from "./review";

function SelectionCanvas({
  preview,
  highlighted,
  onUnavailable,
}: {
  readonly preview: OwnedSelectionPreview;
  readonly highlighted: number | null;
  readonly onUnavailable: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) {
      preview.dispose();
      return;
    }
    canvas.width = preview.width;
    canvas.height = preview.height;
    const context = canvas.getContext("2d", { alpha: false });
    if (context === null) {
      canvas.width = 0;
      canvas.height = 0;
      preview.dispose();
      onUnavailable();
      return;
    }
    if (!preview.attachCanvas(canvas)) {
      if (!preview.disposed) onUnavailable();
      return;
    }
    try {
      if (preview.disposed) return;
      context.drawImage(preview.bitmap, 0, 0, preview.width, preview.height);
    } catch {
      preview.dispose();
      onUnavailable();
    } finally {
      preview.consumeBitmap();
    }
    return () => preview.dispose();
  }, [preview]);
  // Bound the bitmap once. Draw outlines in image coordinates, but draw
  // badges in screen pixels so a thumbnail still has readable numbers.
  return (
    <div class="selection-preview" aria-hidden="true">
      <canvas class="selection-canvas" ref={canvasRef} />
      <svg viewBox={`0 0 ${preview.width} ${preview.height}`} focusable="false">
        {preview.positions.map((position, index) => (
          <polygon key={index} class={highlighted === index ? "highlighted" : ""}
            points={[position.topLeft, position.topRight, position.bottomRight, position.bottomLeft]
              .map(({ x, y }) => `${x},${y}`).join(" ")} />
        ))}
      </svg>
      <svg focusable="false">
        {preview.positions.map((position, index) => {
          const center = centroid(position);
          const x = `${100 * center.x / preview.width}%`;
          const y = `${100 * center.y / preview.height}%`;
          return (
            <g key={index} class={highlighted === index ? "highlighted" : ""}>
              <circle cx={x} cy={y} r={15} />
              <text x={x} y={y} dy=".35em">{index + 1}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export interface Selection {
  readonly entries: readonly {
    readonly originalIndex: number;
    readonly report: AnalysisReport | null;
  }[];
  readonly preview: OwnedSelectionPreview;
}

export function SelectionView({ view, locked, headingRef, onCancel, onChoose, onUnavailable }: {
  view: Selection;
  locked: boolean;
  headingRef: RefObject<HTMLHeadingElement>;
  onCancel: () => void;
  onChoose: (report: AnalysisReport) => void;
  onUnavailable: () => void;
}) {
  const [highlighted, setHighlighted] = useState<number | null>(null);
  return (
    <section class="selection-layout" aria-labelledby="selection-title">
      <div class="section-heading">
        <div>
          <p class="eyebrow">{COPY.selectionEyebrow}</p>
          <h1 id="selection-title" ref={headingRef} tabIndex={-1}>
            {COPY.chooseQrHeading}
          </h1>
          <p>{COPY.chooseQrBody}</p>
        </div>
        <button type="button" class="secondary-button" onClick={onCancel}>{COPY.cancel}</button>
      </div>
      <SelectionCanvas
        preview={view.preview}
        highlighted={highlighted}
        onUnavailable={onUnavailable}
      />
      <ol class="selection-list">
        {view.entries.map((entry, index) => {
          const entryReport = entry.report;
          const payloadKind =
            entryReport === null ? COPY.unsupportedCodeChip : kindLabel(entryReport);
          const position = view.preview.positions[index];
          const positionLabel =
            position === undefined
              ? COPY.positionUnavailable
              : COPY.positionLabels[
                  selectionPositionLabel(
                    position,
                    view.preview.width,
                    view.preview.height,
                  )
                ];
          const site = entryReport === null ? null : firstSite(entryReport);
          const caption = (
            <>
              <span class="number-badge">
                <span class="visually-hidden">{COPY.codePrefix} </span>{index + 1}
              </span>
              <span class="kind-chip">{payloadKind}</span>
              <span class="selection-location">
                <span class="selection-position">{positionLabel}</span>
                {site && <bdi dir="ltr" class="selection-site">{site.host}</bdi>}
              </span>
            </>
          );
          if (entryReport === null) {
            return (
              <li key={entry.originalIndex}>
                <div
                  class="selection-option selection-option-unavailable"
                  role="group"
                  aria-disabled="true"
                >
                  {caption}
                  <span class="selection-unavailable">{COPY.selectionUnavailable}</span>
                </div>
              </li>
            );
          }
          return (
            <li key={entry.originalIndex}>
              <button
                type="button"
                class="selection-option"
                disabled={locked}
                onFocus={() => setHighlighted(index)}
                onBlur={() => setHighlighted(null)}
                onMouseEnter={() => setHighlighted(index)}
                onMouseLeave={() => setHighlighted(null)}
                onClick={() => onChoose(entryReport)}
              >
                {caption}
                <span class="choice-arrow" aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
