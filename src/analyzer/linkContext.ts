import { ANALYZER_LIMITS } from "./limits";
import { createReport, signal } from "./report";
import type { AnalysisReport, AnalysisSignal } from "./types";

const MAX_SHOWN_HOSTS = 3;

// One pass over explicit web addresses. Do not infer schemes, recursively
// decode parameters, resolve destinations, or turn a candidate into an action.
function candidateHosts(report: AnalysisReport, text: string): string[] {
  if (text.length > ANALYZER_LIMITS.expandedBytes) return [];
  const trimmed = text.trimStart();
  let sources: Iterable<string>;
  if (report.kind === "web-url" && report.canonicalHref !== undefined) {
    // URLSearchParams decodes the value once. Never scan the outer origin.
    const params = new URL(report.canonicalHref).searchParams;
    const next = trimmed.search(/\shttps?:\/\//iu);
    sources = next < 0 ? params.values() : [trimmed.slice(next)];
  } else if (report.kind === "web-url" && /\shttps?:\/\//iu.test(trimmed)) {
    // Multiple addresses separated by spaces can fail to parse as one URL.
    // Keep the inspection-only decision and show possible hosts separately.
    sources = [text];
  } else if (report.kind === "contact" || report.kind === "calendar") {
    sources = [text.replace(/\r?\n[ \t]/gu, "")];
  } else if (
    (report.kind === "text" && !report.displayFields.some((field) => field.sensitive)) ||
    (report.kind === "custom-uri" && /^(?:URL|MEBKM):/iu.test(text))
  ) {
    sources = [text];
  } else return [];

  const hosts: string[] = [];
  for (const source of sources) {
    for (const match of source.matchAll(/\bhttps?:\/\/[^\s<>"'\\;]+/giu)) {
      try {
        const host = new URL(match[0]).hostname;
        // Keep only a bounded ASCII hostname, with no credentials, path,
        // port, query or fragment. Ambiguous punctuation stays in the source.
        if (host.length <= 253 && /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*\.?|\[[\da-f:]+\])$/u.test(host)) {
          hosts.push(host);
        }
      } catch {
        // Prose can contain URL-like fragments that do not name a host.
      }
    }
  }
  return hosts;
}

function linkContext(report: AnalysisReport, text: string): AnalysisSignal | null {
  // These are literal prefixes, not validation of a request or of the app
  // that would handle it. Never examine or display the parameter values.
  if (report.kind === "custom-uri") {
    if (/^tg:\/\/login(?:[?#]|$)/iu.test(text)) {
      return signal("possible-sign-in", "review", "Possible sign-in request",
        "This may ask you to sign in to Telegram. Only approve a sign-in you started.");
    }
    if (/^sgnl:\/\/linkdevice(?:[?#]|$)/iu.test(text)) {
      return signal("possible-device-link", "review", "Possible device link",
        "This may ask you to link a device to Signal. Only approve a device you are setting up.");
    }
  }

  const hosts = candidateHosts(report, text);
  if (hosts.length === 0) return null;
  const omitted = Math.max(0, hosts.length - MAX_SHOWN_HOSTS);
  const description = report.kind === "web-url" && report.canonicalHref !== undefined
    ? "The link contains another possible address. This does not establish a redirect."
    : "This code also contains a possible web address. QRWarden will not open it.";
  const note = omitted ? ` The preview omits ${omitted} more ${omitted === 1 ? "address" : "addresses"}.` : "";
  return {
    ...signal("embedded-address", "review", "Web address inside the code", description + note),
    privateHosts: hosts.slice(0, MAX_SHOWN_HOSTS),
  };
}

export function addLinkContext(report: AnalysisReport, text: string): AnalysisReport {
  const context = linkContext(report, text);
  if (context === null) return report;
  return createReport({
    kind: report.kind,
    fields: report.displayFields,
    signals: [context, ...report.signals],
    limitations: report.limitations,
    // Extra context can require a review of the original address. It cannot
    // grant permission to open anything previously marked inspect-only.
    actionPolicy: report.actionPolicy === "open-web" ? "confirm-web" : report.actionPolicy,
    ...(report.canonicalHref === undefined ? {} : { canonicalHref: report.canonicalHref }),
  });
}
