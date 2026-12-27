import { gzipSync } from "node:zlib";

export const epoch = 1_750_000_000;
export const distRoot = "qrwarden-0.1.0-dist";
export const standardFiles = { "_headers": "headers\n", "index.html": "index\n" };

export function gzipTar(tar: Buffer) {
  const bytes = gzipSync(tar, { level: 9 });
  bytes[9] = 3; // Match the Unix OS field even when zlib is built for macOS.
  return bytes;
}

export function checksumHeader(header: Buffer) {
  header.fill(" ", 148, 156);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
}

// Build small independent fixtures without requiring GNU tools on a Mac.
// Object insertion order is intentional so tests can exercise wrong order.
export function tarFixture(files: Record<string, string | Buffer | null> = standardFiles, root = distRoot) {
  const parts: Buffer[] = [];
  const number = (value: number, length: number) => value.toString(8).padStart(length - 1, "0") + "\0";
  for (const [name, data] of Object.entries({ "": null, ...files })) {
    const directory = data === null;
    const bytes = Buffer.from(data ?? "");
    const header = Buffer.alloc(512);
    header.write([
      `${root}/${name}`.padEnd(100, "\0"),
      number(directory ? 0o755 : 0o644, 8), number(0, 8), number(0, 8),
      number(bytes.length, 12), number(epoch, 12), "        ",
      directory ? "5" : "0", "\0".repeat(100), "ustar\0", "00",
      "\0".repeat(64), number(0, 8), number(0, 8),
    ].join(""));
    checksumHeader(header);
    parts.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  const body = Buffer.concat(parts);
  return Buffer.concat([body, Buffer.alloc(1024)], Math.ceil((body.length + 1024) / 10240) * 10240);
}
