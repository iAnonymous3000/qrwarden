import { constants as fs } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { crc32, inflateRawSync } from "node:zlib";

import { assertReleaseVersion, compareBytes, parseHashManifest, sha256 } from "./release-contract.mjs";

// The distribution is currently under 2 MiB unpacked. Bound both inputs and
// the complete inflated tar independently, including headers and padding.
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
const BLOCK = 512;
const RECORD = 20 * BLOCK;
const GZIP_HEADER = Buffer.from("1f8b0800000000000203", "hex"); // GNU gzip -n -9 on Unix

// Both unsigned and signed candidates are read through the descriptor we
// inspected. Never follow a replaced link or wait on a pipe after listing.
export async function readRegularFile(file, limit = undefined) {
  const handle = await open(file, fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error(`not a regular file: ${file}`);
    if (limit === undefined) return await handle.readFile();
    if (stat.size > limit) throw new Error("oversized distribution input");
    const bytes = Buffer.alloc(stat.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const { bytesRead } = await handle.read(bytes, count, bytes.length - count);
      if (!bytesRead) break;
      count += bytesRead;
    }
    if (count !== stat.size) throw new Error("distribution input changed while reading");
    return bytes.subarray(0, count);
  } finally {
    await handle.close();
  }
}

// Use contract-owned names, never a path taken from a downloaded file.
export async function readDistFiles(directory, version) {
  const base = `qrwarden-${assertReleaseVersion(version)}`;
  const archive = `${base}-dist.tar.gz`;
  const manifest = `${base}-dist-files.sha256`;
  return new Map([
    [archive, await readRegularFile(path.join(directory, archive), MAX_ARCHIVE_BYTES)],
    [manifest, await readRegularFile(path.join(directory, manifest), MAX_MANIFEST_BYTES)],
  ]);
}

function unpack(bytes) {
  if (bytes.length > MAX_ARCHIVE_BYTES || !bytes.subarray(0, 10).equals(GZIP_HEADER)) {
    throw new Error("expected a bounded GNU gzip -n -9 distribution archive");
  }
  // gunzip accepts concatenated members. Consume one raw stream and check its
  // exact boundary, CRC and output length. Nothing is extracted to disk.
  const { buffer, engine } = inflateRawSync(bytes.subarray(10), {
    info: true, maxOutputLength: MAX_ARCHIVE_BYTES,
  });
  const end = 10 + engine.bytesWritten;
  if (end + 8 !== bytes.length || bytes.readUInt32LE(end) !== crc32(buffer) ||
      bytes.readUInt32LE(end + 4) !== buffer.length) {
    throw new Error("invalid or concatenated distribution gzip stream");
  }
  return buffer;
}

function expectedMembers(manifest, root) {
  const members = new Map([[`${root}/`, null]]);
  for (const { name, digest } of parseHashManifest(manifest, "dist")) {
    const target = `${root}/${name.slice("dist/".length)}`;
    if (target.length > 100 || !/^[A-Za-z0-9._/-]+$/u.test(target)) {
      throw new Error("distribution path does not fit the short ASCII ustar contract");
    }
    for (let i = target.indexOf("/"); i !== -1; i = target.indexOf("/", i + 1)) {
      const directory = target.slice(0, i);
      if (members.has(directory)) throw new Error("distribution file also used as a directory");
      members.set(`${directory}/`, null);
    }
    members.set(target, digest);
  }
  // GNU tar --sort=name sorts each directory separately before descending.
  const key = (name) => name.replaceAll("/", "\0");
  return [...members].sort(([left], [right]) => compareBytes(key(left), key(right)));
}

function octal(header, offset) {
  const digits = header.toString("latin1", offset, offset + 11);
  if (!/^[0-7]{11}$/u.test(digits)) throw new Error("invalid distribution tar size or timestamp");
  return Number.parseInt(digits, 8);
}

// Match the whole GNU ustar header, including its padding. This rules out
// links, special files, path prefixes, PAX overrides and GNU long names.
function expectedHeader(name, size, epoch, octalDevices) {
  const header = Buffer.alloc(BLOCK);
  const directory = name.endsWith("/");
  header.write(name);
  header.write(directory ? "0000755" : "0000644", 100);
  header.write("0000000", 108); // UID
  header.write("0000000", 116); // GID
  header.write((directory ? 0 : size).toString(8).padStart(11, "0"), 124);
  header.write(epoch.toString(8).padStart(11, "0"), 136);
  header.fill(0x20, 148, 156);
  header.write(directory ? "5" : "0", 156);
  header.write("ustar", 257);
  header.write("00", 263);
  if (octalDevices) {
    header.write("0000000", 329); // device major
    header.write("0000000", 337); // device minor
  }
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, "0"), 148);
  header[154] = 0;
  return header;
}

export function verifyDistArchive(files, version, epoch) {
  const root = `qrwarden-${assertReleaseVersion(version)}-dist`;
  const bytes = files.get(`${root}-files.sha256`);
  if (bytes.length > MAX_MANIFEST_BYTES) throw new Error("oversized distribution manifest");
  const manifest = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const members = expectedMembers(manifest, root);
  const tar = unpack(files.get(`${root}.tar.gz`));
  // GNU tar 1.34 (Debian Bookworm) writes octal zeros for unused device
  // fields. GNU tar 1.35 leaves them empty. Require one convention throughout.
  const octalDevices = tar[329] === 0x30;
  let offset = 0;
  for (const [name, digest] of members) {
    const header = tar.subarray(offset, offset + BLOCK);
    const size = octal(header, 124);
    epoch ??= octal(header, 136);
    if (!header.equals(expectedHeader(name, size, epoch, octalDevices))) {
      throw new Error(`distribution archive header mismatch for ${name}`);
    }
    offset += BLOCK;
    const end = offset + size;
    if (end > tar.length || (digest !== null && sha256(tar.subarray(offset, end)) !== digest)) {
      throw new Error(`distribution archive bytes do not match the manifest for ${name}`);
    }
    offset = Math.ceil(end / BLOCK) * BLOCK;
    if (tar.subarray(end, offset).some((byte) => byte !== 0)) {
      throw new Error("nonzero distribution archive member padding");
    }
  }
  // GNU tar emits two end blocks and zero-fills the last 20-block record.
  if (tar.length !== Math.ceil((offset + 2 * BLOCK) / RECORD) * RECORD ||
      tar.subarray(offset).some((byte) => byte !== 0)) {
    throw new Error("unexpected distribution archive entries or invalid end padding");
  }
}
