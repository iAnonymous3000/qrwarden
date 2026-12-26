import type { AnalysisSignalCode } from "../analyzer";
import { COPY, type SignalGlossaryCopy } from "../copy";

export type SignalGlossaryEntry = SignalGlossaryCopy;

/** Adding a signal without an explanation must fail the build. */
export const SIGNAL_GLOSSARY: Readonly<
  Record<AnalysisSignalCode, SignalGlossaryEntry>
> = COPY.signalGlossary;

export const SIGNAL_GLOSSARY_CODES = Object.freeze(
  Object.keys(SIGNAL_GLOSSARY) as readonly AnalysisSignalCode[],
);
