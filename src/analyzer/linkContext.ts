import { ANALYZER_LIMITS } from "./limits";
import { createReport, signal } from "./report";
import { parseDelimitedFields } from "./structured";
import type { AnalysisReport, AnalysisSignal } from "./types";

const MAX_SHOWN_HOSTS = 3;

// A literal inner URL can contain escaped separators in its login text.
// Decoding those before parsing the authority can invent a different host.
// Decode an encoded wrapper once, and only if the scheme is not literal.
function addressContainer(value: string): string {
  if (!value.includes("%") || /\bhttps?:\/\//iu.test(value)) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// In #url=https://site.test&lang=en the wrapper field would become part
// of the hostname. Only detach a named field after the last possible login
// separator in this literal authority. Leave paths and encoded data intact.
function literalFragment(value: string): string {
  const authority = /\bhttps?:\/\/[^\\/?#]*/iu.exec(value);
  if (authority === null) return value;
  const boundary = authority[0].indexOf("&", authority[0].lastIndexOf("@") + 1);
  if (boundary < 0 || !/^&[^&=]+=/u.test(authority[0].slice(boundary))) return value;
  return value.slice(0, authority.index + boundary);
}

function* webSources(url: URL): Iterable<string> {
  // Inspect only what follows the outer authority. URLSearchParams already
  // decodes both halves once. A key-only redirect puts the URL in the name.
  yield addressContainer(url.pathname);
  for (const [name, value] of url.searchParams) {
    yield name;
    yield value;
  }

  // Group each literal address up to the next explicit address before
  // deciding whether an ampersand belongs to login text or another field.
  let literal: string | null = null;
  for (const item of url.hash.slice(1).split("&")) {
    const candidate = addressContainer(item);
    if (!/\bhttps?:\/\//iu.test(candidate)) {
      if (literal !== null) literal += "&" + item;
      continue;
    }
    if (literal !== null) yield literalFragment(literal);
    if (candidate === item) {
      literal = item;
    } else {
      literal = null;
      yield candidate;
    }
  }
  if (literal !== null) yield literalFragment(literal);
}

// One pass over explicit web addresses. Do not infer schemes, recursively
// decode parameters, resolve destinations, or turn a candidate into an action.
function candidateHosts(report: AnalysisReport, text: string): string[] {
  if (text.length > ANALYZER_LIMITS.expandedBytes) return [];
  const trimmed = text.trimStart();
  const outer = report.kind === "web-url" ? report.canonicalHref : undefined;
  let sources: Iterable<string>;
  if (outer !== undefined) {
    const next = trimmed.search(/\shttps?:\/\//iu);
    sources = next < 0 ? webSources(new URL(outer)) : [trimmed.slice(next)];
  } else if (report.kind === "web-url" && /\shttps?:\/\//iu.test(trimmed)) {
    // Multiple addresses separated by spaces can fail to parse as one URL.
    // Keep the inspection-only decision and show possible hosts separately.
    sources = [text];
  } else if (report.kind === "sms" || report.kind === "email") {
    // Inspect only the successfully parsed body, never recipients, omitted
    // headers, or the masked source. The parser already decoded it once.
    const body = report.displayFields.find((field) => field.id === "body" && !field.sensitive);
    if (body === undefined) return [];
    sources = [body.actionValue];
  } else if (
    (report.kind === "contact" && /^MECARD:/iu.test(text)) ||
    (report.kind === "custom-uri" && /^MEBKM:/iu.test(text))
  ) {
    // Use the format's actual field boundaries, including escaped semicolons.
    const fields = parseDelimitedFields(text.slice(text.indexOf(":") + 1));
    sources = fields?.map((field) => field.value) ?? [];
  } else if (report.kind === "contact" || report.kind === "calendar") {
    sources = [text.replace(/\r?\n[ \t]/gu, "")];
  } else if (
    (report.kind === "text" && !report.displayFields.some((field) => field.sensitive)) ||
    (report.kind === "custom-uri" && /^URL:/iu.test(text))
  ) {
    sources = [text];
  } else return [];

  // In a decoded URL component even spaces and punctuation can be part of
  // login text before @. Keep the whole candidate until the next address.
  // In prose, accept whitespace-separated links and closing quotation marks.
  const component = outer !== undefined;
  const addresses = component ? /\bhttps?:\/\/.*?(?=\shttps?:\/\/|$)/gisu : /\bhttps?:\/\/\S+/giu;
  const hosts: string[] = [];
  for (const source of sources) {
    for (const match of source.matchAll(addresses)) {
      try {
        const candidate = component ? match[0] : match[0].replace(/[>"']$/u, "");
        const host = new URL(candidate).hostname;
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
    ...report,
    fields: report.displayFields,
    signals: [context, ...report.signals],
    // Extra context can require a review of the original address. It cannot
    // grant permission to open anything previously marked inspect-only.
    actionPolicy: report.actionPolicy === "open-web" ? "confirm-web" : report.actionPolicy,
  });
}
