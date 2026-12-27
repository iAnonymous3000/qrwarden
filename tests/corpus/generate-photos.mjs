// Optional fixture generator. See encoding.md for isolated inputs.
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import sharp from "sharp";

const bwip = createRequire(import.meta.url)(resolve(process.argv[2]));
const save = (name, data) => writeFile(new URL(name, import.meta.url), data);

for (const [bcid, text] of [
  ["datamatrix", "https://matrix.example.org/entry"],
  ["azteccode", "https://aztec.example.org/train"],
]) {
  const png = await bwip.toBuffer({ bcid, text, scale: 8, padding: 4, backgroundcolor: "ffffff" });
  await save("bwip-" + bcid + ".png", png);
}

function ticket(host) {
  const text = "https://" + host + ".example.org/garage";
  const [{ pixx, pixs }] = bwip.raw({ bcid: "qrcode", text, eclevel: "M" });
  return (x, y, size) => {
    const col = Math.floor((x / size + 0.5) * pixx);
    const row = Math.floor((y / size + 0.5) * pixx);
    return col >= 0 && row >= 0 && col < pixx && row < pixx && pixs[row * pixx + col];
  };
}

// Synthetic printed tickets photographed from a slight angle. Generate
// directly in sensor coordinates so orientation changes the picker layout.
async function photo(name, width, height, orientation) {
  const portrait = orientation === 6;
  const left = ticket(portrait ? "east" : "meter");
  const right = ticket("west");
  const pixels = Buffer.alloc(width * height * 3);
  let seed = 77;
  let offset = 0;
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const u = portrait ? (height - row - 0.5) / height : (col + 0.5) / width;
      const v = portrait ? (col + 0.5) / width : (row + 0.5) / height;
      const east = !portrait || u < 0.5;
      const x = u - (portrait ? (east ? 0.24 : 0.76) : 0.5);
      const y = (v - 0.5) * (portrait ? width / height : height / width);
      const skew = east ? 0.06 : -0.04;
      const a = (x + y * skew) / (1 - 0.3 * y);
      const b = (y - x * skew) / (1 - 0.3 * y);
      const paper = Math.abs(a) < 0.18 && Math.abs(b) < 0.14;
      const shadow = Math.abs(a - 0.006) < 0.18 && Math.abs(b - 0.01) < 0.14;
      const stripe = b < -0.102 || (b > 0.104 && b < 0.11 && Math.abs(a) < 0.12);
      const ink = paper && (east ? left : right)(a, b, portrait ? 0.145 : 0.031);
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const light = 14 * u - 21 * v + (seed >>> 29) - 3;
      const tone = paper ? (ink ? 34 : stripe ? 91 : 236) : (shadow ? 68 : 119);
      const tint = paper ? (stripe ? -36 : 4) : 13;
      pixels[offset++] = tone + light + tint;
      pixels[offset++] = tone + light;
      pixels[offset++] = tone + light - tint;
    }
  }
  const jpeg = await sharp(pixels, { raw: { width, height, channels: 3 } })
    .blur(0.8).jpeg({ quality: 80, chromaSubsampling: "4:2:0" }).toBuffer();
  // A single TIFF Orientation SHORT in IFD0. No camera, time or location data.
  const exif = Buffer.from(
    "ffe1002245786966000049492a0008000000010012010300010000000000000000000000",
    "hex",
  );
  exif.writeUInt16LE(orientation, 28);
  await save(name, Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]));
}

await photo("phone-12mp-rotated.jpg", 4032, 3024, 6);
await photo("phone-16mp-upright.jpg", 4608, 3456, 0);
await photo("phone-24mp-over.jpg", 6000, 4000, 1);
