import { domainToASCII } from "node:url";
import { sha256 } from "./release-contract.mjs";

export const KEY_FILE = "public/.well-known/qrwarden-release-key.pub";
const PENDING_FINGERPRINT = "<SET_MINISIGN_KEY_FINGERPRINT>";
export const PENDING_KEY = "<SET_MINISIGN_PUBLIC_KEY>";
export const DEVELOPMENT_KEY_FILE =
  "untrusted comment: QRWarden development placeholder - not a release key\nUNCONFIGURED_DEVELOPMENT_BUILD\n";
const PENDING_DOMAIN = "<SET_CANONICAL_PRODUCTION_DOMAIN>";

function validHost(domain) {
  return typeof domain === "string" && domain.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/.test(domain) &&
    domainToASCII(domain) === domain;
}

// Each contact must also work as one literal OpenSSH allowed_signers
// principal. Keep this subset identical for roster and key enrollment.
export function isMaintainerPrincipal(email) {
  if (typeof email !== "string") return false;
  const [local, domain, ...extra] = email.split("@");
  return extra.length === 0 && validHost(domain) &&
    /^[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*$/u.test(local);
}

export function releaseKeyOwner(domain) {
  const prefix = "_qrwarden-release-key.";
  if (!validHost(domain) || prefix.length + domain.length > 253) {
    throw new Error("production.canonicalDomain must be a lowercase ASCII hostname with room for the DNS key owner");
  }
  // Reject the special-use namespaces, the entire infrastructure-only
  // .arpa tree, and ICANN's private-use .internal. The release tests check
  // every pinned IANA suffix. Passing this check cannot prove DNS control.
  if (/\.(?:alt|arpa|internal|invalid|local|localhost|onion|test)$/u.test(domain) ||
      /(?:^|\.)example(?:\.|$)|(?:^|\.)(?:pages|workers)\.dev$/u.test(domain)) {
    throw new Error("production.canonicalDomain needs a custom hostname under the operator's DNS control");
  }
  return prefix + domain;
}

// Only the 42 public bytes participate in the QRWarden fingerprint.
// Treat the comment as text. Never echo rejected input in a diagnostic.
export function signingFromPublicKey(text) {
  const error = new Error("signing.minisignPublicKey must be a two-line Minisign Ed25519 .pub file");
  if (typeof text !== "string" || isPlaceholder(text) || /[\x00-\x09\x0b-\x1f\x7f]/.test(text)) throw error;
  const lines = text.replace(/\n$/, "").split("\n");
  // Minisign 0.12 reads a comment into a 1024-byte buffer before the key.
  // Leave room for the newline and NUL. A bare -P argument is not a file.
  if (lines.length !== 2 || !lines[0].startsWith("untrusted comment: ") ||
      lines[0].trimEnd() !== lines[0] || Buffer.byteLength(lines[0]) > 1022 ||
      !/^[A-Za-z0-9+/]{56}$/.test(lines[1])) throw error;
  const bytes = Buffer.from(lines[1], "base64");
  if (bytes.length !== 42 || !bytes.subarray(0, 2).equals(Buffer.from("Ed")) ||
      bytes.toString("base64") !== lines[1]) throw error;
  return { minisignPublicKey: text.replace(/\n$/, "") + "\n", sha256Fingerprint: sha256(bytes) };
}

export function checkKeyFile(signing, contents, { development = false } = {}) {
  if (development && signing?.minisignPublicKey === PENDING_KEY && signing.sha256Fingerprint === PENDING_FINGERPRINT) {
    if (contents !== DEVELOPMENT_KEY_FILE) throw new Error("the unconfigured build must carry the development key marker");
    return;
  }
  const { minisignPublicKey, sha256Fingerprint } = signingFromPublicKey(signing?.minisignPublicKey);
  if (signing.sha256Fingerprint !== sha256Fingerprint) {
    throw new Error("signing.sha256Fingerprint does not match the decoded Minisign key blob");
  }
  if (contents !== minisignPublicKey) {
    throw new Error("well-known public key must byte-match release constants");
  }
}

function isPlaceholder(value) {
  return /[<>]|CHANGE_ME|SET_BEFORE_RELEASE|\bTODO\b|^\$\{[^}]+\}$|^__[^_]+__$/i.test(value);
}

