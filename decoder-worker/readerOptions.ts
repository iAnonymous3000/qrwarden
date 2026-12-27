import type { ReaderOptions } from "zxing-wasm/reader";

import { MAX_SELECTION_CODES } from "../src/decoder/limits";
import { SUPPORTED_READER_FORMATS } from "./symbolProfiles";

/** The complete matrix-symbology reader configuration. */
export const readerOptions = Object.freeze({
  formats: SUPPORTED_READER_FORMATS,
  tryHarder: true,
  tryRotate: true,
  tryInvert: true,
  tryDownscale: false,
  tryDenoise: false,
  binarizer: "LocalAverage",
  isPure: false,
  downscaleThreshold: 500,
  downscaleFactor: 3,
  minLineCount: 2,
  // See one extra symbol so the user never picks from a truncated list.
  maxNumberOfSymbols: MAX_SELECTION_CODES + 1,
  validateOptionalChecksum: false,
  returnErrors: false,
  eanAddOnSymbol: "Ignore",
  textMode: "Plain",
  characterSet: "UTF8",
  tryCode39ExtendedMode: true,
} as const);

/** zxing-wasm's public type uses a mutable array, so each read gets a copy. */
export function makeReaderOptions(
  pass: "file" | "file-contrast" | "camera" | "smoke" = "smoke",
): ReaderOptions {
  return {
    ...readerOptions,
    // Additional scales help on noisy photos. Keep the live camera loop
    // and the startup check at their existing cost.
    tryDownscale: pass === "file" || pass === "file-contrast",
    binarizer: pass === "file-contrast" ? "GlobalHistogram" : readerOptions.binarizer,
    formats: [...readerOptions.formats] as NonNullable<ReaderOptions["formats"]>,
  };
}
