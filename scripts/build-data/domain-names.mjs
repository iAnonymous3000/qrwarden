import { parseCsv, verifyIanaLicense } from "./iana-special-purpose.mjs";
import { assertExactKeys, invariant, readJsonFile, readVerifiedUtf8, writeGeneratedFile } from "./shared.mjs";

const IANA = new URL("../../data-src/iana/", import.meta.url);
const PROJECT = new URL("../../data-src/qrwarden/", import.meta.url);
const OUTPUT = new URL("../../src/data/domainNamesSnapshot.ts", import.meta.url);
const SOURCE = "https://www.iana.org/assignments/special-use-domain-names/special-use-domain.csv";

function verifyDomain(name, label) {
  const labels = name.split(".");
  invariant(
    name.length <= 253 && labels.every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(part)),
    `${label} is not a canonical ASCII domain`,
  );
}

export function parseSpecialUseDomains(text) {
  const [header, ...rows] = parseCsv(text);
  invariant(
    header.length === 2 && header[0] === "Name" && header[1] === "Reference",
    "IANA special-use domain header is invalid",
  );
  const names = new Set();
  const deprecated = [];
  for (const [index, [value, reference]] of rows.entries()) {
    const label = `IANA special-use domain row ${index + 2}`;
    const match = /^([a-z0-9.-]+)\.( \(DEPRECATED\))?$/u.exec(value);
    invariant(match !== null, `${label} must contain a rooted domain name`);
    const name = match[1];
    verifyDomain(name, label);
    invariant(!names.has(name), `${label} duplicates ${name}`);
    invariant(reference.trim() !== "" && !/[\r\n]/u.test(reference), `${label} lacks a reference`);
    names.add(name);
    if (match[2]) deprecated.push(name);
  }
  // Lookup uses the first complete suffix match. A more specific entry
  // must take precedence if IANA adds names beneath an existing entry.
  const suffixes = [...names].sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));
  return { suffixes, deprecated: deprecated.sort() };
}

export function parseProjectDomains(text) {
  invariant(text.endsWith("\n") && !text.includes("\r"), "Domain list must use LF line endings");
  const domains = text.slice(0, -1).split("\n");
  for (const [index, name] of domains.entries()) {
    const label = `Domain row ${index + 1}`;
    verifyDomain(name, label);
    invariant(name.includes("."), `${label} must not be a top-level label`);
    invariant(index === 0 || domains[index - 1] < name, `${label} is duplicated or out of order`);
  }
  return domains;
}

function verifyDay(day, label) {
  const time = Date.parse(`${day}T00:00:00Z`);
  invariant(Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day, `${label} is invalid`);
}

// A metadata-only date bump or changed list must not silently reuse the
// previous review. Each row links to the evidence behind one retained name.
export function verifyDomainReview(text, reviewed, shorteners, publishingHosts) {
  const dates = [...text.matchAll(/^Reviewed (\d{4}-\d\d-\d\d) UTC\./gmu)];
  invariant(dates.length === 1 && dates[0][1] === reviewed, "Domain review date differs from provenance");
  const sections = text.split(/^## Shared publishing hosts$/mu);
  invariant(sections.length === 2, "Domain review needs separate publishing evidence");
  const evidence = (section) => [...section.matchAll(/^\| `([a-z0-9.-]+)` \| .*\]\(https:\/\/[^)\s]+\)/gmu)]
    .map((match) => match[1]);
  invariant(JSON.stringify(evidence(sections[0])) === JSON.stringify(shorteners),
    "Shortener evidence must cover the exact sorted list");
  invariant(JSON.stringify(evidence(sections[1])) === JSON.stringify(publishingHosts),
    "Publishing evidence must cover the exact sorted list");
  invariant(!publishingHosts.some((host) => shorteners.includes(host)), "Domain appears on both lists");
}

