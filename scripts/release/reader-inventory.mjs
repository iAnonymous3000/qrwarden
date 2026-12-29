// Candidate screening and offline verification import this without npm.
import { isDeepStrictEqual } from "node:util";
import { compareBytes, npmPurl } from "./release-contract.mjs";

// Review the package, native sources and notices together. The npm package
// covers the JS adapter as well as several binaries. We ship only its reader.
export const READER_VERSION = "3.1.9";
export const READER_PURL = npmPurl("zxing-wasm", READER_VERSION);
export const READER_TARBALL = `https://registry.npmjs.org/zxing-wasm/-/zxing-wasm-${READER_VERSION}.tgz`;
export const READER_INTEGRITY =
  "sha512-JcAPYEebzxAg739eg3d3x9CQEFFDL/kjeFExjAT976w2ULqdOz5spxSZhi+QC/Ge8vF6Q8jGHhNsjGtoNSeu/Q==";
export const READER_WASM_SHA256 = "98354cd653ca45dd875673c34ab4b0e995672f3eda758d6ab79a1ed8b77811f1";
export const READER_NOTICE_SHA256 = "5369afb0fcd266d57f8995c8a8c3ca3d951c9e4402232466adcc9dfb056c454e";

const binding = "2c002980a06a7159f30965837ad8fe91ce060101";
const zxing = "16f1d281f280700abb73ea14b16f6af197a98a09";
const stb = "9f755b604db3492df2cbeb39bf84b81e3e3932e3";
const emscripten = "77bd61788958e87dc61248b1b6675294bcc46290";
export const READER_SOURCES = Object.freeze({ binding, zxing, stb, emscripten });
const cppSource = `https://github.com/zxing-cpp/zxing-cpp/tree/${zxing}`;
const sdkSource = `https://github.com/emscripten-core/emscripten/tree/${emscripten}`;
const wasm = "zxing_reader.wasm";
const wasmPurl = `pkg:generic/${wasm}@${READER_VERSION}`;

// Versions here describe the source inputs selected by upstream's READER
// build, not independently reproduced native objects. Only the distributed
// file has a byte hash. A vendored library without a release uses its revision.
function readerGraph() {
  const components = [];
  const dependencies = [];
  function add(component, dependsOn = []) {
    const purl = `pkg:generic/${component.name}@${component.version}`;
    components.push({ ...component, "bom-ref": purl, purl });
    dependencies.push({ ref: purl, dependsOn: dependsOn.sort(compareBytes) });
    return purl;
  }
  function library(name, version, license, url, dependsOn) {
    return add({
      type: "library", name, version,
      licenses: [{ license: { id: license } }],
      externalReferences: [{ type: "vcs", url }],
    }, dependsOn);
  }
  const eci = library("libzueci", "1.0.1", "BSD-3-Clause", `${cppSource}/core/src/libzueci`);
  const rs = library("librscpp", zxing, "Apache-2.0", `${cppSource}/core/src/librscpp`);
  const cpp = library("zxing-cpp", "3.2.2", "Apache-2.0", cppSource, [eci, rs]);
  const image = library("stb_image", "2.32", "MIT", `https://github.com/nothings/stb/blob/${stb}/stb_image.h`);
  const runtime = library("emscripten", "7.0.4", "MIT", sdkSource);
  const libc = library("musl", "1.2.6", "MIT", `${sdkSource}/system/lib/libc/musl`);
  add({
    type: "file", name: wasm, version: READER_VERSION, "mime-type": "application/wasm",
    hashes: [{ alg: "SHA-256", content: READER_WASM_SHA256 }],
    description: "Published reader binary. Dependencies describe the reviewed upstream build inputs.",
    externalReferences: [
      { type: "build-system", url: `https://github.com/Sec-ant/zxing-wasm/blob/${binding}/src/cpp/CMakeLists.txt` },
      { type: "vcs", url: `https://github.com/Sec-ant/zxing-wasm/tree/${binding}/src/cpp` },
    ],
    properties: [{ name: "qrwarden:reader:notice-sha256", value: READER_NOTICE_SHA256 }],
  }, [cpp, image, runtime, libc]);
  return { components, dependencies };
}

