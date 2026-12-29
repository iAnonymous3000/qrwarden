import { tentativeFormat, type AnalysisReport } from "../analyzer";
import type { ReviewChoice, ReviewReport, Selection } from "../app/reportState";
import type { AnalysisSignalCode, PayloadKind } from "../analyzer/types";
import { COPY } from "../copy";
import { reportAsText, reviewedUrlParts } from "./reportText";

export function kindLabel(report: AnalysisReport): string {
  if (report.kind === "text" && report.signals.some(({ code }) => code === "possible-web-address")) {
    return COPY.signalGlossary["possible-web-address"].title;
  }
  return tentativeFormat(report)?.label ?? COPY.kindLabels[report.kind];
}

export function choicePosition(choice: ReviewChoice, omitSharedRegion = false): string {
  const area = COPY.positionLabels[choice.region];
  if (!choice.needsCell) return area;
  const cell = `${COPY.rowLabel}\u00a0${choice.row}, ${COPY.columnLabel}\u00a0${choice.column}`;
  return omitSharedRegion ? cell : `${area} · ${cell}`;
}

export function chosenCodeLabel(choice: ReviewChoice): string {
  return `${COPY.chosenCode(choice.number, choice.total)} · ${choicePosition(choice)}`;
}

// Compare complete canonical destinations but never expose a path, value or
// fragment in the chooser. Two codes for one identical URL need no warning.
export function sharesHostWithDifferentAddress(report: AnalysisReport, entries: Selection["entries"]): boolean {
  if (!report.canonicalHref) return false;
  const host = firstSite(report)?.host;
  return Boolean(host) && entries.some(({ report: other }) =>
    other?.canonicalHref !== undefined && other.canonicalHref !== report.canonicalHref &&
    firstSite(other)?.host === host,
  );
}

// Copy and its preview must describe the same decision. Rebuild the text
// from the live report at activation, never from expanded UI or the DOM.
export function redactedSummary(report: ReviewReport): string {
  const { status, signals } = reviewFor(report);
  return reportAsText({
    report: { ...report, signals },
    kindLabel: report.choice ? `${kindLabel(report)} · ${chosenCodeLabel(report.choice)}` : kindLabel(report),
    statusHeading: status.heading,
  });
}

// The analyzer records signals in detection order. Explain the reason the
// app refuses to open first, then misleading names and consequential actions.
// Generic network facts must not obscure a more specific reason.
const blockingReasons = [
  "forbidden-authority-character", "malformed-web-url", "unverifiable-host-form", "incomplete-report",
] as const satisfies readonly AnalysisSignalCode[];
const reviewReasons = [
  "confusable-label", "mixed-scripts", "material-browser-rewrite", "hidden-character",
  "link-shortener", "embedded-address", "partial-address",
  "http", "local-or-special-destination", "ip-address", "non-default-port",
] as const satisfies readonly AnalysisSignalCode[];

function webReason(report: AnalysisReport): { body: string; primary?: AnalysisSignalCode } {
  const codes = new Set(report.signals.filter((signal) => signal.level === "review").map((s) => s.code));
  if (codes.has("userinfo") && !codes.has("malformed-web-url")) return { body: COPY.userInfoBody, primary: "userinfo" };
  if (report.actionPolicy === "inspect-only") {
    const block = blockingReasons.find((code) => codes.has(code));
    return block ? { body: COPY.reviewReasons[block], primary: block } : { body: COPY.unavailableLinkBody };
  }
  if (report.hostContext === "loopback") {
    return { body: COPY.loopbackNote, primary: "local-or-special-destination" };
  }
  const reason = reviewReasons.find((code) => codes.has(code));
  if (reason === "local-or-special-destination" && report.hostContext === "example") {
    return { body: COPY.exampleNote, primary: reason };
  }
  return reason ? { body: COPY.reviewReasons[reason], primary: reason } : { body: COPY.noReviewBody };
}

