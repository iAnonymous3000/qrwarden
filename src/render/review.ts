import type { AnalysisReport } from "../analyzer";
import type { AnalysisSignalCode, PayloadKind } from "../analyzer/types";
import { COPY } from "../copy";
import { reviewedUrlParts } from "./reportText";

export function kindLabel(report: AnalysisReport): string {
  return COPY.kindLabels[report.kind];
}

// The analyzer records signals in detection order. Explain the reason the
// app refuses to open first, then misleading names and consequential actions.
// Generic network facts must not obscure a more specific reason.
const blockingReasons = [
  "forbidden-authority-character", "malformed-web-url", "unverifiable-host-form", "incomplete-report",
] as const satisfies readonly AnalysisSignalCode[];
const reviewReasons = [
  "confusable-label", "mixed-scripts", "material-browser-rewrite", "hidden-character",
  "possible-sign-in", "possible-device-link", "link-shortener", "embedded-address",
  "http", "local-or-special-destination", "ip-address", "non-default-port",
] as const satisfies readonly AnalysisSignalCode[];

function webReason(report: AnalysisReport): string {
  const codes = new Set(report.signals.filter((signal) => signal.level === "review").map((s) => s.code));
  if (codes.has("userinfo") && !codes.has("malformed-web-url")) return COPY.userInfoBody;
  if (report.actionPolicy === "inspect-only") {
    const block = blockingReasons.find((code) => codes.has(code));
    return block ? COPY.reviewReasons[block] : COPY.unavailableLinkBody;
  }
  if (report.displayFields.some((field) => field.id === "destination-category" &&
    (field.value === "Loopback" || field.value === "Loopback Address" || field.value === "Localhost"))) {
    return COPY.loopbackNote;
  }
  const reason = reviewReasons.find((code) => codes.has(code));
  return reason ? COPY.reviewReasons[reason] : COPY.noReviewBody;
}

function statusForReport(report: AnalysisReport): {
  heading: string;
  body: string;
  tone: "neutral" | "review" | "unavailable";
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
        body: webReason(report),
        tone: "unavailable",
      };
    }
    const notes: Partial<Record<PayloadKind, string>> = COPY.inspectionNotes;
    return {
      heading: COPY.inspectOnlyHeading,
      body: notes[report.kind] ?? COPY.inspectOnlyBody,
      tone: "unavailable",
    };
  }
  if (report.actionPolicy === "confirm-web") {
    return {
      heading: COPY.reviewHeading,
      body: webReason(report),
      tone: "review",
    };
  }
  return {
    heading: COPY.noReviewHeading,
    body: COPY.noReviewBody,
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
  const parent = domain && domain !== "Not available" && domain !== host ? domain : null;
  return { host, parent, unicode };
}

// Opening needs an intact address summary and a complete, matching host.
// A failed presentation check can restrict the analyzer's decision, never
// promote it. NavigationBroker independently enforces the live capability.
export function reviewFor(report: AnalysisReport) {
  const site = firstSite(report);
  const parts = reviewedUrlParts(report);
  let address: URL | null = null;
  if (site && parts && report.canonicalHref) {
    const url = new URL(report.canonicalHref);
    if (url.hostname === site.host && url.href === report.canonicalHref) address = url;
  }
  const canOpen = address !== null && !address.username && !address.password;
  const policy = canOpen ? report.actionPolicy : "inspect-only";
  const status = statusForReport(
    policy === report.actionPolicy ? report : { ...report, actionPolicy: policy },
  );
  return { site, parts, address, policy, status };
}
