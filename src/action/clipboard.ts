import {
  type ActiveReport,
  type ReportForActions,
  ReportStore,
} from "../app/reportState";
import { hasTrustedUserActivation } from "./userActivation";
import type { DisplayField } from "../analyzer/types";

export type ClipboardStatus = "copied" | "failed" | "waiting" | "busy" | "retry";

interface CopyReceipt {
  readonly fieldId: string | null;
  readonly reportGeneration: number;
  readonly workGeneration: number;
  readonly blocked: boolean;
}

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
  readonly onStatus: (status: ClipboardStatus, fieldId: string | null) => void;
}

export class ClipboardBroker<Report extends ReportForClipboardActions> {
  readonly #reports: ReportStore<Report>;
  readonly #getWorkGeneration: () => number;
  readonly #isLocked: () => boolean;
  readonly #onStatus: ClipboardBrokerOptions<Report>["onStatus"];
  #writing = false;
  #receipt: CopyReceipt | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: ClipboardBrokerOptions<Report>) {
    this.#reports = options.reports;
    this.#getWorkGeneration = options.getWorkGeneration;
    this.#isLocked = options.isLocked;
    this.#onStatus = options.onStatus;
  }

  invalidate(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#receipt = null;
  }

  get busy(): boolean {
    return this.#writing;
  }

  copy(
    event: MouseEvent,
    candidate: ActiveReport<Report>,
    reviewedField: Report["displayFields"][number],
  ): void {
    this.#copyValue(event, candidate, reviewedField.id, (live) =>
      live.displayFields.includes(reviewedField) &&
      canCopyField(reviewedField) && typeof reviewedField.value === "string"
        ? reviewedField.value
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
    this.#copyValue(event, candidate, null, (live) => {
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
    fieldId: string | null,
    resolveValue: (live: Report) => string | null,
  ): void {
    if (!this.#reports.isLive(candidate)) return;
    if (this.#isLocked() || !hasTrustedUserActivation(event)) {
      this.#onStatus("failed", fieldId);
      return;
    }
    const reportGeneration = this.#reports.generation;
    const workGeneration = this.#getWorkGeneration();
    const previous = this.#receipt;
    this.invalidate();

    // A submitted system write is not cancelable. Never start a competing
    // write or save a request to replay without a fresh user gesture.
    if (this.#writing) {
      const same = previous !== null && !previous.blocked && previous.fieldId === fieldId &&
        previous.reportGeneration === reportGeneration && previous.workGeneration === workGeneration;
      this.#receipt = { fieldId, reportGeneration, workGeneration, blocked: !same };
      this.#onStatus(same ? "waiting" : "busy", fieldId);
      return;
    }
    const value = resolveValue(candidate.report);
    let write: Promise<void>;
    try {
      // Access can be denied by the property getter or by the write itself.
      if (value === null) throw new TypeError("No reviewed value");
      write = navigator.clipboard.writeText(value);
    } catch {
      this.#onStatus("failed", fieldId);
      return;
    }
    this.#writing = true;
    this.#receipt = { fieldId, reportGeneration, workGeneration, blocked: false };
    this.#timer = setTimeout(() => this.#notify("waiting"), 500);
    void write.then(() => this.#finish("copied"), () => this.#finish("failed"));
  }

  #finish(status: "copied" | "failed"): void {
    this.#writing = false;
    this.#notify(this.#receipt?.blocked ? "retry" : status);
    this.invalidate();
  }

  #notify(status: ClipboardStatus): void {
    // Keep only the identity of the latest attempt. A slow write must not
    // keep a dismissed report alive or announce success on another scan.
    const receipt = this.#receipt;
    if (receipt !== null && receipt.reportGeneration === this.#reports.generation &&
        receipt.workGeneration === this.#getWorkGeneration() && !this.#isLocked()) {
      this.#onStatus(status, receipt.fieldId);
    }
  }
}
