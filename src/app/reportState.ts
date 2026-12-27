import type { ActionPolicy, AnalysisReport } from "../analyzer/types";

export interface ReviewReport extends AnalysisReport {
  readonly choice?: { readonly number: number; readonly total: number };
}

// Work only from the ordered list shared by the markers and buttons. A
// later click in the same spot may now hit a different control. Selection
// plus one click must never open a site, even outside a double-tap window.
// Only the chosen report and its place in the list survive.
export function selectedReport(
  entries: readonly { readonly report: AnalysisReport | null }[],
  index: number,
): ReviewReport | null {
  const report = entries[index]?.report;
  if (!report) return null;
  return Object.freeze({
    ...report,
    choice: Object.freeze({ number: index + 1, total: entries.length }),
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
