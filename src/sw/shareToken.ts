export const SHARE_PENDING_PARAMETER = "share-pending";
export const SHARE_REJECTED_PARAMETER = "share-rejected";

// Only this exact public origin ever advertised a share target. The
// loopback test server exercises the old installed-app upgrade path.
export function acceptsLegacyShares(origin: string): boolean {
  return origin === "https://qrwarden.pages.dev" || /^http:\/\/127\.0\.0\.1:\d{1,5}$/u.test(origin);
}

const SHARE_PENDING_TOKEN_PATTERN = /^[0-9a-f]{32}$/;
type ShareAdmissionFailure = "busy" | "unreadable";

export function isSharePendingToken(value: unknown): value is string {
  return (
    typeof value === "string" && SHARE_PENDING_TOKEN_PATTERN.test(value)
  );
}

/**
 * Returns the one valid share capability carried by a redirect URL.
 * Duplicate or companion parameters are rejected so an ambiguous URL can
 * never claim a worker-memory payload.
 */
export function sharePendingTokenFromUrl(url: URL): string | null {
  const entries = [...url.searchParams.entries()];
  if (
    entries.length !== 1 ||
    entries[0]?.[0] !== SHARE_PENDING_PARAMETER ||
    !isSharePendingToken(entries[0]?.[1])
  ) {
    return null;
  }
  return entries[0][1];
}

export function sharePendingLocation(token: string): string {
  if (!isSharePendingToken(token)) {
    throw new TypeError("Invalid share-pending token");
  }
  return `/?${SHARE_PENDING_PARAMETER}=${token}`;
}

/** Returns the exact admission failure issued by the share-target worker. */
export function shareAdmissionRejectionFromUrl(url: URL): ShareAdmissionFailure | null {
  const entries = [...url.searchParams.entries()];
  if (entries.length !== 1 || entries[0]?.[0] !== SHARE_REJECTED_PARAMETER) return null;
  const reason = entries[0][1];
  return reason === "busy" || reason === "unreadable" ? reason : null;
}

/** Redirects an unadmitted POST to visible recovery without parsing its body. */
export function shareRejectionLocation(reason: ShareAdmissionFailure): string {
  return `/?${SHARE_REJECTED_PARAMETER}=${reason}`;
}
