import { toUnicodeDomain } from "./idna";
import { ANALYZER_LIMITS, ReportFields } from "./limits";
import { isSharedPublishingHost, matchLinkShortener } from "./linkServices";
import { registrableDomain } from "./publicSuffix";
import { createReport, signal } from "./report";
import type { AnalysisReport, AnalysisSignal } from "./types";

const MAX_SHOWN_HOSTS = 3;

// A whole, simple domain and optional decimal port can resemble a URI scheme
// (example.org:8080). Keep the same privacy as an unknown app link. Never
// supply a protocol, parse the text as a URL or search inside other payloads.
export function possibleWebAddress(text: string): AnalysisReport | null {
  if (text.length > ANALYZER_LIMITS.expandedBytes) return null;
  const match = /^([A-Za-z0-9.-]{3,253})(?::([1-9]\d{0,4}))?([/?#][A-Za-z0-9._~/?#&=+%-]*)?$/u.exec(text);
  if (!match?.[1]) return null;
  const host = match[1].toLowerCase();
  const [, , port, tail] = match;
  if (port && Number(port) > 65535) return null;
  if (!host.includes(".") || host.endsWith(".") || toUnicodeDomain(host) !== host) return null;
  const domain = registrableDomain(host);
  if (domain.section === "default" || !domain.registrableDomain) return null;

  // Real suffixes also occur in filenames (report.zip, notes.md). Require a
  // more specific cue than the suffix alone, even in a single line of text.
  const short = matchLinkShortener(host) !== null;
  const shared = isSharedPublishingHost(host);
  const www = host.startsWith("www.") && host !== domain.registrableDomain;
  if (!port && !tail && !www && !short && !shared) return null;

  const note = short
    ? " This name has been used for short links. The final destination is unknown."
    : shared ? " Different people can publish on this service." : "";
  const hint = signal("possible-web-address", "context", "Possible web address",
    "There’s no HTTP or HTTPS prefix. QRWarden won’t add one or open this text." + note);
  const fields = new ReportFields();
  fields.add("text", "Text", text, { sensitive: true, masked: true, collapsed: true });
  return createReport({ kind: "text", fields: fields.value, signals: [{ ...hint, privateHosts: [host] }] });
}

// A literal inner URL can contain escaped separators in its login text.
// Decoding those before parsing the authority can invent a different host.
// A non-ASCII prefix ends in a percent escape after URL serialization.
// Its last hex digit must not hide the boundary before the literal scheme.
function literalAddress(value: string): string | null {
  const scheme = /(?:\b|%[\da-f]{2})https?:\/\//iu.exec(value);
  if (!scheme) return null;
  return value.slice(scheme.index + (scheme[0].startsWith("%") ? 3 : 0));
}

// Decode an encoded wrapper once, and only if the scheme is not literal.
function decodedWrapper(value: string): string {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// Detach named wrapper fields after a literal host. In a fragment like
// #url=https://one.test&email=a@two.test the second field could also be
// login text ending at @. A null source preserves the possible address
// without presenting either guess as the inner host.
function literalFragment(value: string): string | null {
  const authority = /\bhttps?:\/\/[\\/]*[^\\/?#]*/iu.exec(value);
  if (authority === null) return value;
  const boundary = authority[0].indexOf("&");
  if (boundary < 0) return value;
  if (/^https?:\/\/[\\/]*$/iu.test(authority[0].slice(0, boundary))) return "";
  const tail = authority[0].slice(boundary);
  if (tail.includes("@") || !/^&[^&=]+=/u.test(tail)) return null;
  return value.slice(0, authority.index + boundary);
}

function* webSources(url: URL): Iterable<string | null> {
  // Inspect only what follows the outer authority. URLSearchParams already
  // decodes both halves once. A key-only redirect puts the URL in the name.
  yield literalAddress(url.pathname) ?? decodedWrapper(url.pathname);
  for (const [name, value] of url.searchParams) {
    yield name;
    yield value;
  }

  // Group each literal address up to the next explicit address before
  // deciding whether an ampersand belongs to login text or another field.
  let literal: string | null = null;
  for (const item of url.hash.slice(1).split("&")) {
    const raw = literalAddress(item);
    const candidate = raw ?? decodedWrapper(item);
    if (!/\bhttps?:\/\//iu.test(candidate)) {
      if (literal !== null) literal += "&" + item;
      continue;
    }
    if (literal !== null) yield literalFragment(literal);
    if (raw !== null) {
      literal = raw;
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

// An explicit address can warrant a notice even if its host is ambiguous
// or unsuitable for a private preview. Keep only the fact in that case.
interface AddressHints {
  readonly hosts: string[];
  unnamed: boolean;
}

// In a URL component, even spaces can belong to login text before @.
// In prose, separate neighboring links and trim common closing punctuation.
function collectHints(hints: AddressHints, source: string | null, mode: "component" | "prose"): void {
  if (source === null) {
    hints.unnamed = true;
    return;
  }
  const addresses = mode === "component"
    ? /\bhttps?:\/\/.*?(?=\shttps?:\/\/|$)/gisu
    : /\bhttps?:\/\/\S+?(?=\s|[,;]https?:\/\/|$)/giu;
  for (const match of source.matchAll(addresses)) {
    const candidate = mode === "component" ? match[0] : match[0].replace(/[)"'’”>,.;!?]+$/u, "");
    const host = possibleAddress(candidate)?.hostname;
    // Keep only a bounded ASCII hostname. Never retain credentials, ports,
    // paths, queries or fragments from an embedded address.
    if (host && host.length <= 253 && /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*\.?|\[[\da-f:]+\])$/u.test(host)) {
      hints.hosts.push(host);
    } else if (/^https?:\/\/[\\/]*[^\s\\/?#]/iu.test(candidate)) {
      hints.unnamed = true;
    }
  }
}

// Do not infer schemes, recursively decode parameters, resolve destinations,
// or turn a candidate into an action.
function addressHints(
  report: AnalysisReport,
  text: string,
  addressSources: readonly string[],
): AddressHints {
  const hints: AddressHints = { hosts: [], unnamed: false };
  if (text.length > ANALYZER_LIMITS.expandedBytes) return hints;
  if (report.kind !== "web-url") {
    for (const source of addressSources) collectHints(hints, source, "prose");
    return hints;
  }

  const trimmed = text.trimStart();
  const next = trimmed.search(/\shttps?:\/\//iu);
  if (report.canonicalHref === undefined) {
    // Several space-separated links can fail to parse as a single address.
    if (next >= 0) collectHints(hints, text, "prose");
    return hints;
  }

  // A later literal link must not replace earlier hints in the first URL.
  // Scan its components only if the prefix names the same first site. The
  // actual destination always comes from parsing the complete original.
  const outer = new URL(report.canonicalHref);
  const first = next < 0 ? outer : possibleAddress(trimmed.slice(0, next));
  if (first?.origin === outer.origin) {
    for (const source of webSources(first)) collectHints(hints, source, "component");
  }
  if (next >= 0) collectHints(hints, trimmed.slice(next), "prose");
  return hints;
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

  const { hosts, unnamed } = addressHints(report, text, addressSources);
  if (hosts.length === 0 && !unnamed) return null;
  const omitted = Math.max(0, hosts.length - MAX_SHOWN_HOSTS);
  const description = report.kind === "web-url" && report.canonicalHref !== undefined
    ? "The link contains another possible address. This does not establish a redirect."
    : "This code also contains a possible web address. QRWarden will not open it.";
  const note = omitted ? ` The preview omits ${omitted} more ${omitted === 1 ? "address" : "addresses"}.` : "";
  const uncertain = unnamed ? " At least one possible address has no reliable site preview." : "";
  const warning = signal("embedded-address", "review", "Web address inside the code", description + note + uncertain);
  return hosts.length ? { ...warning, privateHosts: hosts.slice(0, MAX_SHOWN_HOSTS) } : warning;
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
