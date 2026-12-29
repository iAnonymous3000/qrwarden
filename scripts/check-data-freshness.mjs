import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// The 90-day analyzer-data window is only enforced by
// validate-release-readiness.mjs, which runs inside the release workflow. A
// release dispatched after the window closes therefore fails deep inside the
// build job with no earlier warning. This runs in ordinary validation and
// reports the remaining margin, so the expiry is visible weeks ahead. It
// warns rather than fails: an expired snapshot must not block development,
// and the release gate is still the thing that refuses to ship it.
const WINDOW_DAYS = 90;
const WARN_WITHIN_DAYS = 21;

// Keep the project's single canonical UTC timestamp. RFC 9116 permits
// other spellings but an ambiguous, duplicate or impossible date is unsafe.
export function securityContactStatus(content, now) {
  const fields = content.split(/\r?\n/u).filter((line) => /^\s*expires\s*:/iu.test(line));
  const expires = fields.length === 1
    ? /^Expires: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)$/u.exec(fields[0])?.[1] : undefined;
  const time = Date.parse(expires ?? "");
  if (!Number.isFinite(time) || new Date(time).toISOString() !== expires || !Number.isFinite(now)) {
    return { state: "invalid", message: "security.txt needs one valid Expires field in canonical UTC format." };
  }
  const state = time <= now ? "expired" : time - now <= 60 * 86_400_000 ? "expiring" : "fresh";
  const message = `security.txt ${state === "expired" ? "expired" : "expires"} on ${expires}. Verify the contact and policy before renewal.`;
  return { state, message };
}

export async function checkSecurityContact(now) {
  return securityContactStatus(await readFile(new URL("../public/.well-known/security.txt", import.meta.url), "utf8"), now);
}

export function freshnessReport(data, now) {
  const sources = [
    ["Public Suffix List", data.publicSuffix?.captured],
    ["IANA special-purpose IP registries", data.ianaSpecialPurpose?.captured],
    ["IANA special-use domains", data.ianaSpecialUseDomains?.captured],
    ["Shorteners and publishing hosts", data.linkShorteners?.reviewed, "review"],
    ["Unicode security data", data.unicodeSecurity?.captured],
  ];
  return sources.map(([label, date, basis = "capture"]) => {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(date)) {
      return { label, basis, date: null, remainingDays: null, state: "invalid" };
    }
    const timestamp = Date.parse(`${date}T00:00:00Z`);
    // Date.parse normalizes impossible calendar dates such as February 30.
    if (!Number.isFinite(timestamp) || timestamp > now ||
        new Date(timestamp).toISOString().slice(0, 10) !== date) {
      return { label, basis, date, remainingDays: null, state: "invalid" };
    }
    const ageDays = (now - timestamp) / 86_400_000;
    const remainingDays = Math.floor(WINDOW_DAYS - ageDays);
    const state =
      remainingDays < 0 ? "expired" : remainingDays <= WARN_WITHIN_DAYS ? "expiring" : "fresh";
    return { label, basis, date, remainingDays, state };
  });
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const data = JSON.parse(await readFile(path.join(root, "release/data-status.json"), "utf8"));
  const now = Date.now();
  const report = freshnessReport(data, now);
  const contact = await checkSecurityContact(now);
  if (contact.state !== "fresh") {
    const prefix = process.env.GITHUB_ACTIONS === "true" ? "::warning file=public/.well-known/security.txt::" : "warning: ";
    process.stderr.write(prefix + contact.message + "\n");
  }

  for (const entry of report) {
    if (entry.state === "invalid") {
      process.stderr.write(`data freshness: ${entry.label} ${entry.basis} date is missing or invalid\n`);
    } else if (entry.state === "expired") {
      const action = entry.basis === "review"
        ? "Review each domain and update data-src/qrwarden/REVIEW.md."
        : "Compare the upstream source and verify its capture date.";
      process.stderr.write(
        `data freshness: ${entry.label} ${entry.basis} on ${entry.date} is OUTSIDE the ${WINDOW_DAYS}-day release window by ${-entry.remainingDays} days. ${action} Update provenance and release/data-status.json, then run npm run data:generate before releasing.\n`,
      );
    } else if (entry.state === "expiring") {
      process.stderr.write(
        `data freshness: ${entry.label} ${entry.basis} on ${entry.date} leaves the release window in ${entry.remainingDays} days\n`,
      );
    }
  }

  const soonest = report
    .filter((entry) => entry.remainingDays !== null)
    .reduce((least, entry) => (least === null || entry.remainingDays < least ? entry.remainingDays : least), null);
  process.stdout.write(
    soonest === null
      ? "checked analyzer data freshness: no valid capture or review dates\n"
      : `checked analyzer data freshness: ${soonest} days of release window remaining\n`,
  );
}

if (import.meta.main) await main();
