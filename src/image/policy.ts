/** Shared by the picker, share target and worker before reading any pixels. */
export const MAX_FILE_BYTES = 25_000_000;

/** Accepted before header inspection in both the document and share target. */
export const IMAGE_TYPES: readonly string[] = ["image/jpeg", "image/png", "image/webp"];

/** A local file's type can be absent or inferred from a renamed extension.
 * Only supported labels and missing labels may reach the format checks. */
export function acceptsImageLabel(type: string): boolean {
  return type === "" || IMAGE_TYPES.includes(type);
}

export function imageFileProblem(file: File): "image-too-large" | "unsupported-image-type" | null {
  if (file.size > MAX_FILE_BYTES) return "image-too-large";
  if (!acceptsImageLabel(file.type)) return "unsupported-image-type";
  return null;
}
