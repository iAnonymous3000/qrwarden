import { ANALYZER_LIMITS } from "./limits";
import { createReport, signal } from "./report";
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

// Detach named wrapper fields after a literal host. In a fragment like
// #url=https://one.test&email=a@two.test the second field could also be
// login text ending at @. Don't present either guess as the inner host.
function literalFragment(value: string): string {
  const authority = /\bhttps?:\/\/[\\/]*[^\\/?#]*/iu.exec(value);
  if (authority === null) return value;
  const boundary = authority[0].indexOf("&");
  if (boundary < 0) return value;
  const tail = authority[0].slice(boundary);
  if (tail.includes("@") || !/^&[^&=]+=/u.test(tail)) return "";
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

function possibleAddress(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

// In a URL component, even spaces can belong to login text before @.
// In prose, separate neighboring links and trim common closing punctuation.
function collectHosts(hosts: string[], source: string, mode: "component" | "prose"): void {
  const addresses = mode === "component"
    ? /\bhttps?:\/\/.*?(?=\shttps?:\/\/|$)/gisu
    : /\bhttps?:\/\/\S+?(?=\s|[,;]https?:\/\/|$)/giu;
  for (const match of source.matchAll(addresses)) {
    const candidate = mode === "component" ? match[0] : match[0].replace(/[)"'’”>,.;!?]+$/u, "");
    const host = possibleAddress(candidate)?.hostname;
    // Keep only a bounded ASCII hostname. Never retain credentials, ports,
    // paths, queries or fragments from an embedded address.
    if (host && host.length <= 253 && /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*\.?|\[[\da-f:]+\])$/u.test(host)) {
      hosts.push(host);
    }
  }
}

// Do not infer schemes, recursively decode parameters, resolve destinations,
// or turn a candidate into an action.
function candidateHosts(
  report: AnalysisReport,
  text: string,
  addressSources: readonly string[],
): string[] {
  if (text.length > ANALYZER_LIMITS.expandedBytes) return [];
  const hosts: string[] = [];
  if (report.kind !== "web-url") {
    for (const source of addressSources) collectHosts(hosts, source, "prose");
    return hosts;
  }

  const trimmed = text.trimStart();
  const next = trimmed.search(/\shttps?:\/\//iu);
  if (report.canonicalHref === undefined) {
    // Several space-separated links can fail to parse as a single address.
    if (next >= 0) collectHosts(hosts, text, "prose");
    return hosts;
  }

  // A later literal link must not replace earlier hints in the first URL.
  // Scan its components only if the prefix names the same first site. The
  // actual destination always comes from parsing the complete original.
  const outer = new URL(report.canonicalHref);
  const first = next < 0 ? outer : possibleAddress(trimmed.slice(0, next));
  if (first?.origin === outer.origin) {
    for (const source of webSources(first)) collectHosts(hosts, source, "component");
  }
  if (next >= 0) collectHosts(hosts, trimmed.slice(next), "prose");
  return hosts;
}

function linkContext(
  report: AnalysisReport,
  text: string,
  addressSources: readonly string[],
): AnalysisSignal | null {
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

  const hosts = candidateHosts(report, text, addressSources);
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

export function addLinkContext(
  report: AnalysisReport,
  text: string,
  addressSources: readonly string[] = [],
): AnalysisReport {
  const context = linkContext(report, text, addressSources);
  if (context === null) return report;
  return createReport({
    ...report,
    fields: report.displayFields,
    signals: [context, ...report.signals],
  });
}
