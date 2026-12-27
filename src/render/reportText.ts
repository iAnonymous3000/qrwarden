import { urlDelimiterPresence, type AnalysisReport, type DisplayField } from "../analyzer";
import { COPY } from "../copy";

export interface ReportTextInput {
  readonly report: AnalysisReport;
  readonly kindLabel: string;
  readonly statusHeading: string;
}

function fieldCount(field: DisplayField): number | null {
  return field.count !== undefined &&
    Number.isSafeInteger(field.count) &&
    field.count >= 0
    ? field.count
    : null;
}

function isUrlNamesField(report: AnalysisReport, field: DisplayField): boolean {
  return report.kind === "web-url" &&
    (field.id === "query-names" || field.id === "fragment-names");
}

function urlNamesReportValue(field: DisplayField): string {
  const count = fieldCount(field);
  if (count === null) return COPY.reportHiddenValue;
  if (count > 0) {
    return field.reportValue === `Count: ${count}`
      ? COPY.reportUrlEntriesHidden(count)
      : COPY.reportHiddenValue;
  }
  if (field.value !== "None" && field.value !== "Present (empty)") {
    return COPY.reportHiddenValue;
  }
  return field.reportValue === field.value
    ? field.value
    : COPY.reportHiddenValue;
}

function urlPathReportValue(field: DisplayField): string {
  const count = fieldCount(field);
  if (count === null) return COPY.reportHiddenValue;
  if (count > 0) return `/${COPY.reportPathSegmentsHidden(count)}`;

  // A zero-segment path can contain separators only. Use the analyzer-owned
  // replacement, not the original display value, and fail closed on drift.
  const safePath = field.reportValue;
  return safePath !== undefined && /^\/+$/u.test(safePath)
    ? safePath
    : COPY.reportHiddenValue;
}

/**
 * The reviewed address, split into the four spans the result view renders
 * separately. `origin` and `path` are analyzer-checked evidence; `query` and
 * `fragment` may carry QRWarden's own redaction placeholders. Joining them
 * with no separator reproduces the on-screen summary. Confirmation separately
 * shows the full canonical address behind an explicit review action.
 */
export interface UrlSummaryParts {
  readonly origin: string;
  readonly path: string;
  readonly query: string;
  readonly fragment: string;
}

export function joinUrlSummary(parts: UrlSummaryParts): string {
  return parts.origin + parts.path + parts.query + parts.fragment;
}

function safeOriginalUrlSummary(
  report: AnalysisReport,
  field: DisplayField,
): UrlSummaryParts | null {
  if (report.canonicalHref === undefined || field.reportValue === undefined) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(report.canonicalHref);
  } catch {
    return null;
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.hostname === "" ||
    parsed.origin !== field.reportValue
  ) {
    return null;
  }
  const delimiters = urlDelimiterPresence(parsed);

  const pathField = report.displayFields.find((candidate) => candidate.id === "path");
  if (pathField === undefined) return null;
  const pathCount = fieldCount(pathField);
  const canonicalPathCount = parsed.pathname
    .split("/")
    .filter((part) => part !== "").length;
  if (pathCount === null || pathCount !== canonicalPathCount) {
    return null;
  }
  const safePath = urlPathReportValue(pathField);
  if (safePath === COPY.reportHiddenValue) return null;

  const queryField = report.displayFields.find(
    (candidate) => candidate.id === "query-names",
  );
  const queryCount = queryField === undefined ? null : fieldCount(queryField);
  const canonicalQueryCount = Array.from(parsed.searchParams).length;
  if (
    queryCount === null ||
    queryCount !== canonicalQueryCount ||
    queryField === undefined ||
    urlNamesReportValue(queryField) === COPY.reportHiddenValue
  ) {
    return null;
  }
  if (canonicalQueryCount === 0) {
    const expected = delimiters.query ? "Present (empty)" : "None";
    if (queryField?.value !== expected) return null;
  }

  if (parsed.hash !== "") {
    const fragmentText = parsed.hash.slice(1);
    if (fragmentText.includes("=") || fragmentText.includes("&")) {
      const fragmentField = report.displayFields.find(
        (candidate) => candidate.id === "fragment-names",
      );
      const fragmentCount =
        fragmentField === undefined ? null : fieldCount(fragmentField);
      const canonicalFragmentCount = Array.from(
        new URLSearchParams(fragmentText),
      ).length;
      if (fragmentCount === null || fragmentCount !== canonicalFragmentCount) {
        return null;
      }
      if (
        fragmentField === undefined ||
        urlNamesReportValue(fragmentField) === COPY.reportHiddenValue
      ) {
        return null;
      }
    } else if (
      !report.displayFields.some(
        (candidate) => candidate.id === "fragment" && candidate.value === "Present",
      )
    ) {
      return null;
    }
  } else {
    const fragmentField = report.displayFields.find(
      (candidate) => candidate.id === "fragment",
    );
    const expected = delimiters.fragment ? "Present (empty)" : "Not present";
    if (fragmentField?.value !== expected) return null;
  }

  return {
    origin: parsed.origin,
    path: safePath,
    query:
      parsed.search === ""
        ? delimiters.query
          ? "?"
          : ""
        : `?${COPY.reportQueryHidden}`,
    fragment:
      parsed.hash === ""
        ? delimiters.fragment
          ? "#"
          : ""
        : `#${COPY.reportFragmentHidden}`,
  };
}

