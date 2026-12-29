import { forbiddenCharacters, hasAsciiConfusableLabel, isForbiddenCharacter, writingSystemIssue } from "./characters";
import { classifyIp, classifyLocalHostname } from "./ip";
import { toAsciiDomain, toUnicodeDomain } from "./idna";
import { ANALYZER_LIMITS, type FieldOptions, ReportFields } from "./limits";
import { isSharedPublishingHost, matchLinkShortener } from "./linkServices";
import { registrableDomain } from "./publicSuffix";
import { createReport, signal } from "./report";
import type { AnalysisReport, AnalysisSignal } from "./types";
import { isGraphic } from "./unicodeData";

interface LexicalAuthority {
  readonly prefix: string;
  readonly rawAuthority: string;
  readonly suffix: string;
}

function lexicalAuthority(original: string): LexicalAuthority | null {
  // Browsers skip the entire initial slash and backslash run in a special
  // URL. Stopping at two can mistake the actual host for a path. If the
  // browser must remove controls to assemble the separator, we cannot use
  // that boundary to locate them in the unmodified source.
  const prefix = /^https?:[\\/]{2,}/i.exec(original)?.[0];
  if (prefix === undefined) return null;
  const rest = original.slice(prefix.length);
  if (/^[\t\n\r]+[\\/]/u.test(rest)) return null;
  const boundaryIndex = rest.search(/[\\/?#]/);
  if (boundaryIndex < 0) {
    return { prefix, rawAuthority: rest, suffix: "" };
  }
  return {
    prefix,
    rawAuthority: rest.slice(0, boundaryIndex),
    suffix: rest.slice(boundaryIndex),
  };
}

interface RawHostPort {
  readonly host: string;
  readonly port: string | null;
}

function rawHostPort(rawAuthority: string): RawHostPort {
  const afterUserinfo = rawAuthority.slice(rawAuthority.lastIndexOf("@") + 1);
  if (afterUserinfo.startsWith("[")) {
    const close = afterUserinfo.indexOf("]");
    if (close >= 0) {
      const rest = afterUserinfo.slice(close + 1);
      return {
        host: afterUserinfo.slice(0, close + 1),
        port: /^:[0-9]+$/.test(rest) ? rest.slice(1) : null,
      };
    }
  }
  const colon = afterUserinfo.lastIndexOf(":");
  if (colon >= 0 && /^[0-9]+$/.test(afterUserinfo.slice(colon + 1))) {
    return {
      host: afterUserinfo.slice(0, colon),
      port: afterUserinfo.slice(colon + 1),
    };
  }
  return { host: afterUserinfo, port: null };
}

/** Locate an @ only when the original spelling actually contains the
 * reviewed ASCII host. Reuse the same authority boundaries as analysis.
 * Never infer it from an @ in the path, query or fragment. */
export function loginSeparator(display: string, asciiHostname: string): number | null {
  const lexical = lexicalAuthority(display);
  if (!lexical) return null;
  const index = lexical.rawAuthority.lastIndexOf("@");
  const { host } = rawHostPort(lexical.rawAuthority);
  if (index < 0 || !host || host.length !== asciiHostname.length ||
      host.toLowerCase() !== asciiHostname) return null;
  return lexical.prefix.length + index;
}

function normalizePercentHex(value: string): string {
  return value.replace(/%[0-9a-f]{2}/gi, (match) => match.toUpperCase());
}

// Compare only the routine UTF-8 serialization of visible text after the
// authority. Keep the original separators, escapes and dot segments intact.
// Some graphic code points are invisible (e.g. variation selectors and the
// braille blank). Keep warning on these and on replacement characters.
function encodeGraphicText(suffix: string): string {
  // Allow a single ASCII space between words in the same path segment.
  // Leave segment edges, repeated spaces, queries and fragments untouched.
  // Non-ASCII neighbors still have to pass the graphic checks below.
  if (suffix.includes(" ") && !/ https?:\/\//iu.test(suffix)) {
    const boundary = suffix.search(/[?#]/u);
    const path = boundary < 0 ? suffix : suffix.slice(0, boundary);
    const escaped = path.replace(/([a-zA-Z0-9]|[^\x00-\x7f]) (?=[a-zA-Z0-9]|[^\x00-\x7f])/gu, "$1%20");
    suffix = escaped + suffix.slice(path.length);
  }
  return suffix.replace(/[^\x00-\x7f]/gu, (character) => {
    const point = character.codePointAt(0)!;
    if (isForbiddenCharacter(character) || !isGraphic(point) ||
        point === 0x2800 || point === 0xfffc || point === 0xfffd) return character;
    return encodeURIComponent(character);
  });
}

function canonicalSuffix(url: URL): string {
  const authority = /^(?:https?):\/\/[^/?#]*/i.exec(url.href)?.[0];
  return authority === undefined ? "" : url.href.slice(authority.length);
}

export interface UrlDelimiterPresence {
  readonly query: boolean;
  readonly fragment: boolean;
}

/**
 * Which delimiters the canonical URL actually carries. The analyzer picks each
 * name field's zero-name sentinel from this and the report renderer rebuilds
 * the structural summary from it, so the two must never disagree — a mismatch
 * makes the renderer fall back to the redaction placeholder and claim content
 * is hidden when none is. One owner, one definition.
 */
export function urlDelimiterPresence(url: URL): UrlDelimiterPresence {
  const suffix = canonicalSuffix(url);
  const query = suffix.indexOf("?");
  const fragment = suffix.indexOf("#");
  return {
    query: query >= 0 && (fragment < 0 || query < fragment),
    fragment: fragment >= 0,
  };
}

function materialBrowserRewrite(
  original: string,
  url: URL,
  lexical: LexicalAuthority | null,
  pinnedSuppliedHostname: string | null,
): boolean {
  if (lexical === null || !/^https?:\/\/$/i.test(lexical.prefix)) return true;
  if (/^[\u0000-\u0020]|[\u0000-\u0020]$/.test(original)) return true;
  if (/[\t\n\r\\]/.test(original)) return true;
  if ((lexical.rawAuthority.match(/@/g)?.length ?? 0) > 1) return true;

  let expectedSuffix = lexical.suffix;
  if (expectedSuffix === "") expectedSuffix = "/";
  else if (expectedSuffix.startsWith("?") || expectedSuffix.startsWith("#")) {
    expectedSuffix = `/${expectedSuffix}`;
  }
  if (normalizePercentHex(encodeGraphicText(expectedSuffix)) !== normalizePercentHex(canonicalSuffix(url))) {
    return true;
  }

  const suppliedParts = rawHostPort(lexical.rawAuthority);
  const supplied = suppliedParts.host;
  const suppliedWithoutBrackets = supplied.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const parsedWithoutBrackets = url.hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (pinnedSuppliedHostname !== null) {
    if (
      pinnedSuppliedHostname.replace(/\.$/, "") !==
      parsedWithoutBrackets
    ) {
      return true;
    }
  } else if (/^[\x00-\x7f]*$/.test(suppliedWithoutBrackets)) {
    if (suppliedWithoutBrackets.toLowerCase() !== parsedWithoutBrackets.toLowerCase()) {
      return true;
    }
  } else {
    // A non-ASCII raw host is an allowed serialization-only rewrite only when
    // the pinned Unicode 17 conversion was available and matched the browser.
    return true;
  }
  if (suppliedParts.port !== null) {
    const defaultPort = url.protocol === "https:" ? "443" : "80";
    const exactDefaultElision = suppliedParts.port === defaultPort && url.port === "";
    if (!exactDefaultElision && suppliedParts.port !== url.port) return true;
  }
  return false;
}

interface NameSummary {
  readonly names: string;
  readonly count: number;
  readonly omitted: number;
}

// Keep ordinary names readable. Quote literal delimiters, significant edge
// spaces, empty names and the two placeholders used for absent names.
function displayName(name: string): string {
  if (name === "" || name === "None" || name === "Present (empty)" ||
      name !== name.trim() || /[",]/u.test(name)) {
    return '"' + name.replaceAll('"', '""') + '"';
  }
  return name;
}

function summarizeNames(parameters: URLSearchParams): NameSummary {
  const names: string[] = [];
  let count = 0;
  for (const [name] of parameters) {
    if (names.length < ANALYZER_LIMITS.urlNames) names.push(displayName(name));
    count += 1;
  }
  return {
    names: names.length === 0 ? "None" : names.join(", "),
    count,
    omitted: Math.max(0, count - names.length),
  };
}

function safeNameAggregate(summary: NameSummary, emptyValue: string): string {
  return summary.count === 0 ? emptyValue : `Count: ${summary.count}`;
}

// Character codes belong to the revealable original. Signal explanations
// also appear in copied summaries, including for private paths and logins.
function recordControls(
  signals: AnalysisSignal[],
  original: string,
  lexical: LexicalAuthority | null,
): boolean {
  const hidden = forbiddenCharacters(lexical?.suffix ?? original).length > 0;
  if (hidden) {
    signals.push(signal(
      "hidden-character",
      "review",
      "Hidden or control character",
      lexical === null
        ? "The original contains hidden or control characters. Opening is disabled because QRWarden cannot tell whether they fall inside the destination authority."
        : "The original contains hidden or control characters outside the destination authority.",
    ));
  }
  if (lexical === null) return hidden;
  if (forbiddenCharacters(lexical.rawAuthority).length === 0) return false;
  signals.push(signal(
    "forbidden-authority-character",
    "review",
    "Forbidden character in the address authority",
    "Opening is disabled because a hidden or control character occurs in the login, site name or port.",
  ));
  return true;
}

function malformedUrlReport(
  original: string,
  lexical: LexicalAuthority | null,
  rawUserinfo: boolean,
): AnalysisReport {
  const fields = new ReportFields();
  const signals: AnalysisSignal[] = [];
  // Unparsable payloads have no structural form to export, so the copied
  // report hides the value rather than leaking whatever the query carried.
  fields.add("original", "QR content", original, {
    sensitive: true,
    masked: true,
    collapsed: true,
  });

  recordControls(signals, original, lexical);
  if (rawUserinfo) {
    signals.push(signal(
      "userinfo",
      "review",
      "Text before @ is not the destination",
      "The address appears to contain login text, but QRWarden could not identify a destination.",
    ));
  }
  signals.push(
    signal(
      "malformed-web-url",
      "review",
      "Web address cannot be opened",
      "The complete payload did not parse as an absolute HTTP or HTTPS address with a host.",
    ),
  );
  return createReport({
    kind: "web-url",
    fields: fields.value,
    signals,
    actionPolicy: "inspect-only",
  });
}

/** Returns null only when the text is not an HTTP(S)-shaped candidate. */
export function analyzeHttpUrl(original: string): AnalysisReport | null {
  let parsed: URL | null = null;
  try {
    parsed = new URL(original);
  } catch {
    // An explicit HTTP(S) scheme still gets a web report explaining the failure.
  }
  // Match the URL parser's treatment of leading C0/space and ASCII tabs
  // and newlines, even when the remaining address is malformed. Only the
  // untouched input can tell us where any removed controls were written.
  const normalized = original.replace(/^[\u0000-\u0020]+/u, "").replace(/[\t\n\r]/gu, "");
  if (!/^https?:/i.test(normalized)) return null;

  const lexical = lexicalAuthority(original);
  // Empty login text can disappear from the parsed address.
  const rawUserinfo = lexical?.rawAuthority.includes("@") ?? /^https?:[\\/]*[^\\/?#]*@/i.test(normalized);
  if (
    parsed === null ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.hostname === ""
  ) {
    return malformedUrlReport(original, lexical, rawUserinfo);
  }

  const fields = new ReportFields();
  const signals: AnalysisSignal[] = [];
  // Every sibling analyzer treats a refused field as a failure to report
  // faithfully. ReportFields.add returns false once the shared report budget
  // is spent, and a discarded return leaves a report that renders as complete
  // while a derived row has vanished with no indicator, so track it here and
  // declare the shortfall below rather than dropping rows silently.
  let complete = true;
  const addField = (
    id: string,
    label: string,
    value: string,
    options?: FieldOptions,
  ): void => {
    if (!fields.add(id, label, value, options)) complete = false;
  };
  const asciiHostname = parsed.hostname;
  const ip = classifyIp(asciiHostname);
  const local = ip === null ? classifyLocalHostname(asciiHostname) : null;
  let hostContext: AnalysisReport["hostContext"] = ip?.scope ?? local?.scope;
  const trailingDot = asciiHostname.endsWith(".");
  const delimiters = urlDelimiterPresence(parsed);
  const raw = lexical === null ? null : rawHostPort(lexical.rawAuthority);
  let unicode = asciiHostname;
  let pinnedSuppliedHostname: string | null = null;

  // The strict IDNA/STD3 rules this analyzer pins are narrower than the rules
  // the browser parses with, so a host the browser resolves happily can still
  // fail to pin. That is a limit on the Unicode-derived checks, not evidence
  // that the address is unparsable: `_dmarc.example.com` and any host with an
  // underscore label land here. Reporting them as "did not parse" was false,
  // and withholding the host cost the reader the registrable domain — the one
  // row that distinguishes accounts.google.test._.evil.example from Google.
  let hostFormVerified = true;
  if (ip === null) {
    const pinnedUnicode = toUnicodeDomain(asciiHostname);
    if (pinnedUnicode === null) {
      hostFormVerified = false;
    } else {
      unicode = pinnedUnicode;

      const suppliedHostname = raw?.host.replace(/^\[|\]$/g, "") ?? "";
      if (/[^\x00-\x7f]/.test(suppliedHostname) && !suppliedHostname.includes("%")) {
        pinnedSuppliedHostname = toAsciiDomain(suppliedHostname);
        // Without a pinned form there is nothing to compare the browser's
        // parse against, so the rewrite check below cannot speak either.
        if (pinnedSuppliedHostname === null) hostFormVerified = false;
      }
    }
  }

  addField("ascii-hostname", "First site", asciiHostname, {
    kind: "hostname",
    reportPolicy: "safe",
  });
  if (unicode !== asciiHostname) {
    addField("unicode-hostname", "Unicode host", unicode, {
      kind: "hostname",
      reportPolicy: "safe",
    });
    signals.push(
      signal(
        "idn-hostname",
        "context",
        "Internationalized domain name",
        "The host contains an internationalized label; its ASCII and Unicode forms are both shown.",
      ),
    );
  }

  if (ip === null) {
    const domain = registrableDomain(asciiHostname);
    if (!hostContext && domain.section === "private" && domain.registrableDomain) {
      hostContext = { privateSuffix: domain.publicSuffix };
    }
    addField(
      "registrable-domain",
      "Main domain",
      domain.registrableDomain ?? "Not available",
      { kind: "domain", reportPolicy: "safe" },
    );
  }

  const effectivePort = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  // The raw authority is the best source for what was actually typed, but it
  // is unavailable for the scheme-relative form ("https:host:8443/"), where a
  // written port survives in parsed.port. Falling back to "(effective)" there
  // called an explicit port implicit while the non-default-port signal in the
  // same report said the opposite. An empty parsed.port stays "(effective)":
  // the browser elides a written default, so the two are indistinguishable.
  const writtenPort = raw?.port ?? (parsed.port === "" ? null : parsed.port);
  addField(
    "port",
    "Port",
    writtenPort === null
      ? `${effectivePort} (effective)`
      : `${writtenPort} (explicit)`,
    { kind: "port", reportPolicy: "safe" },
  );
  // Path segments routinely carry capability tokens such as password-reset
  // and share links, so the copied report keeps only the segment count.
  const pathSegments = parsed.pathname.split("/").filter((part) => part !== "").length;
  const reportPath =
    pathSegments === 0
      ? parsed.pathname
      : "/";
  addField("path", "Path", parsed.pathname, {
    kind: "path",
    collapsed: true,
    count: pathSegments,
    // The renderer rebuilds the structural summary from the count.
    // This analyzer-owned fallback is deliberately incapable of carrying a
    // path segment if another report consumer is introduced later.
    reportPolicy: "safe",
    reportValue: reportPath,
  });

  const query = summarizeNames(parsed.searchParams);
  const queryEmptyValue = delimiters.query ? "Present (empty)" : "None";
  addField(
    "query-names",
    "Query names",
    query.count === 0 ? queryEmptyValue : query.names,
    {
      kind: "names",
      collapsed: true,
      count: query.count,
      omittedCount: query.omitted,
      // Parameter names are attacker-controlled and may themselves contain
      // secrets or personal data. Whole-report copies retain only this count;
      // the on-screen value and explicit per-field copy remain unchanged.
      reportPolicy: "safe",
      reportValue: safeNameAggregate(query, queryEmptyValue),
    },
  );

  if (parsed.hash === "") {
    addField(
      "fragment",
      "Fragment",
      delimiters.fragment ? "Present (empty)" : "Not present",
      { kind: "presence", reportPolicy: "safe" },
    );
  } else {
    const fragmentText = parsed.hash.slice(1);
    if (fragmentText.includes("=") || fragmentText.includes("&")) {
      const fragment = summarizeNames(new URLSearchParams(fragmentText));
      // The fragment delimiter is present by construction here, so the
      // zero-name state is "Present (empty)" exactly as for the query twin.
      // The displayed value and the report replacement must agree: the report
      // renderer only accepts a count-0 name field when they match, and a
      // mismatch degrades the whole reviewed-URL summary to "(hidden)".
      const fragmentEmptyValue = "Present (empty)";
      addField(
        "fragment-names",
        "Fragment names",
        fragment.count === 0 ? fragmentEmptyValue : fragment.names,
        {
          kind: "names",
          collapsed: true,
          count: fragment.count,
          omittedCount: fragment.omitted,
          reportPolicy: "safe",
          reportValue: safeNameAggregate(fragment, fragmentEmptyValue),
        },
      );
    } else {
      addField("fragment", "Fragment", "Present", {
        kind: "presence",
        collapsed: true,
        reportPolicy: "safe",
      });
    }
  }
  addField("original", "Original QR content", original, {
    collapsed: true,
    // Only the origin is safe as an analyzer-owned fallback. The report
    // renderer reconstructs the path/query/fragment structure from
    // canonicalHref without copying any of their contents.
    reportPolicy: "safe",
    reportValue: parsed.origin,
  });

  if (trailingDot) {
    signals.push(
      signal(
        "trailing-dot-host",
        "context",
        "Trailing-dot host",
        "The destination host ends with a DNS root dot.",
      ),
    );
  }
  if (parsed.protocol === "http:") {
    signals.push(
      signal(
        "http",
        "review",
        "Unencrypted HTTP",
        "The address uses HTTP rather than HTTPS.",
      ),
    );
  }
  if (ip !== null) {
    signals.push(
      signal(
        "ip-address",
        "review",
        "IP-address destination",
        `The destination is an IPv${ip.version} address rather than a domain name.`,
      ),
    );
  }
  const specialCategory =
    ip !== null && ip.special && !ip.globallyReachable ? ip.category : local?.category;
  if (specialCategory !== undefined && specialCategory !== null) {
    addField("destination-category", "Destination category", specialCategory, {
      reportPolicy: "safe",
    });
    signals.push(
      signal(
        "local-or-special-destination",
        "review",
        "Local or special-purpose destination",
        `The destination is classified as ${specialCategory}.`,
      ),
    );
  }
  if (parsed.port !== "") {
    signals.push(
      signal(
        "non-default-port",
        "review",
        "Non-default port",
        `The address explicitly uses port ${parsed.port}.`,
      ),
    );
  }
  const shortener = ip === null ? matchLinkShortener(asciiHostname) : null;
  if (shortener !== null) {
    signals.push(
      signal(
        "link-shortener",
        "review",
        "Link-shortener destination",
        `The domain ${shortener} has been used for short links. QRWarden cannot tell whether this address redirects or where it may lead.`,
      ),
    );
  } else if (ip === null && hostFormVerified && isSharedPublishingHost(asciiHostname)) {
    signals.push(signal(
      "shared-platform",
      "context",
      "Shared publishing platform",
      "Different people can publish on this service. The site name alone can’t tell you who created this page.",
    ));
  }
  if (!hostFormVerified) {
    signals.push(
      signal(
        "unverifiable-host-form",
        "review",
        "Host form could not be checked",
        "The browser parses this host, but at least one label is invalid under the pinned IDNA rules, so its Unicode form and the look-alike checks were not run.",
      ),
    );
  }
  const scriptIssue = hostFormVerified ? writingSystemIssue(unicode) : null;
  if (scriptIssue !== null) {
    signals.push(
      signal(
        "mixed-scripts",
        scriptIssue === "across" ? "context" : "review",
        "Writing systems in the host",
        scriptIssue === "character"
          ? "The host contains a character outside the Unicode profile used for this check."
          : scriptIssue === "within"
            ? "Writing systems mix within one part of the host. Compare the spelling carefully."
            : "Different parts of the name use different writing systems. Each part passes this check on its own.",
      ),
    );
  }
  if (hostFormVerified && hasAsciiConfusableLabel(unicode)) {
    signals.push(
      signal(
        "confusable-label",
        "review",
        "ASCII-like internationalized label",
        "A non-ASCII host label has a different ASCII-only confusable skeleton.",
      ),
    );
  }

  const blockedByControls = recordControls(signals, original, lexical);
  const parsedUserinfo = parsed.username !== "" || parsed.password !== "";
  if (rawUserinfo || parsedUserinfo) {
    signals.push(
      signal(
        "userinfo",
        "review",
        "Text before @ is not the destination",
        `Text before @ is not the destination. The actual host is ${asciiHostname}.`,
      ),
    );
  }
  if (materialBrowserRewrite(original, parsed, lexical, pinnedSuppliedHostname)) {
    signals.push(
      signal(
        "material-browser-rewrite",
        "review",
        "Material browser rewrite",
        "The browser's parsed address differs in a way beyond the allowed serialization-only normalizations.",
      ),
    );
  } else if (lexical?.suffix.includes(" ")) {
    signals.push(signal(
      "escaped-path-space",
      "context",
      "Space in the path",
      "The browser writes a space between words in the path as %20.",
    ));
  }

  if (!complete) {
    signals.push(
      signal(
        "incomplete-report",
        "review",
        "Report is incomplete",
        "The payload exhausted the report budget, so at least one row was left out of this report.",
      ),
    );
  }

  const inspectOnly =
    rawUserinfo ||
    parsedUserinfo ||
    blockedByControls ||
    // A report that could not carry every row it derived must not offer an
    // action: the rows most likely to be missing are the ones added last.
    !complete ||
    // The look-alike checks did not run, so the opening posture stays exactly
    // as closed as it was when this path returned a malformed report.
    !hostFormVerified;
  // Flag an incomplete preview even though every eligible destination
  // will be shown in full before opening.
  if (!inspectOnly && fields.value.some((item) => item.id === "original" && item.truncated)) {
    signals.push(signal(
      "partial-address",
      "review",
      "Shortened address preview",
      "The original address exceeds the display limit. Copying the partial text is unavailable.",
    ));
  }
  return createReport({
    kind: "web-url",
    canonicalHref: parsed.href,
    ...(hostContext === undefined ? {} : { hostContext }),
    fields: fields.value,
    signals,
    actionPolicy: inspectOnly ? "inspect-only" : "confirm-web",
  });
}
