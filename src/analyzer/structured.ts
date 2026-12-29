import { isForbiddenCharacter } from "./characters";
import { deepFreeze } from "./freeze";
import { ANALYZER_LIMITS, ReportFields, scalarLength } from "./limits";
import { createReport } from "./report";
import type { AnalysisReport, PayloadKind } from "./types";
import { isGraphic, isMark } from "./unicodeData";

interface ParsedField {
  readonly key: string;
  readonly value: string;
}

type EscapeMode = "backslash-newline" | "wifi";

// Keep personal highlights behind the same explicit reveal as their source.
const PRIVATE_FIELD = { sensitive: true, masked: true } as const;

function utf8Length(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function structuredValueFits(value: string): boolean {
  return (
    scalarLength(value) <= ANALYZER_LIMITS.fieldScalars &&
    utf8Length(value) <= ANALYZER_LIMITS.expandedBytes
  );
}

const WIFI_ESCAPED_CHARACTERS: ReadonlySet<string> = new Set([
  "\\",
  ";",
  ",",
  '"',
  ":",
]);

function splitEscaped(
  value: string,
  delimiter: ";" | null,
  mode: EscapeMode = "backslash-newline",
): string[] | null {
  const fields: string[] = [];
  let current = "";
  let escaped = false;
  let expandedBytes = 0;
  for (const character of value) {
    if (escaped) {
      const decoded =
        mode === "backslash-newline" && (character === "n" || character === "N")
          ? "\n"
          : mode === "wifi" && !WIFI_ESCAPED_CHARACTERS.has(character)
            ? `\\${character}`
            : character;
      current += decoded;
      expandedBytes += utf8Length(decoded);
      escaped = false;
    } else if (character === "\\") {
      escaped = true;
    } else if (character === delimiter) {
      fields.push(current);
      current = "";
      if (fields.length > ANALYZER_LIMITS.logicalFields) return null;
    } else {
      current += character;
      expandedBytes += utf8Length(character);
    }
    if (expandedBytes > ANALYZER_LIMITS.expandedBytes) return null;
  }
  if (escaped) return null;
  fields.push(current);
  return fields.length > ANALYZER_LIMITS.logicalFields ? null : fields;
}

/** Quoted parameters can contain literal colons and semicolons. */
function unquotedIndex(value: string, separator: ":" | ";"): number {
  let quoted = false;
  let index = 0;
  for (const character of value) {
    if (character === '"') quoted = !quoted;
    else if (character === separator && !quoted) return index;
    index += character.length;
  }
  return -1;
}

function parseDelimitedFields(
  value: string,
  mode: EscapeMode = "backslash-newline",
): ParsedField[] | null {
  const pieces = splitEscaped(value, ";", mode);
  if (pieces === null) return null;
  const result: ParsedField[] = [];
  for (const piece of pieces) {
    if (piece === "") continue;
    const colon = unquotedIndex(piece, ":");
    if (colon <= 0) return null;
    result.push({ key: piece.slice(0, colon).toUpperCase(), value: piece.slice(colon + 1) });
  }
  return result;
}

/**
 * Value of the single occurrence of `key`; undefined when absent and null
 * when the key repeats: scanners disagree on which duplicate a handler app
 * would use, so a faithful summary must decline rather than show one value.
 */
function findField(
  fields: readonly ParsedField[],
  key: string,
): string | undefined | null {
  let found: string | undefined;
  for (const field of fields) {
    if (field.key !== key) continue;
    if (found !== undefined) return null;
    found = field.value;
  }
  return found;
}

function inertReport(kind: PayloadKind, fields: ReportFields): AnalysisReport {
  return createReport({ kind, fields: fields.value, actionPolicy: "inspect-only" });
}

// Loose app conventions can warrant a hint without claiming to know the
// recipient, account or location. Only fixed labels can reach the chooser
// and copied summary. The entire payload stays in one masked text field.
const TENTATIVE_FORMATS = deepFreeze({
  phone: { label: "Possible phone number", kind: "telephone" },
  message: { label: "Possible message", kind: "sms" },
  map: { label: "Possible map search", kind: "geo" },
  contact: { label: "Possible contact", kind: "contact" },
  setup: { label: "Possible sign-in code setup", kind: "otp" },
  transfer: { label: "Possible authenticator export", kind: "otp" },
} as const);

export function tentativeFormat(report: AnalysisReport) {
  const field = report.displayFields[0];
  if (report.kind !== "text" || field?.id !== "text" || !field.masked || !field.sensitive) return undefined;
  return Object.values(TENTATIVE_FORMATS).find(({ label }) => label === field.label);
}

export function maskedUnparsedSensitiveReport(
  text: string,
  hint?: keyof typeof TENTATIVE_FORMATS,
): AnalysisReport {
  const fields = new ReportFields();
  // Local numbers and short codes often omit the required dialing context.
  if (/^tel:\d(?:-?\d){0,19}$/iu.test(text)) hint = "phone";
  else if (/^(?:sms|mms|smsto|mmsto):\d(?:-?\d){0,19}(?:[?:]|$)/iu.test(text)) hint = "message";
  fields.add("text", hint ? TENTATIVE_FORMATS[hint].label : "Text", text, {
    sensitive: true,
    masked: true,
    collapsed: true,
  });
  return inertReport("text", fields);
}

function hasBase32Shape(value: string): boolean {
  const digits = /^([A-Za-z2-7]+)={0,6}$/u.exec(value)?.[1];
  if (!digits || [1, 3, 6].includes(digits.length % 8)) return false;
  return digits === value || value.length % 8 === 0;
}

// Wi-Fi Easy Connect uses standard base64 (+ and /). Continue recognizing
// the URL-safe alphabet separately. Never claim the key or export is valid.
function hasBase64Shape(value: string): boolean {
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(value) && !/^[A-Za-z0-9_-]+={0,2}$/u.test(value)) return false;
  return value.endsWith("=") ? value.length % 4 === 0 : value.length % 4 !== 1;
}