/**
 * Returns the analyzer-checked, redacted address summary suitable for an
 * always-visible result card. The complete canonical URL remains reserved for
 * the explicit open confirmation.
 */
export function reviewedUrlParts(
  report: AnalysisReport,
): UrlSummaryParts | null {
  if (report.kind !== "web-url") return null;
  const original = report.displayFields.find(
    (candidate) => candidate.id === "original",
  );
  if (original === undefined || original.reportPolicy !== "safe") return null;
  return safeOriginalUrlSummary(report, original);
}

export function reviewedUrlSummary(report: AnalysisReport): string | null {
  const parts = reviewedUrlParts(report);
  return parts === null ? null : joinUrlSummary(parts);
}

function reportFieldValue(report: AnalysisReport, field: DisplayField): string {
  if (field.sensitive || field.reportPolicy !== "safe") {
    return COPY.reportHiddenValue;
  }
  if (isUrlNamesField(report, field)) return urlNamesReportValue(field);
  if (report.kind === "web-url" && field.id === "path") {
    return urlPathReportValue(field);
  }
  if (report.kind === "web-url" && field.id === "original") {
    const parts = safeOriginalUrlSummary(report, field);
    return parts === null ? COPY.reportHiddenValue : joinUrlSummary(parts);
  }
  return field.reportValue ?? field.value;
}

// Other apps may recognize even a bare hostname or the front of a redacted
// URL as a link. Format the reviewed web evidence for sharing only. Leave
// sentence-ending periods and the analyzer version alone. No convention
// can control what another app does with pasted text.
function forSharing(report: AnalysisReport, value: string): string {
  if (report.kind !== "web-url") return value;
  return value
    .replace(/\b(https?):\/\//giu, (_, protocol: string) => protocol.toUpperCase() + " · ")
    .replace(/\.(?=\S)/gu, "[.]");
}

/**
 * Renders the reviewed report as plain text for a user-initiated copy, e.g.
 * to forward a suspicious code to a security team. The report carries
 * structural evidence only: sensitive and fail-closed fields are never
 * included, regardless of the on-screen reveal state. Every exported field
 * must be explicitly marked safe by its analyzer call site.
 */
export function reportAsText(input: ReportTextInput): string {
  const { report } = input;
  const lines: string[] = [
    COPY.reportTitle,
    `${COPY.reportKindLabel}: ${input.kindLabel}`,
    `${COPY.reportStatusLabel}: ${input.statusHeading}`,
  ];

  const appendField = (field: DisplayField): void => {
    const value = reportFieldValue(report, field);
    const displayedValue = field.value;
    const addressSummary = report.kind === "web-url" && field.id === "original";
    const label = addressSummary ? COPY.reportAddressSummary : field.label;
    lines.push(`- ${label}: ${forSharing(report, value)}`);
    if (addressSummary && report.signals.some((signal) => signal.code === "userinfo")) {
      lines.push(`  ${COPY.reportBeforeAtHidden}`);
    }
    if (
      value !== COPY.reportHiddenValue &&
      !isUrlNamesField(report, field) &&
      field.omittedCount !== undefined &&
      field.omittedCount > 0
    ) {
      // The on-screen review discloses this omission, so the forwarded
      // report must disclose it too rather than read as complete evidence.
      lines.push(`  ${COPY.omittedFromDisplay(field.omittedCount, field.count)}`);
    }
    // `truncated` describes the bounded on-screen field. A copied report may
    // instead contain a complete analyzer-owned replacement or reconstructed
    // URL summary, so attach this note only when that bounded display value is
    // the value actually exported.
    if (
      field.truncated &&
      value !== COPY.reportHiddenValue &&
      value === displayedValue
    ) {
      lines.push(`  ${COPY.reportTruncatedNote}`);
    }
  };

  // Match the on-screen hierarchy even when a report has many signals.
  const first = report.kind === "web-url"
    ? report.displayFields.find((field) => field.id === "ascii-hostname")
    : undefined;
  if (first) {
    appendField(first);
    lines.push(COPY.reportSiteDots);
  }

  if (report.signals.length > 0) {
    lines.push(`${COPY.reportSignalsLabel}:`);
    for (const signal of report.signals) {
      const level =
        signal.level === "review" ? COPY.signalNeedsReview : COPY.signalContext;
      lines.push(forSharing(report, `- [${level}] ${signal.title}: ${signal.detail}`));
    }
  }

  lines.push(`${COPY.contentsHeading}:`);
  for (const field of report.displayFields) {
    if (field !== first) appendField(field);
  }

  lines.push(...report.limitations);
  lines.push(`${COPY.analyzerLabel}: ${report.analyzerVersion}`);
  return lines.join("\n");
}
