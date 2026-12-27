import type { ActionPolicy, AnalysisReport } from "../analyzer/types";
import type { Quadrilateral } from "../decoder/types";
import { selectionPositionLabel, type RowPosition, type SelectionPosition } from "./selection";

export interface Selection {
  readonly entries: readonly (RowPosition & {
    readonly originalIndex: number;
    readonly position: Quadrilateral;
    readonly report: AnalysisReport | null;
  })[];
  readonly width: number;
  readonly height: number;
}

export interface ReviewChoice extends RowPosition {
  readonly number: number;
  readonly total: number;
  readonly region: SelectionPosition;
  readonly needsCell: boolean;
}

export function selectionChoices({ entries, width, height }: Selection): readonly ReviewChoice[] {
  const regions = entries.map(({ position }) => selectionPositionLabel(position, width, height));
  return entries.map(({ row, column }, index) => {
    const region = regions[index]!;
    return Object.freeze({
      number: index + 1, total: entries.length, region, row, column,
      needsCell: regions.indexOf(region) !== regions.lastIndexOf(region),
    });
  });
}

export interface ReviewReport extends AnalysisReport {
  readonly choice?: ReviewChoice;
}

// Work only from the ordered list shared by the markers and buttons. A
// later click in the same spot may now hit a different control. Selection
// plus one click must never open a site, even outside a double-tap window.
// Only the chosen report and bounded location labels survive.
export function selectedReport(
  selection: Selection,
  index: number,
): ReviewReport | null {
  const report = selection.entries[index]?.report;
  if (!report) return null;
  return Object.freeze({
    ...report,
    choice: selectionChoices(selection)[index]!,
    actionPolicy: report.actionPolicy === "open-web" ? "confirm-web" : report.actionPolicy,
  });
}

export interface ReportForActions {
  readonly actionPolicy: ActionPolicy;
  readonly canonicalHref?: string;
}

const activeReportBrand: unique symbol = Symbol("qrwarden.active-report");

export interface ActiveReport<
  Report extends ReportForActions = ReportForActions,
> {
  readonly [activeReportBrand]: true;
  readonly generation: number;
  readonly report: Report;
}

export class ReportStore<Report extends ReportForActions = ReportForActions> {
  #generation = 0;
  #active: ActiveReport<Report> | null = null;

  get generation(): number {
    return this.#generation;
  }

  get active(): ActiveReport<Report> | null {
    return this.#active;
  }

  activate(report: Report): ActiveReport<Report> {
    this.#generation += 1;
    const active = Object.freeze({
      [activeReportBrand]: true as const,
      generation: this.#generation,
      report,
    });
    this.#active = active;
    return active;
  }

  drop(): void {
    this.#generation += 1;
    this.#active = null;
  }

  isLive(candidate: ActiveReport<Report>): boolean {
    return (
      this.#active !== null &&
      candidate === this.#active &&
      candidate.generation === this.#generation &&
      candidate.report === this.#active.report
    );
  }
}
