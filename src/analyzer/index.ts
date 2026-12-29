import dataStatus from "../../release/data-status.json";
import { hasValidFrozenBytes, ReportFields } from "./limits";
import { addLinkContext, possibleWebAddress } from "./linkContext";
import { createReport, signal } from "./report";
import { analyzeStructuredText, maskedUnparsedSensitiveReport } from "./structured";
import type {
  AnalysisReport,
  AnalyzerFrozenBytes,
  AnalyzerInput,
} from "./types";
import { analyzeHttpUrl } from "./url";

export type {
  ActionPolicy,
  AnalysisReport,
  AnalysisSignal,
  AnalysisSignalCode,
  AnalyzerFrozenBytes,
  AnalyzerInput,
  AnalyzerTextDecoding,
  DisplayField,
  DisplayFieldKind,
  PayloadKind,
  ReportFieldPolicy,
  SignalLevel,
} from "./types";
export { ANALYZER_LIMITS } from "./limits";
export { loginSeparator, urlDelimiterPresence, type UrlDelimiterPresence } from "./url";
export { ANALYZER_VERSION, PERMANENT_LIMITATIONS } from "./report";
export { tentativeFormat } from "./structured";

export const ANALYZER_DATA_STATUS = Object.freeze({
  releaseReady: dataStatus.releaseReady,
  publicSuffix: Object.freeze({
    captured: dataStatus.publicSuffix.captured,
    completeness: dataStatus.publicSuffix.completeness,
  }),
  ianaSpecialPurpose: Object.freeze({
    captured: dataStatus.ianaSpecialPurpose.captured,
    completeness: dataStatus.ianaSpecialPurpose.completeness,
  }),
  ianaSpecialUseDomains: Object.freeze({
    captured: dataStatus.ianaSpecialUseDomains.captured,
    completeness: dataStatus.ianaSpecialUseDomains.completeness,
  }),
  linkShorteners: Object.freeze({
    reviewed: dataStatus.linkShorteners.reviewed,
  }),
  unicodeSecurity: Object.freeze({
    captured: dataStatus.unicodeSecurity.captured,
    unicodeVersion: dataStatus.unicodeSecurity.unicodeVersion,
    completeness: dataStatus.unicodeSecurity.completeness,
  }),
});

function binaryReport(bytes: AnalyzerFrozenBytes, reason?: string): AnalysisReport {
  const fields = new ReportFields();
  if (reason === "unsupported-eci") {
    fields.add("encoding", "Declared text encoding", "Unsupported ECI assignment", { reportPolicy: "safe" });
  }
  if (!hasValidFrozenBytes(bytes)) {
    fields.add("byte-count", "Byte count", "Unavailable", {
      kind: "count",
      reportPolicy: "safe",
    });
    fields.add("hex-preview", "Hexadecimal preview", "Unavailable", { kind: "hex" });
  } else {
    const previewCharacters = 256 * 2;
    const preview = bytes.hex.slice(0, previewCharacters);
    fields.add("byte-count", "Byte count", String(bytes.byteLength), {
      kind: "count",
      count: bytes.byteLength,
      reportPolicy: "safe",
    });
    fields.add(
      "hex-preview",
      "Hexadecimal preview",
      bytes.byteLength > 256
        ? `${preview}… (${bytes.byteLength} bytes total)`
        : preview || "Empty",
      {
        kind: "hex",
        collapsed: true,
        count: bytes.byteLength,
        omittedCount: Math.max(0, bytes.byteLength - 256),
      },
    );
  }
  return createReport({ kind: "binary", fields: fields.value });
}

function inertReaderText(
  kind: "gs1" | "iso-15434",
  text: string,
): AnalysisReport {
  const fields = new ReportFields();
  fields.add(
    "format",
    "Structured format",
    kind === "gs1" ? "GS1" : "ISO/IEC 15434",
    { reportPolicy: "safe" },
  );
  fields.add("content", "Decoded content", text, {
    collapsed: true,
  });
  return createReport({ kind, fields: fields.value });
}

function textReport(text: string, possibleShiftJis?: string): AnalysisReport {
  const fields = new ReportFields();
  fields.add("text", "Text", text, { collapsed: true });
  if (possibleShiftJis !== undefined) {
    fields.add("possible-shift-jis", "Possible Japanese text (Shift JIS)", possibleShiftJis, {
      sensitive: true,
      masked: true,
    });
  }
  return createReport({ kind: "text", fields: fields.value });
}

function emptyReport(): AnalysisReport {
  const fields = new ReportFields();
  fields.add("content", "QR content", "Empty", { reportPolicy: "safe" });
  return createReport({ kind: "empty", fields: fields.value });
}

const EXACT_STRUCTURED_SOURCE_FIELD_IDS = new Set([
  "original",
  "text",
  "otp-payload",
  "dpp-payload",
]);

/**
 * Structured summaries are intentionally selective, but the decoder output
 * must never be lost. Reserve the exact source before re-budgeting highlights,
 * then render it last so the useful parsed fields stay prominent.
 */
