// Independent check only. Never install this output or give the native build
// access to a release job, package cache, signing credentials or scan data.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

import { READER_SOURCES, READER_WASM_SHA256 } from "./reader-inventory.mjs";
import { isReleaseCommand } from "./release-contract.mjs";

// Linux x86-64, emsdk 7.0.4. See the upstream revisions table in DEPENDENCIES.md.
const release = "ab1a3ed05d0a9121828449ac081d2b918b96756b";
const sdkHash = "826d71f43a2ed9fcd304d2ee6167c489716933556a72e4302b62c84b64068786";

async function checkHash(file, expected, log) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  const actual = hash.digest("hex");
  log(`${actual}  ${path.basename(file)}`);
  if (actual !== expected) throw new Error(`${path.basename(file)} differs from the reviewed hash ${expected}`);
}

export async function rebuildReader(root, { execute = execFileSync, log = (line) => process.stdout.write(line + "\n") } = {}) {
  const env = {
    HOME: root, PATH: process.env.PATH, LC_ALL: "C", TZ: "UTC",
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
    EM_CONFIG: path.join(root, "emscripten.cfg"),
  };
  const run = (cwd, file, ...args) => execute(file, args, {
    cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], timeout: 600_000,
  }).trim();
  const checkout = (name, repo, revision) => {
    const dir = path.join(root, name);
    run(root, "git", "init", "--quiet", "--template=", dir);
    run(dir, "git", "fetch", "--no-tags", "--depth=1", `https://github.com/${repo}.git`, revision);
    run(dir, "git", "checkout", "--quiet", "--detach", revision);
    if (run(dir, "git", "rev-parse", "HEAD") !== revision) throw new Error(`unexpected revision of ${repo}`);
    log(`${repo} ${revision}`);
    return dir;
  };
  const { binding, zxing, stb, emscripten } = READER_SOURCES;
  const wrapper = checkout("wrapper", "Sec-ant/zxing-wasm", binding);
  if (run(wrapper, "git", "rev-parse", "HEAD:zxing-cpp") !== zxing) throw new Error("reader submodule changed");
  checkout("wrapper/zxing-cpp", "zxing-cpp/zxing-cpp", zxing);
  const headers = checkout("stb", "nothings/stb", stb);

  const archive = path.join(root, "wasm-binaries.tar.xz");
  run(root, "curl", "--fail", "--silent", "--show-error", "--proto", "=https",
    "--max-time", "180", "--max-filesize", "536870912", "--output", archive,
    `https://storage.googleapis.com/webassembly/emscripten-releases-builds/linux/${release}/wasm-binaries.tar.xz`);
  await checkHash(archive, sdkHash, log);
  run(root, "tar", "--no-same-owner", "-xf", archive);
  const sdk = path.join(root, "install");
  env.PATH = path.join(sdk, "emscripten") + path.delimiter + env.PATH;
  await writeFile(env.EM_CONFIG, [
    "LLVM_ROOT = " + JSON.stringify(path.join(sdk, "bin")),
    "BINARYEN_ROOT = " + JSON.stringify(sdk),
    "NODE_JS = " + JSON.stringify([process.execPath]), "",
  ].join("\n"), { flag: "wx" });
  const version = run(root, "emcc", "--version").split("\n")[0];
  if (!version.includes(emscripten)) throw new Error("unexpected Emscripten source revision");
  log(version);
  log(run(root, "cmake", "--version").split("\n")[0]);
  run(wrapper, "emcmake", "cmake", "-S", "src/cpp", "-B", "build/wasm",
    "-DTARGET=READER", "-DSTB_IMAGE_INCLUDE_DIR=" + headers);
  run(wrapper, "cmake", "--build", "build/wasm", "-j2");
  await checkHash(path.join(wrapper, "src/reader/zxing_reader.wasm"), READER_WASM_SHA256, log);
}

if (isReleaseCommand(import.meta)) {
  if (process.argv.length !== 2) throw new Error("usage: node scripts/release/rebuild-reader.mjs");
  if (process.platform !== "linux" || process.arch !== "x64") {
    throw new Error("Use a clean Linux x86-64 runner for the reader comparison.");
  }
  const root = await mkdtemp(path.join(tmpdir(), "qrwarden-reader-"));
  try {
    await rebuildReader(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