// This rejects an unfinished notice. A reviewer still needs to verify the
// operator's facts, retention policy and actual contact route independently.
export function validatePrivacyNotice(markdown) {
  const sections = markdown.split(/^## Canonical service[ \t]*\r?$/mu);
  if (sections.length !== 2) return ["PRIVACY.md needs one canonical service notice"];
  const rows = sections[1].split(/^## /mu, 1)[0].split(/\r?\n/u)
    .map((line) => line.split("|").map((cell) => cell.trim()));
  const errors = [];
  for (const field of [
    "Effective date", "Responsible operator or controller", "Hosting provider",
    "Request metadata handling and retention", "Privacy rights and requests", "Privacy contact",
  ]) {
    const matches = rows.filter((row) => row[1] === field);
    const value = matches[0]?.[2];
    if (matches.length !== 1 || matches[0].length !== 4 || !value ||
        isPlaceholder(value) || /^(?:pending|unset|tbd)\b/iu.test(value)) {
      errors.push(`PRIVACY.md needs one completed row for ${field}`);
    } else if (field === "Effective date") {
      const time = Date.parse(`${value}T00:00:00Z`);
      if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) {
        errors.push("PRIVACY.md needs a valid effective date in YYYY-MM-DD format");
      }
    }
  }
  return errors;
}

export function validateReleaseConstants(constants, { development = false, pendingRoster = development } = {}) {
  const errors = [];
  function closed(value, label, keys) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      errors.push(label + " must be an object");
      return false;
    }
    const actual = Object.keys(value);
    if (actual.length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) {
      errors.push(label + " keys must be exactly " + keys.join(", "));
    }
    return true;
  }

  function literal(value, label) {
    if (typeof value !== "string" || !value || value.trim() !== value || /[\x00-\x1f\x7f]/.test(value)) {
      errors.push(label + " must be a nonempty single line without surrounding whitespace");
    } else if (isPlaceholder(value)) {
      errors.push(label + " still contains a release placeholder");
    } else {
      return true;
    }
    return false;
  }

  if (!closed(constants, "constants", [
    "schemaVersion", "product", "production", "cloudflare", "github", "maintainers", "signing",
  ])) return errors;

  const { product, production, cloudflare, github, maintainers, signing } = constants;
  if (constants.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  if (closed(product, "product", ["workingName", "workerName"])) {
    if (product.workingName !== "QRWarden") errors.push("product.workingName must be QRWarden until clearance changes it in review");
    if (product.workerName !== "qrwarden") errors.push("product.workerName must be qrwarden");
  }
  if (closed(cloudflare, "cloudflare", ["accountId"]) &&
      literal(cloudflare.accountId, "cloudflare.accountId") && !/^[a-f0-9]{32}$/.test(cloudflare.accountId)) {
    errors.push("cloudflare.accountId must be exactly 32 lowercase hexadecimal characters");
  }
  if (closed(github, "github", ["owner", "repository"])) {
    if (literal(github.owner, "github.owner") && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(github.owner)) {
      errors.push("github.owner is not a valid GitHub owner literal");
    }
    if (literal(github.repository, "github.repository") && !/^[A-Za-z0-9._-]{1,100}$/.test(github.repository)) {
      errors.push("github.repository is not a valid repository-name literal");
    }
  }

  // Development permits the original unset pairs, never half-configured values.
  if (closed(production, "production", ["canonicalDomain", "dnsReleaseKeyOwner"])) {
    const { canonicalDomain, dnsReleaseKeyOwner } = production;
    if (!(development && canonicalDomain === PENDING_DOMAIN && dnsReleaseKeyOwner === "<SET_DNS_RELEASE_KEY_OWNER>")) {
      if (literal(canonicalDomain, "production.canonicalDomain")) {
        try {
          if (dnsReleaseKeyOwner !== releaseKeyOwner(canonicalDomain)) {
            errors.push("production.dnsReleaseKeyOwner must exactly match _qrwarden-release-key.<canonicalDomain>");
          }
        } catch (error) {
          errors.push(error.message);
        }
      } else {
        literal(dnsReleaseKeyOwner, "production.dnsReleaseKeyOwner");
      }
    }
  }

  if (!Array.isArray(maintainers) || maintainers.length < 2) {
    errors.push("maintainers must contain at least two named identities");
  } else {
    const names = new Set();
    const emails = new Set();
    for (const [i, entry] of maintainers.entries()) {
      const label = "maintainers[" + i + "]";
      if (!closed(entry, label, ["name", "email"])) continue;
      const { name, email } = entry;
      const slot = ["ONE", "TWO"][i];
      if (development && pendingRoster && slot && name === "<SET_MAINTAINER_" + slot + "_NAME>" &&
          email === "<SET_MAINTAINER_" + slot + "_EMAIL>") continue;
      if (literal(name, label + ".name")) {
        const identity = name.normalize("NFC").toLocaleLowerCase("en-US");
        if (names.has(identity)) errors.push("maintainer names must be unique");
        names.add(identity);
      }
      if (literal(email, label + ".email")) {
        if (!isMaintainerPrincipal(email) ||
            /@(?:[^@]*\.)?(?:example\.(?:org|net|com)|example|invalid|test|localhost)$/.test(email)) {
          errors.push(label + ".email must be a lowercase public contact address usable as a literal Git signer");
        }
        if (emails.has(email)) errors.push("maintainer emails must be unique");
        emails.add(email);
      }
    }
  }

  if (closed(signing, "signing", ["minisignPublicKey", "sha256Fingerprint"])) {
    const { minisignPublicKey, sha256Fingerprint } = signing;
    if (!(development && minisignPublicKey === PENDING_KEY && sha256Fingerprint === PENDING_FINGERPRINT)) {
      if (minisignPublicKey === PENDING_KEY) {
        errors.push("signing.minisignPublicKey still contains a release placeholder");
      } else {
        try {
          const actual = signingFromPublicKey(minisignPublicKey);
          if (actual.sha256Fingerprint !== sha256Fingerprint) {
            errors.push("signing.sha256Fingerprint does not match the decoded Minisign key blob");
          }
        } catch (error) {
          errors.push(error.message);
        }
      }
      if (literal(sha256Fingerprint, "signing.sha256Fingerprint") && !/^[a-f0-9]{64}$/.test(sha256Fingerprint)) {
        errors.push("signing.sha256Fingerprint must be 64 lowercase hexadecimal characters");
      }
    }
  }
  return errors;
}
