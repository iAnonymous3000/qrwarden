import { readFileSync } from "node:fs";
import { addReaderInventory } from "../../scripts/release/reader-inventory.mjs";
import { renderHashManifest, sha256 } from "../../scripts/release/release-contract.mjs";
import { gzipTar, standardFiles, tarFixture } from "./dist-fixture";

// Keep the native artifact real even in otherwise synthetic signed sets.
export const readerPath = "assets/reader-abcdefgh.wasm";
export const readerFiles = {
  _headers: standardFiles._headers,
  "assets/": null,
  [readerPath]: readFileSync(new URL("../../node_modules/zxing-wasm/dist/reader/zxing_reader.wasm", import.meta.url)),
  "index.html": standardFiles["index.html"],
};

export function readerInput(version: string) {
  const locked = JSON.parse(readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8"))
    .packages["node_modules/zxing-wasm"] as { version: string; integrity: string; resolved: string };
  const purl = "pkg:npm/zxing-wasm@" + locked.version;
  const root = "pkg:npm/qrwarden@" + version;
  const hash = Buffer.from(locked.integrity.slice("sha512-".length), "base64").toString("hex");
  return {
    bomFormat: "CycloneDX", specVersion: "1.6", version: 1,
    metadata: { component: { type: "application", "bom-ref": root, name: "qrwarden", purl: root, version } },
    components: [{
      type: "library", "bom-ref": purl, name: "zxing-wasm", version: locked.version, purl,
      externalReferences: [{
        type: "distribution", url: locked.resolved, hashes: [{ alg: "SHA-512", content: hash }],
      }],
    }],
    dependencies: [{ ref: root, dependsOn: [purl] }, { ref: purl, dependsOn: [] as string[] }],
  };
}

export function readerSbom(version: string) {
  const sbom = readerInput(version);
  addReaderInventory(sbom);
  return JSON.stringify(sbom);
}

export function readerFixture(version: string) {
  return {
    archive: gzipTar(tarFixture(readerFiles, `qrwarden-${version}-dist`)),
    manifest: renderHashManifest(Object.entries(readerFiles).flatMap(([name, bytes]) =>
      bytes === null ? [] : [{ name, digest: sha256(bytes) }]), "dist"),
    sbom: readerSbom(version),
  };
}
