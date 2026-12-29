export function hasDevelopmentIdentity(releaseId: string, publicKey: string, dnsKeyOwner: string): boolean {
  return releaseId.endsWith("+" + "0".repeat(40)) ||
    [publicKey, dnsKeyOwner].some((value) => !value || value.startsWith("<SET_"));
}

// Pages publishes unsigned CI builds even after release credentials are
// configured. Neither a real commit ID nor an embedded public key can attest
// to the bytes a browser received. Never display a positive trust verdict.
export function isDevelopmentBuild(
  hostname: string,
  releaseId: string,
  publicKey: string,
  dnsKeyOwner: string,
): boolean {
  const host = hostname.toLowerCase().replace(/\.$/u, "");
  return host === "qrwarden.pages.dev" || host.endsWith(".qrwarden.pages.dev") ||
    hasDevelopmentIdentity(releaseId, publicKey, dnsKeyOwner);
}
