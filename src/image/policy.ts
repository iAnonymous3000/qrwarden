/** Shared by the picker, share target and worker before reading any pixels. */
export const MAX_FILE_BYTES = 25_000_000;

/** Accepted before header inspection in both the document and share target. */
export const IMAGE_TYPES: readonly string[] = ["image/jpeg", "image/png", "image/webp"];

/** An empty MIME type is common for a local file. The decoder still checks
 * encoded headers, matching types, dimensions and structure before rasterizing. */
export function imageFileProblem(file: File): "image-too-large" | "unsupported-image-type" | null {
  if (file.size > MAX_FILE_BYTES) return "image-too-large";
  if (file.type !== "" && !IMAGE_TYPES.includes(file.type)) return "unsupported-image-type";
  return null;
}
