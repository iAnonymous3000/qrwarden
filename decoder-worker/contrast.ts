// Only the disposable, opaque, full-size file raster is eligible. Keep the
// first read untouched. No extra image buffer or crop to map back to the file.
const MIN_RETRY_RANGE = 8;

/**
 * Prepare the worker's RGBA buffer in place for ZXing's FixedThreshold read.
 * Return false for a nearly uniform image rather than turning a few levels
 * of quantization noise into black and white. This is a retry heuristic.
 */
export function prepareContrastRetry(pixels: Uint8ClampedArray): boolean {
  let low = 255;
  let high = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    // The fixed binarizer can sample just one color channel. Give every
    // channel the same BT.601 luma, rounded as in the reader's first pass.
    const value = (306 * pixels[i]! + 601 * pixels[i + 1]! + 117 * pixels[i + 2]! + 512) >> 10;
    pixels[i] = pixels[i + 1] = pixels[i + 2] = value;
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  if (high - low < MIN_RETRY_RANGE) return false;

  // FixedThreshold divides 0..127 from 128..255. When all pixels fall
  // on one side, center their range across that boundary. Keep intermediate
  // shades so the reader can still average them at smaller scales.
  if (high < 128 || low >= 128) {
    const shift = 127 - Math.floor((high + low) / 2);
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i] = pixels[i + 1] = pixels[i + 2] = pixels[i]! + shift;
    }
  }
  return true;
}
