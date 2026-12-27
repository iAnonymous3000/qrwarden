import { LINK_SHORTENERS } from "../data/domainNamesSnapshot";
import { registrableDomain } from "./publicSuffix";

// Includes legacy shorteners used by printed codes. The review record
// explains each entry, without claiming a particular URL still redirects.
const LINK_SHORTENER_DOMAINS: ReadonlySet<string> = new Set(LINK_SHORTENERS);

/**
 * Returns the matched shortener domain for an ASCII hostname, or null. The
 * exact host is checked as well as its registrable domain so a missing or
 * incomplete public-suffix entry fails toward still recognizing the service.
 */
export function matchLinkShortener(asciiHostname: string): string | null {
  const host = asciiHostname.replace(/\.$/, "").toLowerCase();
  if (LINK_SHORTENER_DOMAINS.has(host)) {
    return host;
  }
  const registrable = registrableDomain(asciiHostname).registrableDomain;
  if (registrable !== null && LINK_SHORTENER_DOMAINS.has(registrable)) {
    return registrable;
  }
  return null;
}