function parseWifi(text: string): AnalysisReport | null {
  if (!text.toUpperCase().startsWith("WIFI:")) return null;
  const parsed = parseDelimitedFields(text.slice(5), "wifi");
  if (parsed === null) return null;
  const ssid = findField(parsed, "S");
  const securityValue = findField(parsed, "T");
  const password = findField(parsed, "P");
  const hidden = findField(parsed, "H");
  const eapMethod = findField(parsed, "E");
  const anonymousIdentity = findField(parsed, "A");
  const identity = findField(parsed, "I");
  const explicitPhase2 = findField(parsed, "PH2");
  if (
    ssid === null ||
    securityValue === null ||
    password === null ||
    hidden === null ||
    eapMethod === null ||
    anonymousIdentity === null ||
    identity === null ||
    explicitPhase2 === null
  ) {
    return null;
  }
  const security = securityValue ?? "Not specified";
  if (
    ssid === undefined ||
    ssid === "" ||
    !structuredValueFits(ssid) ||
    !structuredValueFits(security)
  ) {
    return null;
  }
  for (const value of [
    password,
    hidden,
    eapMethod,
    anonymousIdentity,
    identity,
    explicitPhase2,
  ]) {
    if (value !== undefined && !structuredValueFits(value)) return null;
  }

  const normalizedHidden = hidden === undefined ? undefined : hidden.toLowerCase();
  const hiddenBoolean =
    normalizedHidden === "true"
      ? "Yes"
      : normalizedHidden === "false"
        ? "No"
        : undefined;
  const nonemptyPhase2 = explicitPhase2 === "" ? undefined : explicitPhase2;
  const legacyPhase2 =
    hidden !== undefined && hidden !== "" && hiddenBoolean === undefined
      ? hidden
      : undefined;
  if (legacyPhase2 !== undefined && nonemptyPhase2 !== undefined) return null;

  const nonemptyEnterpriseValues = [
    eapMethod,
    anonymousIdentity,
    identity,
    nonemptyPhase2,
    legacyPhase2,
  ].filter((value) => value !== undefined && value !== "");
  if (
    nonemptyEnterpriseValues.length > 0 &&
    security.toUpperCase() !== "WPA2-EAP"
  ) {
    return null;
  }
  const passwordIsIgnored =
    securityValue === undefined ||
    securityValue === "" ||
    security.toLowerCase() === "nopass";
  if (passwordIsIgnored && password !== undefined && password !== "") {
    return null;
  }

  const fields = new ReportFields();
  // ReportFields.add returns false once the report scalar budget is spent,
  // and every call below would otherwise discard that answer. A crafted
  // payload can spend the budget on earlier fields (a long SSID plus the
  // WPA2-Enterprise identities) so that the password is never added, leaving
  // a report that looks like an ordinary complete Wi-Fi report while silently
  // omitting a credential the joining device still uses. Fail closed exactly
  // as the per-field limit checks above do: an incomplete parse is not
  // presented as a parsed report at all, and the caller falls back to the
  // masked unparsed payload.
  let complete = true;
  const add = (...args: Parameters<ReportFields["add"]>): void => {
    if (!fields.add(...args)) complete = false;
  };
  add("ssid", "Network name (SSID)", ssid, PRIVATE_FIELD);
  // T and H are interoperable but not uniformly validated across scanner
  // ecosystems. Keep them visible for local inspection, while the whole-report
  // export fails closed instead of treating attacker-provided text as safe.
  add("security", "Declared security type (not validated)", security);
  if (hiddenBoolean !== undefined) {
    add("hidden", "Declared hidden network (not validated)", hiddenBoolean, {
      reportPolicy: "safe",
    });
  }
  if (eapMethod !== undefined && eapMethod !== "") {
    add("eap-method", "Declared EAP method (not validated)", eapMethod);
  }
  const phase2 = nonemptyPhase2 ?? legacyPhase2;
  if (phase2 !== undefined) {
    add(
      "phase2-method",
      legacyPhase2 === undefined
        ? "Declared phase 2 method (not validated)"
        : "Declared phase 2 method (legacy H, not validated)",
      phase2,
    );
  }
  if (anonymousIdentity !== undefined && anonymousIdentity !== "") {
    add("anonymous-identity", "Anonymous identity", anonymousIdentity, PRIVATE_FIELD);
  }
  if (identity !== undefined && identity !== "") {
    add("identity", "Identity", identity, PRIVATE_FIELD);
  }
  if (password !== undefined) {
    add("password", "Password", password, PRIVATE_FIELD);
  }
  // Each row represents one input field, except the synthetic security
  // default when T is absent. Include skipped empty fields in the count.
  const shown = fields.value.length - Number(securityValue === undefined);
  if (parsed.length > shown) {
    add("summary", "Network", "Selected Wi-Fi fields", {
      kind: "count",
      count: parsed.length,
      omittedCount: parsed.length - shown,
      reportPolicy: "safe",
    });
  }
  if (!complete) return null;
  return inertReport("wifi", fields);
}

