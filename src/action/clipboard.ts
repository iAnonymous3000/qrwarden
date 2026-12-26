import {
  type ActiveReport,
  type ReportForActions,
  ReportStore,
} from "../app/reportState";
import { hasTrustedUserActivation } from "./userActivation";
import type { DisplayField } from "../analyzer/types";
import { translateFieldValue } from "../copy/evidence";

export type ClipboardStatus = "copied" | "failed";

export type ClipboardActionField = Pick<DisplayField,
  "id" | "label" | "kind" | "value" | "count" | "truncated" | "omittedCount"
>;

// The button and the action share this rule. A valid-looking prefix of an
// address or password is not a usable substitute for the inspected value.
export function canCopyField(field: ClipboardActionField): boolean {
  return field.truncated === false && (field.omittedCount ?? 0) === 0;
}

export interface ReportForClipboardActions extends ReportForActions {
  readonly displayFields: readonly ClipboardActionField[];
}

export interface ClipboardBrokerOptions<Report extends ReportForClipboardActions> {
  readonly reports: ReportStore<Report>;
  readonly getWorkGeneration: () => number;
  readonly isLocked: () => boolean;
  readonly onStatus: (status: ClipboardStatus) => void;
}

export class ClipboardBroker<Report extends ReportForClipboardActions> {
  readonly #reports: ReportStore<Report>;
  readonly #getWorkGeneration: () => number;
  readonly #isLocked: () => boolean;
  readonly #onStatus: (status: ClipboardStatus) => void;
  #copyGeneration = 0;
  #pendingCopies = 0;

  constructor(options: ClipboardBrokerOptions<Report>) {
    this.#reports = options.reports;
    this.#getWorkGeneration = options.getWorkGeneration;
    this.#isLocked = options.isLocked;
    this.#onStatus = options.onStatus;
  }

  invalidate(): void {
    this.#copyGeneration += 1;
  }

  get busy(): boolean {
    return this.#pendingCopies > 0;
  }

  copy(
    event: MouseEvent,
    candidate: ActiveReport<Report>,
    reviewedField: Report["displayFields"][number],
  ): void {
    this.#copyValue(event, candidate, (live) =>
      live.displayFields.includes(reviewedField) &&
      canCopyField(reviewedField) && typeof reviewedField.value === "string"
        ? translateFieldValue(reviewedField).text
        : null,
    );
  }

  /**
   * Copies a plain-text rendering of the live report. The renderer runs only
   * after every liveness guard passes and receives the live report, so the
   * copied text can never describe a superseded result.
   */
  copyReport(
    event: MouseEvent,
    candidate: ActiveReport<Report>,
    renderReport: (report: Report) => string,
  ): void {
    this.#copyValue(event, candidate, (live) => {
      try {
        return renderReport(live);
      } catch {
        return null;
      }
    });
  }

  #copyValue(
    event: MouseEvent,
    candidate: ActiveReport<Report>,
    resolveValue: (live: Report) => string | null,
  ): void {
    this.#copyGeneration += 1;
    const copyGeneration = this.#copyGeneration;
    const reportGeneration = this.#reports.generation;
    const workGeneration = this.#getWorkGeneration();

    const live = this.#reports.active;
    const value =
      live !== null &&
      !this.#isLocked() &&
      hasTrustedUserActivation(event) &&
      this.#reports.isLive(candidate)
        ? resolveValue(live.report)
        : null;
    if (
      value === null ||
      typeof navigator.clipboard?.writeText !== "function"
    ) {
      this.#settle(
        "failed",
        candidate,
        copyGeneration,
        reportGeneration,
        workGeneration,
      );
      return;
    }

    let write: Promise<void>;
    try {
      write = navigator.clipboard.writeText(value);
    } catch {
      this.#settle(
        "failed",
        candidate,
        copyGeneration,
        reportGeneration,
        workGeneration,
      );
      return;
    }
    this.#pendingCopies += 1;
    void write.then(
      () => {
        this.#settle(
          "copied",
          candidate,
          copyGeneration,
          reportGeneration,
          workGeneration,
        );
      },
      () => {
        this.#settle(
          "failed",
          candidate,
          copyGeneration,
          reportGeneration,
          workGeneration,
        );
      },
    ).finally(() => {
      this.#pendingCopies -= 1;
    });
  }

  #settle(
    status: ClipboardStatus,
    candidate: ActiveReport<Report>,
    copyGeneration: number,
    reportGeneration: number,
    workGeneration: number,
  ): void {
    if (
      copyGeneration !== this.#copyGeneration ||
      reportGeneration !== this.#reports.generation ||
      workGeneration !== this.#getWorkGeneration() ||
      !this.#reports.isLive(candidate)
    ) {
      return;
    }
    this.#onStatus(status);
  }
}