function unique(items, predicate, label) {
  const matches = Array.isArray(items) ? items.filter(predicate) : [];
  if (matches.length !== 1) throw new Error(`SBOM requires exactly one ${label}`);
  return matches[0];
}

function dependency(sbom, ref) {
  return unique(sbom.dependencies, (item) => item?.ref === ref, `dependency record for ${ref}`);
}

function checkReader(sbom) {
  const wrapper = unique(
    sbom.components,
    (item) => item?.name === "zxing-wasm" || item?.purl === READER_PURL || item?.["bom-ref"] === READER_PURL,
    "zxing-wasm component",
  );
  const distribution = unique(wrapper.externalReferences, (item) => item?.type === "distribution",
    "zxing-wasm distribution");
  const integrity = Buffer.from(READER_INTEGRITY.slice("sha512-".length), "base64").toString("hex");
  if (wrapper.name !== "zxing-wasm" || wrapper.version !== READER_VERSION || wrapper.type !== "library" ||
      (wrapper.scope ?? "required") !== "required" || wrapper.purl !== READER_PURL ||
      wrapper["bom-ref"] !== READER_PURL || distribution.url !== READER_TARBALL ||
      !isDeepStrictEqual(distribution.hashes, [{ alg: "SHA-512", content: integrity }])) {
    throw new Error("SBOM reader differs from the reviewed npm archive");
  }
  const application = sbom.metadata?.component;
  const root = application?.["bom-ref"];
  if (application?.name !== "qrwarden" || application.type !== "application" || !root ||
      root !== application.purl || root.split("?")[0] !== npmPurl("qrwarden", application.version)) {
    throw new Error("SBOM reader requires the QRWarden application root");
  }
  unique(dependency(sbom, root).dependsOn, (ref) => ref === READER_PURL, "application dependency on zxing-wasm");
  const wrapperEdges = dependency(sbom, READER_PURL).dependsOn;
  unique(wrapperEdges, (ref) => ref === wasmPurl, "dependency on the reader binary");
  const { components, dependencies } = readerGraph();
  for (const expected of components) {
    const actual = unique(sbom.components, (item) =>
      item?.purl?.startsWith(`pkg:generic/${expected.name}@`) || item?.["bom-ref"] === expected.purl, expected.purl);
    if (!isDeepStrictEqual(actual, expected)) throw new Error(`SBOM reader component differs: ${expected.name}`);
  }
  for (const expected of dependencies) {
    if (!isDeepStrictEqual(dependency(sbom, expected.ref), expected)) {
      throw new Error(`SBOM reader dependencies differ: ${expected.ref}`);
    }
  }
}

export function addReaderInventory(sbom) {
  const { components, dependencies } = readerGraph();
  const wrapper = dependency(sbom, READER_PURL);
  wrapper.dependsOn.push(wasmPurl);
  wrapper.dependsOn.sort(compareBytes);
  sbom.components.push(...components);
  sbom.components.sort((a, b) => compareBytes(a.purl, b.purl));
  sbom.dependencies.push(...dependencies);
  sbom.dependencies.sort((a, b) => compareBytes(a.ref, b.ref));
  checkReader(sbom);
}

export function verifyReaderInventory(sbom, distEntries) {
  checkReader(sbom);
  const binaries = distEntries.filter(({ name }) => name.endsWith(".wasm"));
  if (binaries.length !== 1 || !/^dist\/assets\/reader-[A-Za-z0-9_-]{8}\.wasm$/u.test(binaries[0].name) ||
      binaries[0].digest !== READER_WASM_SHA256) {
    throw new Error("distribution does not match the reviewed reader binary");
  }
}