function parseOtp(text: string): AnalysisReport | null {
  if (!structuredValueFits(text)) return null;
  const transfer = /^otpauth-migration:\/\/offline\?([^#]+)$/iu.exec(text)?.[1];
  if (transfer !== undefined) {
    const data = queryFields(transfer, ["data"])?.values.get("data");
    return data && hasBase64Shape(data) ? maskedUnparsedSensitiveReport(text, "transfer") : null;
  }
  const match = /^otpauth:\/\/(totp|hotp)\/([^/?#]+)\?([^#]*)$/iu.exec(text);
  if (match === null) return null;
  const otpType = match[1]?.toLowerCase();
  const encodedLabel = match[2] ?? "";
  const query = match[3] ?? "";
  const label = boundedPercentDecode(encodedLabel);
  if (label === null || label === "" || !structuredValueFits(label)) return null;

  const params = queryFields(query, ["secret", "counter", "algorithm", "digits", "period"]);
  if (params === null) return null;
  const secret = params.values.get("secret");
  const counter = params.values.get("counter");
  const algorithm = params.values.get("algorithm");
  const digits = params.values.get("digits");
  const period = params.values.get("period");
  if (
    secret === undefined ||
    !hasBase32Shape(secret) ||
    (algorithm !== undefined && !/^(?:SHA1|SHA256|SHA512)$/iu.test(algorithm)) ||
    (digits !== undefined && !/^(?:6|8)$/u.test(digits))
  ) {
    return null;
  }
  if (otpType === "hotp") {
    if (
      counter === undefined ||
      !/^\d+$/u.test(counter) ||
      BigInt(counter) > 18_446_744_073_709_551_615n ||
      period !== undefined
    ) {
      return null;
    }
  } else if (
    counter !== undefined ||
    (period !== undefined && !/^[1-9]\d*$/u.test(period))
  ) {
    return null;
  }

  // The Key URI convention omits Base32 padding. Other apps may retain it.
  if (secret.endsWith("=")) return maskedUnparsedSensitiveReport(text, "setup");

  const fields = new ReportFields();
  fields.add(
    "otp-type",
    "OTP setup type",
    otpType === "hotp" ? "HOTP setup payload" : "TOTP setup payload",
    { reportPolicy: "safe" },
  );
  fields.add("otp-payload", "Complete setup payload", text, {
    sensitive: true,
    masked: true,
    collapsed: true,
  });
  return inertReport("otp", fields);
}

function parseDpp(text: string): AnalysisReport | null {
  if (!/^DPP:/i.test(text)) return null;
  if (!structuredValueFits(text) || !text.endsWith(";;")) return null;
  const parsed = parseDelimitedFields(text.slice(4), "wifi");
  if (parsed === null) return null;
  const publicKey = findField(parsed, "K");
  const channels = findField(parsed, "C");
  const macAddress = findField(parsed, "M");
  const information = findField(parsed, "I");
  const knownValues = [publicKey, channels, macAddress, information];
  if (
    publicKey === null ||
    channels === null ||
    macAddress === null ||
    information === null ||
    publicKey === undefined ||
    publicKey.length < 16 ||
    !hasBase64Shape(publicKey) ||
    (channels !== undefined &&
      (channels === "" || !/^\d+\/\d+(?:,\d+)*(?:,\d+\/\d+(?:,\d+)*)*$/u.test(channels))) ||
    (macAddress !== undefined && !/^[0-9A-F]{12}$/iu.test(macAddress)) ||
    (information !== undefined && information === "") ||
    knownValues.some((value) => value !== undefined && value !== null && !structuredValueFits(value))
  ) {
    return null;
  }
  const fields = new ReportFields();
  fields.add(
    "dpp-type",
    "Provisioning type",
    "DPP bootstrap data (public key not validated)",
    { reportPolicy: "safe" },
  );
  fields.add("dpp-payload", "Complete bootstrap payload", text, {
    sensitive: true,
    masked: true,
    collapsed: true,
  });
  return inertReport("dpp", fields);
}

function unfoldLines(text: string): string[] | null {
  const physical = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  // RFC 6350 and RFC 5545 end the final content line with CRLF; drop exactly
  // that one terminator so END:VCARD stays the last logical line. Anything
  // beyond a single trailing newline still fails closed.
  if (physical.length > 1 && physical.at(-1) === "") physical.pop();
  const logical: string[] = [];
  for (const line of physical) {
    if (/^[ \t]/.test(line)) {
      if (logical.length === 0) return null;
      logical[logical.length - 1] += line.slice(1);
    } else {
      logical.push(line);
      if (logical.length > ANALYZER_LIMITS.logicalFields) return null;
    }
  }
  if (logical.some((line) => utf8Length(line) > ANALYZER_LIMITS.expandedBytes)) return null;
  return logical;
}

function decodeBackslashValue(value: string): string | null {
  // No delimiter. A quoted-printable =00 is data, never a separator.
  return splitEscaped(value, null)?.[0] ?? null;
}

/**
 * Bounded quoted-printable decoding: "=XX" hex pairs (either case) become
 * bytes while invalid escapes stay literal. A trailing "=" is a soft line
 * break whose continuation line unfolding already split off, so the value is
 * unrecoverable here and the decode declines. Do not substitute characters
 * for invalid bytes or silently discard an initial U+FEFF.
 */
function decodeQuotedPrintable(value: string, asciiOnly: boolean): string | null {
  if (utf8Length(value) > ANALYZER_LIMITS.expandedBytes) return null;
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  let index = 0;
  while (index < value.length) {
    const character = String.fromCodePoint(value.codePointAt(index) ?? 0);
    if (character !== "=") {
      for (const byte of encoder.encode(character)) bytes.push(byte);
      index += character.length;
      continue;
    }
    const escape = value.slice(index + 1, index + 3);
    if (/^[0-9a-fA-F]{2}$/.test(escape)) {
      bytes.push(Number.parseInt(escape, 16));
      index += 3;
    } else {
      if (index === value.length - 1) return null;
      bytes.push(0x3d);
      index += 1;
    }
  }
  if (asciiOnly && bytes.some((byte) => byte > 0x7f)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Uint8Array.from(bytes));
  } catch {
    return null;
  }
}

const CONTACT_LABELS: Readonly<Record<string, string>> = Object.freeze({
  FN: "Name",
  N: "Name components",
  ORG: "Organization",
  TITLE: "Title",
  TEL: "Telephone",
  EMAIL: "Email",
  ADR: "Address",
  NOTE: "Note",
});

// Only the parser knows which decoded values are suitable for optional
// address hints. Never attach these private inputs to the exported report.
interface StructuredContent {
  readonly report: AnalysisReport;
  readonly addressSources: readonly string[];
}

interface SelectiveFieldCandidate {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly collapsed?: boolean;
}

function selectiveStructuredReport(
  kind: "contact" | "calendar",
  text: string,
  summaryLabel: string,
  summaryValue: string,
  totalProperties: number,
  candidates: readonly SelectiveFieldCandidate[],
  addressSources: readonly string[],
): StructuredContent {
  // Probe the exact final budget order used by ensureExactStructuredSource:
  // the masked original is reserved first, followed by the summary and then
  // supported highlights. This makes the omission count deterministic even
  // when the source or supported values consume the scalar budget.
  const probe = new ReportFields();
  probe.add("original", "Original QR content", text, {
    sensitive: true,
    masked: true,
    collapsed: true,
  });
  probe.add("summary", summaryLabel, summaryValue, { reportPolicy: "safe" });
  const retained = candidates.filter((candidate) =>
    probe.add(candidate.id, candidate.label, candidate.value, {
      collapsed: candidate.collapsed ?? false,
    }),
  );

  const fields = new ReportFields();
  fields.add("summary", summaryLabel, summaryValue, {
    kind: "count",
    count: totalProperties,
    omittedCount: Math.max(0, totalProperties - retained.length),
    reportPolicy: "safe",
  });
  // Distinguish repeated *masked* fields before revealing any of their values.
  // Count only labels the reviewer can actually reach within the field budget.
  const groups = new Map<string, { total: number; position: number }>();
  for (const { label } of retained) {
    const group = groups.get(label);
    if (group) group.total += 1;
    else groups.set(label, { total: 1, position: 0 });
  }
  for (const candidate of retained) {
    const group = groups.get(candidate.label);
    let label = candidate.label;
    if (group && group.total > 1) {
      group.position += 1;
      label = `${label} (${group.position} of ${group.total})`;
    }
    fields.add(candidate.id, label, candidate.value, {
      ...PRIVATE_FIELD,
      collapsed: candidate.collapsed ?? false,
    });
  }
  return { report: inertReport(kind, fields), addressSources };
}

const CARD_LINK_PROPERTIES = new Set(["URL", "SOURCE", "PHOTO", "LOGO", "SOUND"]);

function cardPropertyParts(property: string): string[] {
  const parts: string[] = [];
  let remaining = property;
  let end: number;
  while ((end = unquotedIndex(remaining, ";")) >= 0) {
    parts.push(remaining.slice(0, end));
    remaining = remaining.slice(end + 1);
  }
  parts.push(remaining);
  return parts;
}

// Only interpret whole, unambiguous parameters. In particular, an extension
// such as X-NOTE="a;ENCODING=QUOTED-PRINTABLE;b" is just one parameter.
function cardParameter(parameters: readonly string[], name: string): string | null | undefined {
  let result: string | undefined;
  for (const parameter of parameters) {
    const equals = parameter.indexOf("=");
    if (equals < 0 || parameter.slice(0, equals).toUpperCase() !== name) continue;
    const value = parameter.slice(equals + 1);
    if (result !== undefined || !/^(?:"[^"]+"|[^"]+)$/u.test(value)) return null;
    result = value.replace(/^"|"$/gu, "").toUpperCase();
  }
  return result;
}

function cardTextValue(parameters: readonly string[], encoding: string | undefined, encoded: string): string | null {
  const quotedPrintable = encoding === "QUOTED-PRINTABLE";
  let asciiOnly = false;
  if (quotedPrintable) {
    // A declared legacy charset changes how the quoted-printable bytes
    // read; this decoder speaks only UTF-8, so decline rather than show
    // text a conforming importer would read differently.
    const charset = cardParameter(parameters, "CHARSET");
    if (charset !== undefined && charset !== "UTF-8" && charset !== "US-ASCII") return null;
    asciiOnly = charset === "US-ASCII";
  }
  const raw = quotedPrintable
    ? decodeQuotedPrintable(encoded, asciiOnly)
    : encoded;
  if (raw === null) return null;
  const value = decodeBackslashValue(raw);
  return value !== null && structuredValueFits(value) ? value : null;
}

function readableCardName(value: string): boolean {
  for (const character of value) {
    if (character === ";" || character === "," || isForbiddenCharacter(character)) continue;
    const point = character.codePointAt(0);
    if (point !== undefined && isGraphic(point) && !isMark(point)) return true;
  }
  return false;
}

function parseCardLines(text: string): StructuredContent | null {
  const lines = unfoldLines(text);
  if (
    lines === null ||
    lines[0]?.toUpperCase() !== "BEGIN:VCARD" ||
    lines.at(-1)?.toUpperCase() !== "END:VCARD"
  ) {
    return null;
  }
  const candidates: SelectiveFieldCandidate[] = [];
  const addressSources: string[] = [];
  let totalProperties = 0;
  let formattedNameCount = 0;
  let structuredNameCount = 0;
  let hasReadableName = false;
  let version: string | undefined;
  let versionIndex = -1;
  let expandedTotal = 0;
  for (const [index, line] of lines.slice(1, -1).entries()) {
    if (/^(?:BEGIN|END):/iu.test(line)) return null;
    const colon = unquotedIndex(line, ":");
    if (colon <= 0) return null;
    totalProperties += 1;
    // An RFC 6350 group prefix such as "item1." never changes the property.
    const property = line.slice(0, colon).replace(/^[A-Za-z0-9-]+\./, "");
    const [name, ...parameters] = cardPropertyParts(property);
    const key = name?.toUpperCase() ?? "";
    const encoding = cardParameter(parameters, "ENCODING");
    if (key === "VERSION") {
      if (version !== undefined) return null;
      if (parameters.some((parameter) => !/^[^=]+=.+$/su.test(parameter))) return null;
      const valueType = cardParameter(parameters, "VALUE");
      if (valueType !== undefined && valueType !== "TEXT") return null;
      const decodedVersion = decodeBackslashValue(line.slice(colon + 1));
      if (
        decodedVersion === null ||
        !/^(?:2\.1|3\.0|4\.0)$/u.test(decodedVersion) ||
        encoding !== undefined
      ) {
        return null;
      }
      version = decodedVersion;
      versionIndex = index;
      continue;
    }
    if (key === "N") structuredNameCount += 1;
    const label = CONTACT_LABELS[key];
    // Link properties may supply a private hint without becoming highlights.
    // Decode them by the same rules as notes. A skipped property never makes
    // an otherwise valid card fail, nor is its raw spelling used as a URL.
    if (label === undefined && !CARD_LINK_PROPERTIES.has(key)) continue;
    if (encoding === "B" || encoding === "BASE64") continue;
    const value = encoding === null ? null : cardTextValue(parameters, encoding, line.slice(colon + 1));
    if (label === undefined) {
      if (value !== null) addressSources.push(value);
      continue;
    }
    if (value === null) return null;
    addressSources.push(value);
    if (key === "FN") {
      if (!readableCardName(value)) return null;
      formattedNameCount += 1;
    }
    if (key === "N" && readableCardName(value)) hasReadableName = true;
    expandedTotal += utf8Length(value);
    if (expandedTotal > ANALYZER_LIMITS.expandedBytes) return null;
    candidates.push({
      id: `${key.toLowerCase()}-${candidates.length}`,
      label,
      value,
      ...(key === "NOTE" ? { collapsed: true } : {}),
    });
  }
  // vCard 2.1 requires N but allows FN to be absent. In that case require
  // readable name components, never an empty or skipped binary property.
  if (version === undefined) return null;
  if (version === "4.0" && versionIndex !== 0) return null;
  if (structuredNameCount > 1) return null;
  if (version !== "4.0" && structuredNameCount < 1) return null;
  if (formattedNameCount === 0) {
    if (!hasReadableName || version === "4.0") return null;
    // ZXing's Android encoder can emit 3.0 with N alone. That version
    // requires FN, so offer a tentative label without extracting details.
    if (version === "3.0") {
      return { report: maskedUnparsedSensitiveReport(text, "contact"), addressSources: [] };
    }
  }
  return selectiveStructuredReport(
    "contact",
    text,
    "Contact",
    "vCard contact",
    totalProperties,
    candidates,
    addressSources,
  );
}

function parseMecard(text: string): StructuredContent | null {
  if (!text.toUpperCase().startsWith("MECARD:")) return null;
  const parsed = parseDelimitedFields(text.slice(7));
  if (parsed === null) return null;
  const candidates: SelectiveFieldCandidate[] = [];
  const addressSources: string[] = [];
  for (const item of parsed) {
    const label = CONTACT_LABELS[item.key];
    if (label === undefined) {
      if (item.key === "URL" && structuredValueFits(item.value)) addressSources.push(item.value);
      continue;
    }
    if (!structuredValueFits(item.value)) return null;
    addressSources.push(item.value);
    candidates.push({
      id: `${item.key.toLowerCase()}-${candidates.length}`,
      label,
      value: item.value,
      ...(item.key === "NOTE" ? { collapsed: true } : {}),
    });
  }
  if (candidates.length === 0) return null;
  // MECARD summarises selectively exactly as vCard does: keys outside
  // CONTACT_LABELS are skipped above, so a payload can carry properties the
  // report never shows as fields. Routing through the same builder states how
  // many properties the code held and how many were not surfaced, instead of
  // presenting a partial contact as if it were the whole payload. The exact
  // original is retained as masked evidence either way, but the count is what
  // tells the reader to go look at it.
  return selectiveStructuredReport(
    "contact",
    text,
    "Contact",
    "MECARD contact",
    parsed.length,
    candidates,
    addressSources,
  );
}

const CALENDAR_LABELS: Readonly<Record<string, string>> = Object.freeze({
  SUMMARY: "Event",
  DTSTART: "Starts",
  DTEND: "Ends",
  LOCATION: "Location",
  DESCRIPTION: "Description",
});

function parseCalendar(text: string): StructuredContent | null {
  const lines = unfoldLines(text);
  const first = lines?.[0]?.toUpperCase();
  if (lines === null || (first !== "BEGIN:VCALENDAR" && first !== "BEGIN:VEVENT")) {
    return null;
  }
  const root = first.slice(6);
  const openComponents: string[] = [];
  let rootClosed = false;
  let eventCount = 0;
  let totalProperties = 0;
  const candidates: SelectiveFieldCandidate[] = [];
  const addressSources: string[] = [];
  let expandedTotal = 0;
  for (const [index, line] of lines.entries()) {
    const upper = line.toUpperCase();
    if (upper.startsWith("BEGIN:")) {
      if (rootClosed) return null;
      const component = upper.slice(6);
      const parent = openComponents.at(-1);
      if (openComponents.length === 0) {
        if (index !== 0 || component !== root) return null;
        if (component === "VEVENT") eventCount = 1;
      } else if (component === "VEVENT") {
        if (parent !== "VCALENDAR" || eventCount !== 0) return null;
        eventCount = 1;
      } else if (component === "VCALENDAR") {
        return null;
      } else if (parent === "VEVENT" || parent === "VTODO") {
        // VALARM is the only nested component whose omission we can account
        // for without confusing its fields with the parent event/task.
        if (component !== "VALARM") return null;
      } else if (parent === "VTIMEZONE") {
        if (component !== "STANDARD" && component !== "DAYLIGHT") return null;
      } else if (parent === "VCALENDAR") {
        if (component === "VALARM") return null;
      } else {
        return null;
      }
      openComponents.push(component);
      if (openComponents.length > ANALYZER_LIMITS.nesting) return null;
      continue;
    }
    if (upper.startsWith("END:")) {
      // Every END must close the component the matching BEGIN opened.
      if (openComponents.pop() !== upper.slice(4)) return null;
      if (openComponents.length === 0) {
        if (index !== lines.length - 1) return null;
        rootClosed = true;
      }
      continue;
    }
    // A content line outside every component belongs to no iCalendar object
    // (RFC 5545 section 3.4), so fail closed rather than display it.
    if (openComponents.length === 0) return null;
    const colon = unquotedIndex(line, ":");
    if (colon <= 0) return null;
    totalProperties += 1;
    const inReviewedEvent =
      (openComponents.length === 1 && openComponents[0] === "VEVENT") ||
      (openComponents.length === 2 &&
        openComponents[0] === "VCALENDAR" &&
        openComponents[1] === "VEVENT");
    if (!inReviewedEvent) continue;
    const property = line.slice(0, colon);
    const key = property.split(";", 1)[0]?.toUpperCase() ?? "";
    const label = CALENDAR_LABELS[key];
    if (label === undefined && key !== "URL") continue;
    const value = decodeBackslashValue(line.slice(colon + 1));
    if (label === undefined) {
      if (value !== null && structuredValueFits(value)) addressSources.push(value);
      continue;
    }
    if (value === null || !structuredValueFits(value)) return null;
    addressSources.push(value);
    const parameterSeparator = property.indexOf(";");
    const contextualValue =
      (key === "DTSTART" || key === "DTEND") && parameterSeparator >= 0
        ? `${value} (${property.slice(parameterSeparator + 1)})`
        : value;
    if (!structuredValueFits(contextualValue)) return null;
    expandedTotal += utf8Length(contextualValue);
    if (expandedTotal > ANALYZER_LIMITS.expandedBytes) return null;
    candidates.push({
      id: `${key.toLowerCase()}-${candidates.length}`,
      label,
      value: contextualValue,
      ...(key === "DESCRIPTION" ? { collapsed: true } : {}),
    });
  }
  if (openComponents.length !== 0 || !rootClosed || eventCount !== 1) return null;
  return selectiveStructuredReport(
    "calendar",
    text,
    "Calendar",
    "Calendar entry",
    totalProperties,
    candidates,
    addressSources,
  );
}

function boundedPercentDecode(value: string): string | null {
  if (value.length > ANALYZER_LIMITS.expandedBytes * 3) return null;
  try {
    const decoded = decodeURIComponent(value);
    return utf8Length(decoded) <= ANALYZER_LIMITS.expandedBytes ? decoded : null;
  } catch {
    return null;
  }
}

/**
 * Count the source fields and decode supported URI parameters together so
 * omission counts use the same boundaries as the parsed highlights. Preserve
 * literal plus signs. Decline duplicate supported names because platforms
 * can disagree on which value to use.
 */
function queryFields(
  query: string,
  supported: readonly string[],
): { readonly count: number; readonly values: ReadonlyMap<string, string> } | null {
  const pairs = query.split("&");
  if (pairs.length > ANALYZER_LIMITS.logicalFields) return null;
  const values = new Map<string, string>();
  let count = 0;
  for (const pair of pairs) {
    if (pair === "") continue;
    count += 1;
    const equals = pair.indexOf("=");
    const encodedKey = equals === -1 ? pair : pair.slice(0, equals);
    // RFC 6068 percent-encodes header field names as well as values, so the
    // key must decode before the comparison catches encoded bcc or body.
    const key = boundedPercentDecode(encodedKey);
    if (key === null) return null;
    const name = key.toLowerCase();
    if (!supported.includes(name)) continue;
    if (values.has(name)) return null;
    // URI query syntax permits a key without "=". For a recognized name it
    // is a present empty value, not an absent parameter; this also catches a
    // key-only occurrence followed by a valued duplicate.
    const decoded = boundedPercentDecode(equals === -1 ? "" : pair.slice(equals + 1));
    if (decoded === null || !structuredValueFits(decoded)) return null;
    values.set(name, decoded);
  }
  return { count, values };
}

function isGlobalNumber(value: string): boolean {
  return /^\+(?=[0-9().-]*[0-9])(?:[0-9().-]*[0-9][0-9().-]*)$/u.test(value);
}

function isPhoneContext(value: string): boolean {
  if (isGlobalNumber(value)) return true;
  return /^(?:[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)(?:\.(?:[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?))*$/iu.test(
    value,
  );
}

function isPlausibleTelephoneSubscriber(value: string): boolean {
  const [subscriber = "", ...parameters] = value.split(";");
  const global = subscriber.startsWith("+");
  if (global) {
    if (!isGlobalNumber(subscriber)) return false;
  } else if (!/^(?=[0-9A-F*#().-]*[0-9A-F])[0-9A-F*#().-]+$/iu.test(subscriber)) {
    return false;
  }

  const seen = new Set<string>();
  let hasPhoneContext = false;
  let hasExtension = false;
  let hasIsub = false;
  for (const parameter of parameters) {
    const equals = parameter.indexOf("=");
    const name = (equals === -1 ? parameter : parameter.slice(0, equals)).toLowerCase();
    const parameterValue = equals === -1 ? undefined : parameter.slice(equals + 1);
    if (
      !/^[a-z0-9-]+$/u.test(name) ||
      (parameterValue !== undefined &&
        (parameterValue === "" || /[;,\s?#]/u.test(parameterValue)))
    ) {
      return false;
    }
    if (seen.has(name)) return false;
    seen.add(name);
    if (name === "phone-context") {
      if (parameterValue === undefined || !isPhoneContext(parameterValue)) return false;
      hasPhoneContext = true;
    } else if (name === "ext") {
      if (
        parameterValue === undefined ||
        !/^(?=[0-9().-]*[0-9])[0-9().-]+$/u.test(parameterValue)
      ) {
        return false;
      }
      hasExtension = true;
    } else if (name === "isub") {
      if (parameterValue === undefined) return false;
      hasIsub = true;
    }
  }
  if (hasExtension && hasIsub) return false;
  return global ? !hasPhoneContext : hasPhoneContext;
}

function hasPlausibleMessageRecipients(value: string): boolean {
  return value !== "" && value.split(",").every(isPlausibleTelephoneSubscriber);
}

function hasValidGeoCoordinates(value: string): boolean {
  const [tuple = "", ...parameters] = value.split(";");
  const parts = tuple.split(",");
  if (parts.length !== 2 && parts.length !== 3) return false;
  const decimal = /^-?\d+(?:\.\d+)?$/u;
  if (!parts.every((part) => decimal.test(part))) return false;
  const [latitude = Number.NaN, longitude = Number.NaN, altitude] = parts.map(Number);
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180 ||
    (altitude !== undefined && !Number.isFinite(altitude))
  ) {
    return false;
  }
  const seen = new Set<string>();
  let hasCrs = false;
  for (const [index, parameter] of parameters.entries()) {
    const equals = parameter.indexOf("=");
    const name = (equals === -1 ? parameter : parameter.slice(0, equals)).toLowerCase();
    const parameterValue = equals === -1 ? undefined : parameter.slice(equals + 1);
    if (
      !/^[a-z0-9-]+$/u.test(name) ||
      (parameterValue !== undefined &&
        (parameterValue === "" || /[;\s?#]/u.test(parameterValue))) ||
      seen.has(name)
    ) {
      return false;
    }
    seen.add(name);
    if (name === "crs") {
      if (index !== 0 || parameterValue?.toLowerCase() !== "wgs84") return false;
      hasCrs = true;
    } else if (name === "u") {
      const expectedIndex = hasCrs ? 1 : 0;
      if (
        index !== expectedIndex ||
        parameterValue === undefined ||
        !/^\d+(?:\.\d+)?$/u.test(parameterValue)
      ) {
        return false;
      }
    }
  }
  return true;
}

function hasEncodedPartitionDelimiter(value: string): boolean {
  return /%(?:2c|3b|3d|3f)/iu.test(value);
}

const PAYMENT_SCHEMES = new Set([
  "bitcoin", "ethereum", "lightning", "monero", "payto", "solana", "upi", "zcash",
]);
const KNOWN_APP_SCHEMES = new Set(["ftp", "javascript", "tg", "sgnl"]);

function parseApplicationUri(text: string): AnalysisReport | null {
  const schemeMatch = /^([a-z][a-z0-9+.-]*):(.*)$/is.exec(text);
  if (schemeMatch === null) return null;
  const scheme = (schemeMatch[1] ?? "").toLowerCase();
  const rest = schemeMatch[2] ?? "";
  const fields = new ReportFields();

  if (scheme === "mailto") {
    // RFC 6068 excludes the fragment. Split before decoding so that a
    // literal # cannot add headers and %23 still carries data.
    const fragment = rest.indexOf("#");
    const mail = fragment < 0 ? rest : rest.slice(0, fragment);
    const question = mail.indexOf("?");
    const address = boundedPercentDecode(question < 0 ? mail : mail.slice(0, question));
    if (address === null || !structuredValueFits(address)) return null;
    const headers = queryFields(question < 0 ? "" : mail.slice(question + 1), [
      "to", "cc", "bcc", "subject", "body",
    ]);
    if (headers === null) return null;
    const to = headers.values.get("to");
    const cc = headers.values.get("cc");
    const bcc = headers.values.get("bcc");
    const subject = headers.values.get("subject");
    const body = headers.values.get("body");
    // RFC 6068 combines the addr-spec part with the "to" header field; mail
    // clients address both, so the summary must show both and never render
    // an empty recipient row as if the message had no recipient.
    const recipients = [address, to ?? ""].filter((value) => value !== "").join(", ");
    if (recipients !== "") {
      fields.add("recipient", "Email recipient", recipients, PRIVATE_FIELD);
    }
    if (cc !== undefined) {
      fields.add("cc", "Email CC", cc, PRIVATE_FIELD);
    }
    if (bcc !== undefined) {
      fields.add("bcc", "Email BCC", bcc, PRIVATE_FIELD);
    }
    if (subject !== undefined) {
      fields.add("subject", "Email subject", subject, PRIVATE_FIELD);
    }
    if (body !== undefined) {
      fields.add("body", "Email body", body, { ...PRIVATE_FIELD, collapsed: true });
    }
    if (fragment >= 0) {
      fields.add("fragment", "Fragment", "Excluded from email fields", { reportPolicy: "safe" });
    }
    // A nonempty destination and a nonempty "to" each contribute a field,
    // even when combined into one row. A blank "to" adds no recipient.
    if (!fields.add("summary", "Action", "Email details (inspect only)", {
      kind: "count",
      count: headers.count + Number(address !== ""),
      omittedCount: headers.count - headers.values.size + Number(to === ""),
      reportPolicy: "safe",
    })) return null;
    return inertReport("email", fields);
  }
  if (["sms", "smsto", "mms", "mmsto"].includes(scheme)) {
    const colonForm = scheme === "smsto" || scheme === "mmsto";
    // SMSTO/MMSTO are legacy colon-form conventions rather than RFC 5724
    // query URIs. Preserve every character after the recipient delimiter as
    // the message body, including literal question marks.
    const fragment = colonForm ? -1 : rest.indexOf("#");
    const message = fragment < 0 ? rest : rest.slice(0, fragment);
    const question = colonForm ? -1 : message.indexOf("?");
    const target = question < 0 ? message : message.slice(0, question);
    const messageQuery = question < 0 ? "" : message.slice(question + 1);
    const colon = colonForm ? target.indexOf(":") : -1;
    if (!colonForm && target.includes(":")) return null;
    const rawRecipient = colon === -1 ? target : target.slice(0, colon);
    if (hasEncodedPartitionDelimiter(rawRecipient)) return null;
    // RFC 5724 destinations may carry ;phone-context and comma-separated
    // extra recipients; show the complete telephone-subscriber list.
    const recipient = colonForm ? rawRecipient : boundedPercentDecode(rawRecipient);
    if (
      recipient === null ||
      !structuredValueFits(recipient) ||
      !hasPlausibleMessageRecipients(recipient)
    ) {
      return null;
    }
    // In the legacy form even a well-formed %XX escape is literal text.
    const colonBody = colon === -1 ? undefined : target.slice(colon + 1);
    if (colonBody !== undefined && !structuredValueFits(colonBody)) return null;
    const params = queryFields(messageQuery, ["body"]);
    if (params === null) return null;
    const body = colonBody ?? params.values.get("body");
    if (recipient !== "") {
      fields.add("recipient", "Message recipient", recipient, PRIVATE_FIELD);
    }
    if (body !== undefined) {
      fields.add("body", "Message body", body, { ...PRIVATE_FIELD, collapsed: true });
    }
    if (fragment >= 0) {
      fields.add("fragment", "Fragment", "Excluded from message fields", { reportPolicy: "safe" });
    }
    fields.add("summary", "Action", "Message details (inspect only)", {
      kind: "count",
      count: 1 + params.count + Number(colonBody !== undefined),
      omittedCount: params.count - params.values.size,
      reportPolicy: "safe",
    });
    return inertReport("sms", fields);
  }
  if (scheme === "tel") {
    if (hasEncodedPartitionDelimiter(rest)) return null;
    const number = boundedPercentDecode(rest);
    if (
      number === null ||
      !structuredValueFits(number) ||
      !isPlausibleTelephoneSubscriber(number)
    ) {
      return null;
    }
    fields.add("number", "Telephone number", number, PRIVATE_FIELD);
    return inertReport("telephone", fields);
  }
  if (scheme === "geo") {
    const question = rest.indexOf("?");
    const location = question < 0 ? rest : rest.slice(0, question);
    if (hasEncodedPartitionDelimiter(location)) return null;
    const coordinates = boundedPercentDecode(location);
    if (
      coordinates === null ||
      !structuredValueFits(coordinates) ||
      !hasValidGeoCoordinates(coordinates)
    ) {
      return null;
    }
    // Android map searches often use 0,0 as a placeholder for the query.
    // Showing that tuple as the destination would be misleading.
    if (question >= 0) {
      if (rest.includes("#") || !structuredValueFits(text)) return null;
      const search = queryFields(rest.slice(question + 1), ["q"])?.values.get("q");
      return search?.trim() ? maskedUnparsedSensitiveReport(text, "map") : null;
    }
    fields.add("coordinates", "Coordinates", coordinates, PRIVATE_FIELD);
    return inertReport("geo", fields);
  }

  // Scheme syntax alone also matches names, domains and ordinary prose.
  // A spaced note is text. Keep it masked because it can still contain
  // personal information. Bookmark wrappers can legitimately have spaces.
  const paymentRelated = PAYMENT_SCHEMES.has(scheme);
  const known = KNOWN_APP_SCHEMES.has(scheme);
  if (!known && !paymentRelated && scheme !== "mebkm" && scheme !== "url" && /\s/u.test(rest)) {
    return maskedUnparsedSensitiveReport(text);
  }
  const summary =
    rest === ""
      ? "URI scheme only (no payload)"
      : paymentRelated
        ? "Payment-related URI (payload not validated)"
        : known
          ? "URI scheme recognized; payload not validated"
          : "Possible URI (payload not validated)";
  // Only a fixed vocabulary may appear outside the masked source.
  if (known || paymentRelated) {
    fields.add("scheme", "URI scheme", scheme, { reportPolicy: "safe" });
  }
  fields.add(
    "summary",
    paymentRelated ? "Payment" : "Action",
    summary,
    { reportPolicy: "safe" },
  );
  return inertReport(paymentRelated ? "payment" : "custom-uri", fields);
}

/** Ordered structured-payload registry after the HTTP(S) parser. */
export function analyzeStructuredText(text: string): StructuredContent | null {
  const privateContent = (report: AnalysisReport | null = null): StructuredContent => ({
    report: report ?? maskedUnparsedSensitiveReport(text),
    addressSources: [],
  });
  // Padding can prevent a recognized personal payload from parsing. Do
  // not silently strip it and act on a different string, or let it opt a
  // secret out of masking. Preserve the entire original for review.
  const unpadded = text.trimStart();
  // This covers the same scheme grammar as parseApplicationUri, including
  // non-web app links and any future payment schemes.
  if (unpadded !== text && /^[a-z][a-z0-9+.-]*:/i.test(unpadded)) {
    return privateContent();
  }
  if (/^WIFI:/i.test(text)) {
    return privateContent(parseWifi(text));
  }
  if (/^(?:otpauth|otpauth-migration):/i.test(text)) {
    return privateContent(parseOtp(text));
  }
  if (/^DPP:/i.test(text)) {
    return privateContent(parseDpp(text));
  }
  if (/^BEGIN:VCARD(?:\r?\n|\r)/i.test(text)) {
    return parseCardLines(text) ?? privateContent();
  }
  if (/^MECARD:/i.test(text)) {
    return parseMecard(text) ?? privateContent();
  }
  if (/^BEGIN:(?:VCALENDAR|VEVENT)(?:\r?\n|\r)/i.test(text)) {
    return parseCalendar(text) ?? privateContent();
  }
  const report = parseApplicationUri(text);
  if (report === null) {
    // A malformed personal URI must not become ordinary prose.
    return /^(?:sms|smsto|mms|mmsto|mailto|tel|geo):/i.test(text) ? privateContent() : null;
  }
  if (report.kind === "sms" || report.kind === "email") {
    const body = report.displayFields.find((field) => field.id === "body")?.actionValue;
    if (body === undefined) return privateContent(report);
    // A legacy body can itself wrap an encoded address. This hint never
    // changes the displayed text or the authority of a literal address.
    const hint = /^(?:smsto|mmsto):/iu.test(text) && !/\bhttps?:\/\//iu.test(body)
      ? boundedPercentDecode(body) ?? body
      : body;
    return { report, addressSources: [hint] };
  }
  if (report.kind === "custom-uri" && /^MEBKM:/iu.test(text)) {
    const fields = parseDelimitedFields(text.slice(6));
    const addresses = fields?.filter(({ key }) => key === "URL" || key === "TITLE");
    return { report, addressSources: addresses?.map((field) => field.value) ?? [] };
  }
  // A spaced note is still masked, even when it carries an explicit
  // address. Protected formats and failed parses were handled above.
  if ((report.kind === "text" && /^[a-z][a-z0-9+.-]*:[ \t]+/iu.test(text)) ||
      (report.kind === "custom-uri" && /^URL:/iu.test(text))) {
    return { report, addressSources: [text] };
  }
  return privateContent(report);
}
