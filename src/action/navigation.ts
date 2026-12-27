import {
  type ActiveReport,
  type ReportForActions,
  ReportStore,
} from "../app/reportState";
import { hasTrustedUserActivation } from "./userActivation";

const openConfirmationBrand: unique symbol = Symbol(
  "qrwarden.open-confirmation",
);

export interface OpenConfirmation<
  Report extends ReportForActions = ReportForActions,
> {
  readonly [openConfirmationBrand]: true;
  readonly reportGeneration: number;
  readonly confirmationGeneration: number;
  readonly activeReport: ActiveReport<Report>;
  readonly canonicalHref: string;
}

export type NavigationFailure = "link-changed" | "locked";

export class NavigationBroker<Report extends ReportForActions> {
  readonly #reports: ReportStore<Report>;
  readonly #onFailure: (failure: NavigationFailure) => void;
  readonly #isLocked: () => boolean;
  readonly #usedGestures = new WeakSet<MouseEvent>();
  #generation = 0;
  #liveConfirmation: OpenConfirmation<Report> | null = null;

  constructor(
    reports: ReportStore<Report>,
    onFailure: (failure: NavigationFailure) => void,
    isLocked: () => boolean,
  ) {
    this.#reports = reports;
    this.#onFailure = onFailure;
    this.#isLocked = isLocked;
  }

  get confirmation(): OpenConfirmation<Report> | null {
    return this.#liveConfirmation;
  }

  beginConfirmation(
    event: MouseEvent,
    candidate: ActiveReport<Report>,
  ): OpenConfirmation<Report> | null {
    if (this.#isLocked()) {
      this.#fail("locked");
      return null;
    }
    if (
      !this.#reports.isLive(candidate) ||
      candidate.report.actionPolicy !== "confirm-web" ||
      candidate.report.canonicalHref === undefined ||
      !this.#takeGesture(event)
    ) {
      this.#fail();
      return null;
    }

    this.#generation += 1;
    const confirmation = Object.freeze({
      [openConfirmationBrand]: true as const,
      reportGeneration: this.#reports.generation,
      confirmationGeneration: this.#generation,
      activeReport: candidate,
      canonicalHref: candidate.report.canonicalHref,
    });
    this.#liveConfirmation = confirmation;
    return confirmation;
  }

  clearConfirmation(): void {
    this.#generation += 1;
    this.#liveConfirmation = null;
  }

  openReviewedLink(
    event: MouseEvent,
    candidate: ActiveReport<Report>,
    confirmation: OpenConfirmation<Report> | null,
  ): void {
    if (this.#isLocked()) {
      this.#fail("locked");
      return;
    }
    if (
      !this.#reports.isLive(candidate) ||
      candidate.report.actionPolicy !== "confirm-web" ||
      confirmation === null ||
      confirmation !== this.#liveConfirmation ||
      confirmation.activeReport !== candidate ||
      confirmation.reportGeneration !== this.#reports.generation ||
      confirmation.confirmationGeneration !== this.#generation ||
      confirmation.canonicalHref !== candidate.report.canonicalHref ||
      !this.#takeGesture(event)
    ) {
      this.#fail();
      return;
    }

    const expectedHref = confirmation.canonicalHref;
    let parsed: URL;
    try {
      parsed = new URL(expectedHref);
    } catch {
      this.#fail();
      return;
    }

    if (
      (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
      parsed.hostname.length === 0 ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.href !== expectedHref
    ) {
      this.#fail();
      return;
    }

    const anchor = document.createElement("a");
    try {
      anchor.href = parsed.href;
      if (anchor.href !== expectedHref) {
        this.#fail();
        return;
      }
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.referrerPolicy = "no-referrer";
      anchor.hidden = true;

      if (confirmation !== this.#liveConfirmation) {
        this.#fail();
        return;
      }
      this.clearConfirmation();
      document.body.append(anchor);
      anchor.click();
    } finally {
      anchor.remove();
    }
  }

  // An event that requested the dialog cannot also authorize navigation.
  // Weak keys avoid retaining the initiating control after dismissal.
  #takeGesture(event: MouseEvent): boolean {
    if (!hasTrustedUserActivation(event) || this.#usedGestures.has(event)) return false;
    this.#usedGestures.add(event);
    return true;
  }

  #fail(failure: NavigationFailure = "link-changed"): void {
    this.clearConfirmation();
    this.#onFailure(failure);
  }
}