function statusForReport(report: ReviewReport, explainSubdomain: boolean): {
  heading: string;
  body: string;
  tone: "neutral" | "review" | "unavailable";
  primary?: AnalysisSignalCode;
} {
  if (report.kind === "binary") {
    return {
      heading: COPY.rawBytesHeading,
      body: COPY.rawBytesBody,
      tone: "unavailable",
    };
  }
  if (report.kind === "empty") {
    return {
      heading: COPY.emptyHeading,
      body: COPY.emptyBody,
      tone: "neutral",
    };
  }
  if (report.actionPolicy === "inspect-only") {
    if (report.kind === "web-url") {
      return {
        heading: COPY.openingDisabledHeading,
        ...webReason(report),
        tone: "unavailable",
      };
    }
    const request = report.signals.find(({ code }) =>
      code === "possible-sign-in" || code === "possible-device-link" || code === "possible-web-address",
    );
    if (request) {
      return {
        heading: COPY.inspectOnlyHeading,
        body: request.detail,
        primary: request.code,
        tone: "unavailable",
      };
    }
    const notes: Partial<Record<PayloadKind, string>> = COPY.inspectionNotes;
    return {
      heading: COPY.inspectOnlyHeading,
      body: notes[tentativeFormat(report)?.kind ?? report.kind] ?? COPY.inspectOnlyBody,
      tone: "unavailable",
    };
  }
  // The same confirmation applies to every link. Reserve a warning for
  // actual review signals so the ordinary site advice remains useful.
  if (report.signals.some((item) => item.level === "review")) {
    return {
      heading: COPY.reviewHeading,
      ...webReason(report),
      tone: "review",
    };
  }
  const platform = report.signals.find(({ code }) => code === "shared-platform");
  if (platform) {
    return { heading: COPY.noReviewHeading, body: platform.detail, primary: platform.code, tone: "neutral" };
  }
  const suffix = typeof report.hostContext === "object" ? report.hostContext.privateSuffix : null;
  return {
    heading: COPY.noReviewHeading,
    body: suffix && suffix.length <= 40
      ? COPY.sharedSuffixNote(suffix) : explainSubdomain ? COPY.subdomainNote : COPY.noReviewBody,
    tone: "neutral",
  };
}

// Pickers, the decision card and confirmation must all name the same
// recipient. The registrable domain is context, never a host substitute.
export function firstSite(report: AnalysisReport) {
  if (report.kind !== "web-url") return null;
  const field = (id: string) => report.displayFields.find((item) =>
    item.id === id && !item.sensitive && !item.truncated &&
    item.reportPolicy === "safe" && !item.escapedForDisplay,
  )?.value;
  const host = field("ascii-hostname");
  if (!host) return null;
  const unicode = field("unicode-hostname");
  const domain = field("registrable-domain");
  // A terminal DNS dot does not make this a subdomain of itself.
  const parent = domain && host.replace(/\.$/u, "").endsWith(`.${domain}`) ? domain : null;
  return { host, parent, unicode };
}

// Opening needs an intact address summary and a complete, matching host.
// A failed presentation check can restrict the analyzer's decision, never
// promote it. NavigationBroker independently enforces the live capability.
export function reviewFor(report: ReviewReport) {
  const site = firstSite(report);
  const parts = reviewedUrlParts(report);
  let address: URL | null = null;
  if (site && parts && report.canonicalHref) {
    const url = new URL(report.canonicalHref);
    if (url.hostname === site.host && url.href === report.canonicalHref) address = url;
  }
  const canReview = address !== null && !address.username && !address.password;
  const policy = canReview && report.actionPolicy === "confirm-web" ? "confirm-web" : "inspect-only";
  const status = statusForReport(
    policy === report.actionPolicy ? report : { ...report, actionPolicy: policy },
    Boolean(site?.parent && site.host.replace(/\.$/u, "") !== `www.${site.parent}`),
  );
  // The first explanation in the details should match the decision above it.
  const rank = (item: AnalysisReport["signals"][number]) =>
    item.code === status.primary ? 0 : item.level === "review" ? 1 : 2;
  const signals = [...report.signals].sort((a, b) => rank(a) - rank(b));
  return { site, parts, address, policy, status, signals };
}