export function verifyDomainStatus(status, { iana, project }) {
  const names = status.ianaSpecialUseDomains;
  assertExactKeys(names, ["captured", "sourceLastModified", "sourceSha256", "completeness"], "IANA domain status");
  invariant(
    names.captured === iana.captured && names.sourceLastModified === iana.sourceLastModified &&
      names.sourceSha256 === iana.sha256 && names.completeness === "complete",
    "release IANA domain status does not match provenance",
  );
  // The existing release review hash binds both sorted evidence sections.
  // Advance the shared freshness date only after reviewing both lists.
  const links = status.linkShorteners;
  assertExactKeys(links, ["reviewed", "sourceSha256", "reviewSha256"], "Shortener status");
  invariant(
    links.reviewed === project.reviewed && links.sourceSha256 === project.sha256 &&
      links.reviewSha256 === project.review.sha256,
    "release shortener status does not match provenance",
  );
}

export async function buildDomainNamesSnapshot({ check = false } = {}) {
  const iana = await readJsonFile(new URL("special-use-provenance.json", IANA), "Special-use provenance");
  assertExactKeys(iana, [
    "schemaVersion", "dataset", "captured", "sourceLastModified", "sourceUrl", "file", "byteLength", "sha256", "license",
  ], "IANA domain provenance");
  invariant(
    iana.schemaVersion === 1 && iana.dataset === "IANA Special-Use Domain Names",
    "IANA domain provenance identity is invalid",
  );
  verifyDay(iana.captured, "IANA domain capture date");
  verifyDay(iana.sourceLastModified, "IANA domain modification date");
  invariant(iana.sourceLastModified <= iana.captured, "IANA domain source postdates its capture");
  invariant(iana.sourceUrl === SOURCE && iana.file === "special-use-domain.csv", "IANA domain source is invalid");
  await verifyIanaLicense(iana.license);
  const { suffixes, deprecated } = parseSpecialUseDomains(await readVerifiedUtf8(IANA, iana, "IANA domains"));
  invariant(suffixes.length >= 43, "IANA special-use registry is unexpectedly small");

  const project = await readJsonFile(new URL("provenance.json", PROJECT), "Link services provenance");
  assertExactKeys(project, [
    "schemaVersion", "dataset", "reviewed", "review", "file", "byteLength", "sha256", "publishingHosts",
  ], "Link services provenance");
  invariant(
    project.schemaVersion === 2 && project.dataset === "QRWarden link services" &&
      project.file === "link-shorteners.txt",
    "Link services provenance identity is invalid",
  );
  verifyDay(project.reviewed, "Link services review date");
  const shorteners = parseProjectDomains(await readVerifiedUtf8(PROJECT, project, "Shortener list"));
  assertExactKeys(project.publishingHosts, ["file", "byteLength", "sha256"], "Publishing hosts");
  invariant(project.publishingHosts.file === "publishing-hosts.txt", "Publishing hosts path is invalid");
  const publishingHosts = parseProjectDomains(await readVerifiedUtf8(PROJECT, project.publishingHosts, "Publishing hosts"));
  assertExactKeys(project.review, ["file", "byteLength", "sha256"], "Link services review");
  invariant(project.review.file === "REVIEW.md", "Link services review path is invalid");
  const review = await readVerifiedUtf8(PROJECT, project.review, "Link services review");
  verifyDomainReview(review, project.reviewed, shorteners, publishingHosts);

  const generated = `// Generated by scripts/build-data/domain-names.mjs. Do not edit manually.
// IANA Special-Use Domain Names (CC0-1.0), data-src/iana/special-use-provenance.json
export const IANA_SPECIAL_USE_DOMAINS = Object.freeze({
  suffixes: Object.freeze(${JSON.stringify(suffixes)}),
  deprecated: Object.freeze(${JSON.stringify(deprecated)}),
});

// QRWarden project policy, data-src/qrwarden/provenance.json
export const LINK_SHORTENERS = Object.freeze(${JSON.stringify(shorteners)});
export const SHARED_PUBLISHING_HOSTS = Object.freeze(${JSON.stringify(publishingHosts)});
`;
  await writeGeneratedFile(OUTPUT, generated, check);
  return { iana, suffixes, deprecated, project, shorteners, publishingHosts };
}
