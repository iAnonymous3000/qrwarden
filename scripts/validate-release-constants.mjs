import { readFile } from "node:fs/promises";
import { commitSigners, SIGNERS_FILE } from "./release/commit-signers.mjs";
import {
  checkKeyFile,
  KEY_FILE,
  validateReleaseConstants,
} from "./release/release-identity.mjs";

const mode = process.argv[2];
if (mode !== "--development" && mode !== "--release") {
  throw new Error("usage: node scripts/validate-release-constants.mjs --development|--release");
}

const root = new URL("../", import.meta.url);
const constants = JSON.parse(await readFile(new URL("release/constants.json", root), "utf8"));
const options = { development: mode === "--development" };
const errors = validateReleaseConstants(constants, options);
if (Array.isArray(constants.maintainers)) {
  try {
    commitSigners(await readFile(new URL(SIGNERS_FILE, root), "utf8"), constants.maintainers, options);
  } catch (error) {
    errors.push(SIGNERS_FILE + ": " + error.message);
  }
}
if (errors.length === 0) {
  try {
    checkKeyFile(constants.signing, await readFile(new URL(KEY_FILE, root), "utf8"), options);
  } catch (error) {
    errors.push(error.code === "ENOENT" ? "missing " + KEY_FILE : error.message);
  }
}
if (errors.length > 0) {
  for (const error of errors) process.stderr.write("release constants: " + error + "\n");
  process.exitCode = 1;
} else {
  process.stdout.write("release constants are valid for " + mode.slice(2) + "\n");
}
