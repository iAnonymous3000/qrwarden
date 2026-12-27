import recovery from "../release/key-recovery-input.schema.json" with { type: "json" };
import transition from "../release/key-transition-input.schema.json" with { type: "json" };
import { readRegularFile } from "./release/dist-archive.mjs";
import { isReleaseCommand } from "./release/release-contract.mjs";
import { releaseKeyOwner, signingFromPublicKey } from "./release/release-identity.mjs";

const schemas = { transition, recovery };

export function validateKeyInput(kind, input) {
  if (!Object.hasOwn(schemas, kind)) throw new Error("expected transition or recovery");
  const { required, properties } = schemas[kind];
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).length !== required.length || !required.every((key) => Object.hasOwn(input, key))) {
    throw new Error(`expected exactly the fields of the key ${kind} input schema`);
  }
  // Both contracts are closed, flat objects of required strings. Apply the
  // actual schema literals and patterns, then check their relationships.
  for (const key of required) {
    const rule = properties[key];
    const value = input[key];
    if (typeof value !== "string" || (rule.const !== undefined && value !== rule.const) ||
        (rule.pattern && !new RegExp(rule.pattern, "u").test(value))) {
      throw new Error(`invalid ${key} in key ${kind} input`);
    }
  }
  if (input["dns-owner"] !== releaseKeyOwner(input["canonical-domain"]) + ".") {
    throw new Error("dns-owner must be the absolute release key owner for canonical-domain");
  }

  const successor = signingFromPublicKey(
    "untrusted comment: QRWarden successor\n" + input["successor-minisign-public-key"] + "\n",
  );
  if (successor.sha256Fingerprint !== input["successor-key-sha256"]) {
    throw new Error("successor-key-sha256 does not match the successor public key");
  }
  const prior = kind === "transition" ? "previous-key-sha256" : "compromised-key-sha256";
  if (input[prior] === successor.sha256Fingerprint) throw new Error("key fingerprints must differ");

  if (kind === "recovery") {
    if ((input["last-trusted-tag"] === "none") !== (input["last-trusted-commit"] === "none")) {
      throw new Error("last-trusted-tag and last-trusted-commit must both be none or both be supplied");
    }
    const value = input["incident-url"];
    const url = URL.parse(value);
    if (!url || !url.hostname || url.username || url.password || !/^https:\/\/[^/@?#]+(?:[/?]|$)/u.test(value) ||
        /[\\\x00-\x1f\x7f]/u.test(value)) {
      throw new Error("incident-url must be an HTTPS URL without credentials or a fragment");
    }
  }
}

export async function readKeyInput(kind, file) {
  const bytes = await readRegularFile(file, 64 * 1024);
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  let input;
  try {
    input = JSON.parse(text);
  } catch {
    throw new Error("expected a UTF-8 JSON key input");
  }
  validateKeyInput(kind, input);
  // JSON.parse keeps only the last duplicate. Each surviving name/value
  // pair accounts for exactly two string tokens in these flat schemas.
  if (text.match(/"(?:[^"\\]|\\.)*"/gu)?.length !== 2 * Object.keys(input).length) {
    throw new Error("duplicate key input field");
  }
  return input;
}

if (isReleaseCommand(import.meta)) {
  try {
    const [kind, file, extra] = process.argv.slice(2);
    if (!Object.hasOwn(schemas, kind) || !file || extra !== undefined) {
      throw new Error("usage: node scripts/validate-key-input.mjs transition|recovery <input.json>");
    }
    await readKeyInput(kind, file);
    process.stdout.write(`key ${kind} input is valid\n`);
  } catch (error) {
    process.stderr.write(`key input: ${error.message}\n`);
    process.exitCode = 1;
  }
}
