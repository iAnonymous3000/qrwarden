import type { RefObject } from "preact";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { AnalysisReport } from "../analyzer";
import { layoutMarkers, selectionFrame, type Frame } from "./selectionLayout";
import type { Quadrilateral } from "../decoder/types";
import { selectionPositionLabel, type OwnedSelectionPreview, type RowPosition } from "../app/selectionPreview";
import { COPY } from "../copy";
import { firstSite, kindLabel } from "./review";
import { SiteName } from "./SiteName";

function SelectionCanvas({
  preview,
  frame,
  entries,
  highlighted,
  onPick,
  onUnavailable,
}: {
  readonly preview: OwnedSelectionPreview;
  readonly frame: Frame;
  readonly entries: Selection["entries"];
  readonly highlighted: number | null;
  readonly onPick: ((index: number) => void) | null;
  readonly onUnavailable: () => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [markers, setMarkers] = useState<ReturnType<typeof layoutMarkers>>([]);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) {
      preview.dispose();
      return;
    }
    canvas.width = frame.width;
    canvas.height = frame.height;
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
      context.drawImage(preview.bitmap, -frame.x, -frame.y);
    } catch {
      preview.dispose();
      onUnavailable();
    } finally {
      preview.consumeBitmap();
    }
    return () => preview.dispose();
  }, [preview, frame]);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    const update = () => {
      const area = stage.getBoundingClientRect();
      const rect = canvas.getBoundingClientRect();
      if (!area.width || !area.height || preview.disposed) return;
      const image = { x: rect.x - area.x, y: rect.y - area.y, width: rect.width, height: rect.height };
      setMarkers(layoutMarkers(entries, frame, image, area));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(canvas);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [preview, entries, frame]);

  return (
    <div class="selection-preview" ref={stageRef} aria-hidden="true">
      <div class="selection-image">
        <canvas class="selection-canvas" ref={canvasRef} />
        <svg viewBox={`${frame.x} ${frame.y} ${frame.width} ${frame.height}`} focusable="false">
          {entries.map(({ position }, index) => (
            <polygon key={index} class={highlighted === index ? "highlighted" : ""}
              points={[position.topLeft, position.topRight, position.bottomRight, position.bottomLeft]
                .map(({ x, y }) => `${x},${y}`).join(" ")} />
          ))}
        </svg>
      </div>
      <svg focusable="false">
        {markers.map(({ center, badge }, index) => center === badge ? null : (
          <g key={index} class="marker-leader">
            <line x1={center.x} y1={center.y} x2={badge.x} y2={badge.y} />
            <line x1={center.x} y1={center.y} x2={badge.x} y2={badge.y} />
          </g>
        ))}
        {/* Pointer shortcut for the same inspection as the named buttons.
            Keep one keyboard and assistive-technology stop per choice. */}
        {markers.map(({ badge }, index) => {
          const unreadable = !entries[index]?.report;
          const available = onPick !== null && !unreadable;
          return (
            <g key={index} class={highlighted === index ? "highlighted" : ""}>
              <circle cx={badge.x} cy={badge.y} r={15}
                class={unreadable ? "marker-unavailable" : available ? "marker-target" : ""}
                onClick={available ? () => onPick(index) : undefined} />
              <text x={badge.x} y={badge.y} dy=".35em">{index + 1}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export interface Selection {
  readonly entries: readonly (RowPosition & {
    readonly originalIndex: number;
    readonly position: Quadrilateral;
    readonly report: AnalysisReport | null;
  })[];
  readonly preview: OwnedSelectionPreview;
}

export function SelectionView({ view, locked, headingRef, onCancel, onChoose, onUnavailable }: {
  view: Selection;
  locked: boolean;
  headingRef: RefObject<HTMLHeadingElement>;
  onCancel: () => void;
  onChoose: (index: number) => void;
  onUnavailable: () => void;
}) {
  const frame = useMemo(() =>
    selectionFrame(view.entries, view.preview.width, view.preview.height), [view]);
  const regions = view.entries.map(({ position }) =>
    selectionPositionLabel(position, view.preview.width, view.preview.height),
  );
  const sharedRegion = regions.every((region) => region === regions[0]) ? regions[0] : undefined;
  const availableNumbers = view.entries.flatMap((entry, index) => entry.report ? [index + 1] : []);
  const help = availableNumbers.length === view.entries.length
    ? COPY.chooseCodeBody
    : COPY.chooseAvailableBody(availableNumbers);
  const caption = frame.cropped ? COPY.selectionCloseup : COPY.selectionEyebrow;
  const pick = (index: number) => {
    if (!locked) onChoose(index);
  };
  const [highlighted, setHighlighted] = useState<number | null>(null);
  return (
    <section class="selection-layout" aria-labelledby="selection-title">
      <div class="section-heading">
        <div>
          <p class="eyebrow" id="selection-region">
            {caption}{sharedRegion && ` · ${COPY.positionLabels[sharedRegion]}`}
          </p>
          <h1 id="selection-title" ref={headingRef} tabIndex={-1}
            aria-describedby="selection-region selection-help">
            {COPY.chooseCodeHeading}
          </h1>
          <p id="selection-help">{help}</p>
        </div>
        <button type="button" class="secondary-button" data-dismiss="" onClick={onCancel}>{COPY.cancel}</button>
      </div>
      <SelectionCanvas
        preview={view.preview}
        frame={frame}
        entries={view.entries}
        highlighted={highlighted}
        onPick={locked ? null : pick}
        onUnavailable={onUnavailable}
      />
      <ol class="selection-list">
        {view.entries.map((entry, index) => {
          const entryReport = entry.report;
          const payloadKind =
            entryReport === null ? COPY.unsupportedCodeChip : kindLabel(entryReport);
          const region = regions[index]!;
          const repeated = regions.indexOf(region) !== regions.lastIndexOf(region);
          const cell = `${COPY.rowLabel}\u00a0${entry.row}, ${COPY.columnLabel}\u00a0${entry.column}`;
          const positionLabel = sharedRegion ? cell
            : COPY.positionLabels[region] + (repeated ? ` · ${cell}` : "");
          const site = entryReport === null ? null : firstSite(entryReport);
          const caption = (
            <>
              <span class="number-badge">
                <span class="visually-hidden">{COPY.codePrefix} </span>{index + 1}
              </span>
              <span class="kind-chip">{payloadKind}</span>
              <span class="selection-location">
                <span class="selection-position">{positionLabel}</span>
                {site && <bdi dir="ltr" class="selection-site"><SiteName host={site.host} /></bdi>}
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
                onClick={() => pick(index)}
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
