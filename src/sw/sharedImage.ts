import { imageFileProblem, MAX_FILE_BYTES } from "../image/policy";
import type { SharePayload } from "./protocol";

// Earlier manifests requested one file. Allow space for its name, disposition,
// boundary and headers without admitting an unbounded second form field.
const MAX_FORM_BYTES = MAX_FILE_BYTES + 64 * 1024;
const PARSE_TIMEOUT_MS = 10_000;

function classify(form: FormData): SharePayload {
  const files = form.getAll("image").filter((entry): entry is File => entry instanceof File);
  if (files.length > 1) return { kind: "rejected", reason: "multiple-files" };
  const file = files[0];
  if (file === undefined || file.size === 0) return { kind: "rejected", reason: "unreadable" };
  switch (imageFileProblem(file)) {
    case "image-too-large": return { kind: "rejected", reason: "too-large" };
    case "unsupported-image-type": return { kind: "rejected", reason: "unsupported-type" };
    case null: return { kind: "image", file };
  }
}

/**
 * Bound bytes before multipart parsing. A navigation POST need not expose a
 * Content-Length. Use the browser's multipart parser behind a counting stream
 * so the ordinary single-file limit still applies to the decoded File.
 */
export async function parseSharedImage(request: Request): Promise<SharePayload> {
  const unreadable = { kind: "rejected", reason: "unreadable" } as const;
  const oversized = { kind: "rejected", reason: "too-large" } as const;
  const abort = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let size = 0;
  try {
    const body = request.body;
    const type = request.headers.get("Content-Type");
    if (body === null || type === null || !/^multipart\/form-data\s*;/iu.test(type)) return unreadable;
    if (Number(request.headers.get("Content-Length")) > MAX_FORM_BYTES) {
      void body.cancel().catch(() => undefined);
      return oversized;
    }
    const limit = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > MAX_FORM_BYTES) {
          controller.error(new RangeError("Share exceeds the form limit"));
          return;
        }
        controller.enqueue(chunk);
      },
    });
    const bounded = body.pipeThrough(limit, { signal: abort.signal });
    const response = new Response(bounded, { headers: { "Content-Type": type } });
    // A stalled source must relinquish its slot. A parser that settles after
    // cancellation has no delivery side effects and cannot publish twice.
    return await Promise.race([
      response.formData().then(classify),
      new Promise<SharePayload>((resolve) => {
        timeout = setTimeout(() => {
          resolve(unreadable);
          abort.abort();
        }, PARSE_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return size > MAX_FORM_BYTES ? oversized : unreadable;
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}
