import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

import { validateCycloneDxJson } from "../../scripts/release/generate-sbom.mjs";
import { addReaderInventory, verifyReaderInventory } from "../../scripts/release/reader-inventory.mjs";
import { parseHashManifest, sha256 } from "../../scripts/release/release-contract.mjs";
import { readerFiles, readerFixture, readerInput, readerPath } from "./reader-fixture";

const version = "1.0.1";
const fixture = readerFixture(version);
const entries = parseHashManifest(fixture.manifest, "dist") as { name: string; digest: string }[];
const binary = "pkg:generic/zxing_reader.wasm@3.1.9";
const reader = "pkg:npm/zxing-wasm@3.1.9";
const cpp = "pkg:generic/zxing-cpp@3.2.2";
const cppRevision = "16f1d281f280700abb73ea14b16f6af197a98a09";
const sdkRevision = "77bd61788958e87dc61248b1b6675294bcc46290";
const wasmHash = "98354cd653ca45dd875673c34ab4b0e995672f3eda758d6ab79a1ed8b77811f1";

interface Inventory {
  components: { purl: string; name: string; version: string }[];
  dependencies: { ref: string; dependsOn: string[] }[];
}

describe("native reader inventory", () => {
  it("ties the published bytes and supplemental notices to the reviewed build inputs", async () => {
    const sbom: Inventory = JSON.parse(fixture.sbom);
    await validateCycloneDxJson(fixture.sbom);
    verifyReaderInventory(sbom, entries);
    expect(sha256(readerFiles[readerPath])).toBe(wasmHash);
    const notice = await readFile(new URL("../../release/reader-NOTICE.txt", import.meta.url));
    const component = (purl: string) => sbom.components.find((item) => item.purl === purl);
    expect(component(binary)).toMatchObject({
      type: "file", "mime-type": "application/wasm",
      hashes: [{ alg: "SHA-256", content: wasmHash }],
      properties: [{ name: "qrwarden:reader:notice-sha256", value: sha256(notice) }],
    });
    const inputs = [
      ["zxing-cpp", "3.2.2", "Apache-2.0", cppRevision],
      ["libzueci", "1.0.1", "BSD-3-Clause", cppRevision],
      ["librscpp", cppRevision, "Apache-2.0", cppRevision],
      ["stb_image", "2.32", "MIT", "9f755b604db3492df2cbeb39bf84b81e3e3932e3"],
      ["emscripten", "7.0.4", "MIT", sdkRevision],
      ["musl", "1.2.6", "MIT", sdkRevision],
    ] as const;
    for (const [name, pinned, license, revision] of inputs) {
      expect(component(`pkg:generic/${name}@${pinned}`)).toMatchObject({
        type: "library", name, version: pinned, licenses: [{ license: { id: license } }],
        externalReferences: [{ type: "vcs", url: expect.stringContaining(revision) }],
      });
    }
    const children = (ref: string) => sbom.dependencies.find((item) => item.ref === ref)?.dependsOn;
    expect(children(reader)).toEqual([binary]);
    expect(children(binary)).toEqual([
      "pkg:generic/emscripten@7.0.4", "pkg:generic/musl@1.2.6", "pkg:generic/stb_image@2.32", cpp,
    ]);
    expect(children(cpp)).toEqual([`pkg:generic/librscpp@${cppRevision}`, "pkg:generic/libzueci@1.0.1"]);
  });

  it("includes the reader when generating an SBOM from a fresh raw inventory", async () => {
    const root = path.resolve(import.meta.dirname, "../..");
    const metadata = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { version: string };
    const raw = readerInput(metadata.version);
    const input = {
      ...raw,
      metadata: {
        ...raw.metadata,
        tools: { components: [{ type: "application", group: "@cyclonedx", name: "cyclonedx-npm", version: "7.0.1" }] },
      },
    };
    const tmp = await mkdtemp(path.join(os.tmpdir(), "qrwarden-reader-"));
    try {
      const source = path.join(tmp, "raw.json");
      const output = path.join(tmp, "sbom.json");
      await writeFile(source, JSON.stringify(input));
      await promisify(execFile)(process.execPath, [
        "scripts/release/generate-sbom.mjs", "--commit", "a".repeat(40), "--epoch", "1750000000",
        "--raw-input", source, "--output", output,
      ], { cwd: root });
      verifyReaderInventory(JSON.parse(await readFile(output, "utf8")), entries);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("keeps npm edges and orders the added components and dependencies independently of input order", () => {
    const generate = (reverse: boolean) => {
      const raw = readerInput(version);
      const other = "pkg:npm/%40types/emscripten@1.41.5";
      raw.dependencies[1]!.dependsOn.push(other);
      raw.dependencies.push({ ref: other, dependsOn: [] });
      if (reverse) raw.dependencies.reverse();
      addReaderInventory(raw);
      return raw;
    };
    const result = generate(false);
    expect(generate(true)).toEqual(result);
    expect(result.dependencies.find(({ ref }) => ref === reader)?.dependsOn)
      .toEqual([binary, "pkg:npm/%40types/emscripten@1.41.5"]);
  });

  it.each(["version", "URL", "integrity", "missing wrapper", "disconnected wrapper"])(
    "stops generation on unreviewed reader %s", (change) => {
      const raw = readerInput(version);
      const wrapper = raw.components[0]!;
      const tarball = wrapper.externalReferences[0]!;
      if (change === "version") wrapper.version = "3.2.0";
      if (change === "URL") tarball.url += ".other";
      if (change === "integrity") tarball.hashes[0]!.content = "0".repeat(128);
      if (change === "missing wrapper") raw.components = [];
      if (change === "disconnected wrapper") raw.dependencies[0]!.dependsOn = [];
      expect(() => addReaderInventory(raw)).toThrow(/SBOM/u);
    },
  );

  it.each(["missing", "duplicate", "retagged", "disconnected", "replaced bytes"])(
    "rejects a %s native record on independent readback", (change) => {
      const sbom: Inventory = JSON.parse(fixture.sbom);
      const native = sbom.components.find(({ purl }) => purl === cpp)!;
      if (change === "missing") sbom.components = sbom.components.filter(({ purl }) => purl !== cpp);
      if (change === "duplicate") sbom.components.push(native);
      if (change === "retagged") native.version = "unreviewed";
      if (change === "disconnected") sbom.dependencies.find(({ ref }) => ref === cpp)!.dependsOn = [];
      const candidate = change === "replaced bytes"
        ? JSON.parse(fixture.sbom.replace(wasmHash, "0".repeat(64))) : sbom;
      expect(() => verifyReaderInventory(candidate, entries)).toThrow(/SBOM/u);
    },
  );

  it("requires exactly one archived reader matching the reviewed WASM", () => {
    const sbom: Inventory = JSON.parse(fixture.sbom);
    const wasm = entries.find(({ name }) => name.endsWith(".wasm"))!;
    for (const invalid of [
      entries.filter(({ name }) => !name.endsWith(".wasm")),
      [...entries, { ...wasm, name: "dist/assets/reader-abcdefgh2.wasm" }],
      [{ ...wasm, name: "dist/other.wasm" }],
      [{ ...wasm, digest: "0".repeat(64) }],
    ]) expect(() => verifyReaderInventory(sbom, invalid)).toThrow("reviewed reader binary");
  });
});
