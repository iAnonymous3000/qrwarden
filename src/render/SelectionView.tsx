import type { RefObject } from "preact";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { AnalysisReport } from "../analyzer";
import { layoutMarkers, markerDiameter, selectionFrame, type Frame } from "./selectionLayout";
import type { Quadrilateral } from "../decoder/types";
import { selectionPositionLabel, type RowPosition } from "../app/selection";
import { COPY } from "../copy";
import { firstSite, kindLabel } from "./review";
import { SiteName } from "./SiteName";

// This component only receives positions and availability. No image, file,
// decoded string, or report is needed to draw the map.
function SelectionMap({ frame, entries, highlighted, onHighlight, onPick }: {
  readonly frame: Frame;
  readonly entries: readonly { position: Quadrilateral; available: boolean }[];
  readonly highlighted: number | null;
  readonly onHighlight: (index: number | null) => void;
  readonly onPick: ((index: number) => void) | null;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const diagramRef = useRef<SVGSVGElement>(null);
  const [markers, setMarkers] = useState<ReturnType<typeof layoutMarkers>>([]);
  useLayoutEffect(() => {
    const diagram = diagramRef.current;
    const stage = stageRef.current;
    if (!diagram || !stage) return;
    const update = () => {
      const area = stage.getBoundingClientRect();
      const rect = diagram.getBoundingClientRect();
      if (!area.width || !area.height || !rect.width || !rect.height) return;
      const image = { x: rect.x - area.x, y: rect.y - area.y, width: rect.width, height: rect.height };
      setMarkers(layoutMarkers(entries, frame, image, area));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(diagram);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [entries, frame]);

  // The outline and its number are shortcuts for one named list button.
  // The list remains usable before layout and with a keyboard or screen reader.
  const shortcut = (index: number) => onPick && entries[index]?.available
    ? {
      onClick: () => onPick(index),
      onMouseEnter: () => onHighlight(index),
      onMouseLeave: () => onHighlight(null),
    } : {};

  return (
    <div class="selection-map" data-locked={!onPick || undefined} ref={stageRef} aria-hidden="true">
      <svg
        class="selection-diagram"
        ref={diagramRef}
        width={frame.width}
        height={frame.height}
        viewBox={`${frame.x} ${frame.y} ${frame.width} ${frame.height}`}
        focusable="false"
      >
        {entries.map(({ position, available }, index) => (
          <polygon key={index} {...shortcut(index)} class={!available ? "unavailable" : highlighted === index ? "highlighted" : ""}
            points={[position.topLeft, position.topRight, position.bottomRight, position.bottomLeft]
              .map(({ x, y }) => `${x},${y}`).join(" ")} />
        ))}
      </svg>
      <svg class="selection-markers" focusable="false">
        {markers.map(({ center, badge }, index) => center === badge ? null : (
          <g key={index} class="marker-leader">
            <line x1={center.x} y1={center.y} x2={badge.x} y2={badge.y} />
            <line x1={center.x} y1={center.y} x2={badge.x} y2={badge.y} />
          </g>
        ))}
        {markers.map(({ badge }, index) => {
          const unreadable = !entries[index]?.available;
          const available = onPick !== null && !unreadable;
          return (
            <g key={index} class={highlighted === index ? "highlighted" : ""}>
              <circle cx={badge.x} cy={badge.y} r={markerDiameter / 2}
                class={unreadable ? "marker-unavailable" : available ? "marker-target" : ""}
                {...shortcut(index)} />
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
  readonly width: number;
  readonly height: number;
}

export function SelectionView({ view, locked, headingRef, onCancel, onChoose }: {
  view: Selection;
  locked: boolean;
  headingRef: RefObject<HTMLHeadingElement>;
  onCancel: () => void;
  onChoose: (index: number) => void;
}) {
  const frame = useMemo(() =>
    selectionFrame(view.entries, view.width, view.height), [view]);
  const markers = useMemo(() => view.entries.map(({ position, report }) => ({
    position, available: report !== null,
  })), [view]);
  const regions = view.entries.map(({ position }) =>
    selectionPositionLabel(position, view.width, view.height),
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
      <SelectionMap
        frame={frame}
        entries={markers}
        highlighted={highlighted}
        onHighlight={setHighlighted}
        onPick={locked ? null : pick}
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
                data-highlighted={highlighted === index || undefined}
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