function ensureExactStructuredSource(
  report: AnalysisReport,
  text: string,
): AnalysisReport {
  const alreadyRetainsExactSource = report.displayFields.some(
    (field) =>
      EXACT_STRUCTURED_SOURCE_FIELD_IDS.has(field.id) &&
      field.actionValue === text,
  );
  if (alreadyRetainsExactSource) return report;

  const fields = new ReportFields();
  fields.add("original", "Original QR content", text, {
    sensitive: true,
    masked: true,
    collapsed: true,
  });
  const original = fields.value[0]!;

  // Reserving the exact source first leaves less budget than the parser had,
  // so a field that fit in the parsed report can fail to be re-added here.
  // Discarding that answer produces a report that looks complete while a row
  // the parser did surface — a Wi-Fi password, behind a long SSID and the
  // WPA2-Enterprise identities — is simply absent, with nothing to say so. A
  // payload can be crafted to land in exactly that state, which turns "this
  // is what the code contains" into a claim the report cannot support.
  let retainedEveryField = true;
  for (const field of report.displayFields) {
    if (!fields.add(field.id, field.label, field.actionValue, {
      kind: field.kind,
      sensitive: field.sensitive,
      masked: field.masked,
      collapsed: field.collapsed,
      ...(field.count === undefined ? {} : { count: field.count }),
      ...(field.omittedCount === undefined
        ? {}
        : { omittedCount: field.omittedCount }),
      reportPolicy: field.reportPolicy,
      ...(field.reportValue === undefined
        ? {}
        : { reportValue: field.reportValue }),
    })) {
      retainedEveryField = false;
    }
  }

  // Fail closed, as every other limit in the analyzer does: show the whole
  // payload as masked, collapsed, inert evidence rather than a structured
  // summary that quietly omits part of what was decoded.
  if (!retainedEveryField) return maskedUnparsedSensitiveReport(text);

  const highlights = fields.value.slice(1);
  return createReport({
    ...report,
    fields: [...highlights, original],
  });
}

function reportForDecodedText(
  contentType: string,
  text: string,
  rawBytes: AnalyzerFrozenBytes,
): AnalysisReport {
  if (contentType === "GS1") {
    return inertReaderText("gs1", text);
  }
  if (contentType === "ISO15434") {
    return inertReaderText("iso-15434", text);
  }
  if (contentType !== "Text") return binaryReport(rawBytes);

  const url = analyzeHttpUrl(text);
  if (url !== null) return addLinkContext(url, text);
  const possible = possibleWebAddress(text);
  if (possible !== null) return possible;
  const structured = analyzeStructuredText(text);
  if (structured !== null) {
    const report = ensureExactStructuredSource(structured.report, text);
    // A budget fallback has lost the parsed fields. Discard their hints too.
    return report.kind === structured.report.kind
      ? addLinkContext(report, text, structured.addressSources)
      : report;
  }
  if (text === "") return emptyReport();
  return addLinkContext(textReport(text), text, [text]);
}

function appendAssumedIso88591Signal(
  report: AnalysisReport,
  decoding: Extract<AnalyzerInput["decoding"], { readonly kind: "text" }>,
): AnalysisReport {
  if (decoding.encoding !== "iso-8859-1" || decoding.eci !== null) {
    return report;
  }

  return createReport({
    ...report,
    fields: report.displayFields,
    signals: [
      ...report.signals,
      signal(
        "assumed-iso-8859-1",
        "context",
        "ISO-8859-1 assumed (no ECI marker)",
        "The symbol did not declare an ECI encoding, and its bytes were not valid UTF-8, so QRWarden interpreted them as ISO-8859-1.",
      ),
    ],
  });
}

/**
 * Pure decoder-to-report boundary. Decoder DecodeResult is structurally
 * compatible with AnalyzerInput, so the analyzer retains no worker object.
 */
export function analyzeDecodeResult(input: AnalyzerInput): AnalysisReport {
  const { decoding } = input;
  if (decoding.kind !== "text") return binaryReport(input.rawBytes, decoding.reason);

  // A QR Kanji reading is display evidence only. Neither it nor a possible
  // alternative reading may be parsed as an address or structured action.
  if (input.contentType === "Text" && decoding.eci === null &&
      (decoding.encoding === "shift_jis" || decoding.possibleShiftJis !== undefined)) {
    return appendAssumedIso88591Signal(textReport(decoding.text, decoding.possibleShiftJis), decoding);
  }

  const report = reportForDecodedText(
    input.contentType,
    decoding.text,
    input.rawBytes,
  );
  return appendAssumedIso88591Signal(report, decoding);
}

function frozenBytesForText(text: string): AnalyzerFrozenBytes {
  const bytes = new TextEncoder().encode(text);
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return Object.freeze({ byteLength: bytes.byteLength, hex });
}

/** Convenience entry point for pure analyzer tests and non-worker callers. */
export function analyzeText(text: string, contentType = "Text"): AnalysisReport {
  return analyzeDecodeResult({
    rawBytes: frozenBytesForText(text),
    contentType,
    decoding: {
      kind: "text",
      text,
      encoding: "utf-8",
      eci: null,
    },
  });
}
