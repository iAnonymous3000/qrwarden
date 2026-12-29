/// <reference lib="webworker" />

import { registerRoute } from "workbox-routing";
import {
  PrecacheController,
  PrecacheRoute,
} from "workbox-precaching";
import { parseSharedImage } from "./sharedImage";
import { requestActivationCommit } from "./activationCommit";
import {
  postClientToWorkerWithTransfer,
  postWorkerToClient,
  readClientToWorkerMessage,
  readWorkerToClientMessage,
  type CacheVerification,
  type SharePayload,
  type WorkerToClientMessage,
  type WorkerTransactionState,
} from "./protocol";
import {
  acceptsLegacyShares,
  shareRejectionLocation,
  sharePendingLocation,
} from "./shareToken";

declare const __QRWARDEN_RELEASE_ID__: string;
declare const __QRWARDEN_PREVIOUS_CACHE__: string | null;
declare const __QRWARDEN_SIZE_MANIFEST__: readonly {
  readonly url: string;
  readonly size: number;
  readonly mediaType: string;
}[];

interface VerifiedManifestEntry {
  readonly url: string;
  readonly revision: string;
  readonly integrity: string;
  readonly size: number;
  readonly mediaType: string;
}

declare const self: ServiceWorkerGlobalScope;

const RELEASE_ID = __QRWARDEN_RELEASE_ID__;
const CURRENT_CACHE = `qrwarden-precache-${RELEASE_ID.replace("+", "-")}`;
const PREVIOUS_CACHE = __QRWARDEN_PREVIOUS_CACHE__;
const PREPARE_TIMEOUT_MS = 5_000;
const VERIFY_TIMEOUT_MS = 20_000;
const CLIENT_REPLY = new Map<string, "READY" | "BUSY">();
const CLEANUP_REPLY = new Map<string, string>();
let cleanupInFlight = false;
let cleanupNonce: string | null = null;

function readManifest(): readonly VerifiedManifestEntry[] {
  const metadata = new Map(
    __QRWARDEN_SIZE_MANIFEST__.map((entry) => [
      entry.url,
      { size: entry.size, mediaType: entry.mediaType },
    ]),
  );
  return self.__WB_MANIFEST.map((entry) => {
    const candidate: unknown = entry;
    if (
      typeof candidate !== "object" ||
      candidate === null ||
      !("url" in candidate) ||
      typeof candidate.url !== "string" ||
      !("revision" in candidate) ||
      typeof candidate.revision !== "string" ||
      !("integrity" in candidate) ||
      typeof candidate.integrity !== "string" ||
      !metadata.has(candidate.url)
    ) {
      throw new TypeError("Invalid QRWarden precache manifest entry");
    }
    const entryMetadata = metadata.get(candidate.url)!;
    return Object.freeze({
      url: candidate.url,
      revision: candidate.revision,
      integrity: candidate.integrity,
      size: entryMetadata.size,
      mediaType: entryMetadata.mediaType,
    });
  });
}

const manifest = readManifest();
const rootEntry = manifest.find((entry) => entry.url === "/");
if (rootEntry === undefined) {
  throw new TypeError("Missing root shell precache entry");
}
const precache = new PrecacheController({
  cacheName: CURRENT_CACHE,
  fallbackToNetwork: false,
  plugins: [{
    // A decoder fetch can happen in the middle of a private scan. It must
    // never trigger a network repair. Reserve repair for app navigation
    // and coordinated update preparation.
    handlerDidError: async ({ event }) => {
      if (event.type !== "fetch") return undefined;
      cacheVerified = false;
      cacheVerification = "failed";
      await notifyCacheState("CACHE_FILES_MISSING");
      return new Response(null, { status: 503 });
    },
  }],
});
precache.addToCacheList([...manifest]);

let transactionState: WorkerTransactionState = "idle";
let transactionNonce: string | null = null;
let cacheVerified = false;
let cacheVerification: CacheVerification = "pending";
let cacheVerificationInFlight: Promise<boolean> | null = null;
let navigationRepair: Promise<boolean> | null = null;

function bytesToHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

function digestHex(algorithm: "SHA-256", bytes: ArrayBuffer): Promise<string> {
  return crypto.subtle.digest(algorithm, bytes).then(bytesToHex);
}

async function digestIntegrity(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-384", bytes));
  const chunks: string[] = [];
  for (let offset = 0; offset < digest.length; offset += 32_768) {
    chunks.push(String.fromCharCode(...digest.subarray(offset, offset + 32_768)));
  }
  return `sha384-${btoa(chunks.join(""))}`;
}

function normalizedMediaType(value: string | null): string | null {
  if (value === null) return null;
  return value
    .split(";")
    .map((part) => part.trim().toLowerCase())
    .join("; ");
}

function cacheKey(entry: VerifiedManifestEntry): string {
  const key = precache.getCacheKeyForURL(entry.url);
  if (key === undefined) {
    throw new TypeError("Missing precache key");
  }
  return key;
}

async function cachedEntryIsValid(
  cache: Cache,
  entry: VerifiedManifestEntry,
): Promise<boolean> {
  const response = await cache.match(cacheKey(entry));
  if (
    response === undefined ||
    !response.ok ||
    normalizedMediaType(response.headers.get("Content-Type")) !== entry.mediaType
  ) {
    return false;
  }
  const bytes = await response.arrayBuffer();
  return (
    bytes.byteLength === entry.size &&
    (await digestHex("SHA-256", bytes)) === entry.revision &&
    (await digestIntegrity(bytes)) === entry.integrity
  );
}

function expectedCacheKeyHrefs(): Set<string> {
  return new Set(
    manifest.map((entry) => new URL(cacheKey(entry), self.location.origin).href),
  );
}

// Verification requires every manifest entry to be present with the exact
// verified bytes, but tolerates foreign cache keys. Deployments that share a
// release id (self-hosted rebuilds without QRWARDEN_COMMIT) share this cache
// name, so a sibling install writes its differently-revisioned keys next to
// ours while we may still be the active worker. Every serving path resolves
// only exact manifest cache keys, so a foreign entry can never be served by
// this worker; failing verification on its presence would let a redeploy
// disable the worker still serving users. Foreign keys are pruned at
// activation, when this worker is the cache's sole owner.
async function verifyCurrentCache(): Promise<boolean> {
  const cache = await caches.open(CURRENT_CACHE);
  for (const entry of manifest) {
    if (!(await cachedEntryIsValid(cache, entry))) {
      return false;
    }
  }
  return true;
}

// Removes this manifest's entries whose cached bytes fail verification, so a
// retried install refetches them instead of trusting a truncated or tampered
// response. Entries belonging to other deployments of this cache name are
// left alone: another worker may still be serving from them.
async function deleteInvalidExpectedEntries(): Promise<void> {
  const cache = await caches.open(CURRENT_CACHE);
  for (const entry of manifest) {
    const key = cacheKey(entry);
    if (
      (await cache.match(key)) !== undefined &&
      !(await cachedEntryIsValid(cache, entry))
    ) {
      await cache.delete(key);
    }
  }
}

// Deletes every cache key that is not part of this worker's manifest. Runs
// only at activation: an activated worker is the sole owner of CURRENT_CACHE,
// so leftovers from a same-release sibling deployment (or its failed install)
// can no longer be in use by anyone.
async function pruneForeignCacheEntries(): Promise<void> {
  // A sibling deployment installing right now is writing its own entries into
  // this same cache, and they are indistinguishable from a superseded build's
  // leftovers. Deleting them mid-install fails that install for no reason, so
  // defer to the next activation, exactly as cleanupStaleCaches does. Skipping
  // is always safe: foreign entries are unservable, never merely stale-but-live.
  if (self.registration.installing !== null || self.registration.waiting !== null) {
    return;
  }
  const cache = await caches.open(CURRENT_CACHE);
  const expected = expectedCacheKeyHrefs();
  for (const request of await cache.keys()) {
    if (!expected.has(request.url)) {
      await cache.delete(request);
    }
  }
}

async function notifyCacheState(
  type: "CACHE_VERIFICATION_COMPLETE" | "CACHE_FILES_MISSING",
): Promise<void> {
  try {
    for (const client of await windowClients()) {
      try {
        postWorkerToClient(client, { type, release: RELEASE_ID });
      } catch {
        // A window may close while the notification is in flight.
      }
    }
  } catch {
    // A later client query observes the in-memory state.
  }
}

function refreshCacheVerification(): Promise<boolean> {
  if (cacheVerification === "verified") {
    return Promise.resolve(true);
  }
  if (cacheVerificationInFlight !== null) {
    return cacheVerificationInFlight;
  }
  const attempt = (async (): Promise<boolean> => {
    let verified: boolean;
    try {
      // A new document may be restoring entries while an existing tab
      // queries this waking worker. Do not publish an intermediate failure.
      verified = await (navigationRepair ?? verifyCurrentCache());
    } catch {
      verified = false;
    }
    cacheVerified = verified;
    cacheVerification = verified ? "verified" : "failed";
    await notifyCacheState("CACHE_VERIFICATION_COMPLETE");
    return verified;
  })();
  cacheVerificationInFlight = attempt;
  void attempt.then(() => {
    if (cacheVerificationInFlight === attempt) {
      cacheVerificationInFlight = null;
    }
  });
  return attempt;
}

// A null nonce belongs to a root navigation, outside update coordination.
function repairIsLive(nonce: string | null, signal: AbortSignal): boolean {
  if (nonce === null) return !signal.aborted && transactionState === "idle";
  return (
    !signal.aborted &&
    transactionState === "preparing" &&
    transactionNonce === nonce
  );
}

async function repairAndVerifyCache(
  nonce: string | null,
  signal: AbortSignal,
): Promise<boolean> {
  if (await verifyCurrentCache()) {
    return repairIsLive(nonce, signal);
  }
  if (!repairIsLive(nonce, signal)) return false;
  const cache = await caches.open(CURRENT_CACHE);
  const staged: Array<readonly [string, Response]> = [];
  for (const entry of manifest) {
    if (!repairIsLive(nonce, signal)) return false;
    if (await cachedEntryIsValid(cache, entry)) {
      continue;
    }
    const response = await fetch(new URL(entry.url, self.location.origin), {
      mode: "same-origin",
      referrerPolicy: "no-referrer",
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      integrity: entry.integrity,
      signal,
    });
    if (
      response.type !== "basic" ||
      response.status !== 200 ||
      !response.ok ||
      normalizedMediaType(response.headers.get("Content-Type")) !== entry.mediaType
    ) {
      return false;
    }
    const bytes = await response.clone().arrayBuffer();
    if (
      bytes.byteLength !== entry.size ||
      (await digestHex("SHA-256", bytes)) !== entry.revision ||
      (await digestIntegrity(bytes)) !== entry.integrity
    ) {
      return false;
    }
    staged.push([cacheKey(entry), response.clone()]);
  }
  for (const [key, response] of staged) {
    if (!repairIsLive(nonce, signal)) return false;
    await cache.put(key, response);
  }
  return repairIsLive(nonce, signal) && (await verifyCurrentCache());
}

async function repairWithDeadline(nonce: string | null): Promise<boolean> {
  const abort = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      repairAndVerifyCache(nonce, abort.signal),
      new Promise<boolean>((_, reject) => {
        timeout = setTimeout(() => {
          abort.abort();
          reject(new DOMException("Deadline exceeded", "TimeoutError"));
        }, VERIFY_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

// Storage can evict entries while this worker still remembers a successful
// install. Recheck on navigation. Concurrent launches share the work, never
// a Response body. The only URLs fetched are the pinned manifest paths.
async function prepareNavigation(): Promise<boolean> {
  if (navigationRepair !== null) return navigationRepair;
  const attempt = (async () => {
    if (cacheVerificationInFlight !== null) await cacheVerificationInFlight;
    if (transactionState !== "idle") return false;
    const verified = await repairWithDeadline(null).catch(() => false);
    cacheVerified = verified;
    cacheVerification = verified ? "verified" : "failed";
    return verified;
  })();
  navigationRepair = attempt;
  try {
    return await attempt;
  } finally {
    navigationRepair = null;
  }
}

async function serveShell(entry: VerifiedManifestEntry): Promise<Response> {
  try {
    const complete = await prepareNavigation();
    const cache = await caches.open(CURRENT_CACHE);
    if (!complete) {
      // A missing optional icon shouldn't strand an otherwise usable reader.
      // Never return HTML that would boot with missing or mismatched code.
      for (const asset of manifest) {
        if (asset === entry || asset.url.endsWith(".js") ||
            asset.url.endsWith(".css") || asset.url.endsWith(".wasm")) {
          if (!(await cachedEntryIsValid(cache, asset))) return unavailableShell();
        }
      }
    }
    return (await cache.match(cacheKey(entry))) ?? unavailableShell();
  } catch {
    return unavailableShell();
  }
}

// Root navigations only. This response has no script, input or dependence
// on the URL that triggered it. Use the pinned app stylesheet if present,
// and keep the native retry link readable even if the entire cache is gone.
function unavailableShell(): Response {
  const css = manifest.find((entry) =>
    /^\/assets\/[A-Za-z0-9_-]+\.css$/u.test(entry.url) &&
    /^sha384-[A-Za-z0-9+/]{64}$/u.test(entry.integrity),
  );
  const sheet = css
    ? `<link rel="stylesheet" href="${css.url}" integrity="${css.integrity}">`
    : "";
  const page = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>Reconnect to use QRWarden</title>
${sheet}
</head><body>
<main class="noscript-fallback">
  <h1>QRWarden couldn’t start</h1>
  <p>QRWarden could not verify the app files. Reconnect and reload to try again.</p>
  <p>If this keeps happening, close all QRWarden tabs and windows. Then open the app again while online.</p>
  <a href="/" rel="noreferrer">Reload app</a>
</main>
</body></html>`;
  return new Response(page, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}

function nonce128(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
}

// Only documents at the app shell URL run the coordinator that can answer
// PREPARE_UPDATE and REPORT_LOADED_RELEASE; a same-origin window parked on
// any other path (a 404 document, a security.txt tab) holds no report state
// and would silently block every activation for as long as it stays open.
// Only the path decides what the host serves: '/' is the shell for every
// query string (a link may carry foreign parameters for the tab's whole
// lifetime), and such a document runs the full coordinator — excluding it
// would skip its BUSY vote and let an activation destroy its live work.
// An unparseable client URL stays in the quorum: fail closed.
// '/index.html' belongs in that set too. The canonicalizing redirect below
// only fires when the request carries no query, so '/index.html?utm_source=x'
// is served the shell verbatim with a 200 — a real, linkable document running
// the full coordinator. Judging it by pathname alone dropped it from the
// quorum, so its BUSY vote was never collected and an activation could commit
// over a live report and force-reload the tab out from under the reader.
const SHELL_PATHNAMES: ReadonlySet<string> = new Set(["/", "/index.html"]);

function participatesInCoordination(client: WindowClient): boolean {
  try {
    const url = new URL(client.url);
    return url.origin === self.location.origin && SHELL_PATHNAMES.has(url.pathname);
  } catch {
    return true;
  }
}

async function windowClients(): Promise<readonly WindowClient[]> {
  const clients = await self.clients.matchAll({
    type: "window",
    includeUncontrolled: true,
  });
  return clients
    .filter((client): client is WindowClient => client.type === "window")
    .filter((client) => participatesInCoordination(client))
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

async function activeReleaseIsCurrent(): Promise<boolean> {
  const active = self.registration.active;
  if (active === null) return false;
  return new Promise<boolean>((resolve) => {
    const channel = new MessageChannel();
    let settled = false;
    const finish = (matches: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      channel.port1.close();
      resolve(matches);
    };
    const timeout = setTimeout(() => finish(false), 1_000);
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      const message = readWorkerToClientMessage(event.data);
      finish(message?.type === "WORKER_STATE" && message.releaseId === RELEASE_ID);
    };
    try {
      postClientToWorkerWithTransfer(
        active,
        { type: "QUERY_WORKER_STATE" },
        [channel.port2],
      );
    } catch {
      finish(false);
    }
  });
}

function sameClientSet(
  left: readonly WindowClient[],
  right: readonly WindowClient[],
): boolean {
  return (
    left.length === right.length &&
    left.every((client, index) => client.id === right[index]?.id)
  );
}

function postTo(
  clients: readonly WindowClient[],
  message: WorkerToClientMessage,
): void {
  for (const client of clients) {
    postWorkerToClient(client, message);
  }
}

async function collectReadiness(
  clients: readonly WindowClient[],
  nonce: string,
): Promise<boolean> {
  CLIENT_REPLY.clear();
  postTo(clients, { type: "PREPARE_UPDATE", nonce, release: RELEASE_ID });
  const deadline = performance.now() + PREPARE_TIMEOUT_MS;
  while (performance.now() < deadline) {
    if (
      clients.some((client) => CLIENT_REPLY.get(client.id) === "BUSY")
    ) {
      return false;
    }
    if (clients.every((client) => CLIENT_REPLY.get(client.id) === "READY")) {
      return true;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
  return false;
}

async function abortTransaction(
  clients: readonly WindowClient[],
  type: "RELEASE_UPDATE_PREPARE" | "ACTIVATION_FAILED",
): Promise<void> {
  const nonce = transactionNonce;
  if (nonce === null) {
    transactionState = "idle";
    CLIENT_REPLY.clear();
    return;
  }
  // A shell that joined the transaction after the caller took its snapshot —
  // a tab opened, reloaded, or navigated into the shell during the repair
  // window — was told to prepare and took a lease, but the abort went only to
  // the stale snapshot, so its controls stayed locked until the 60s lease
  // expired. Notify the union of the snapshot and the live set: a client that
  // left is harmlessly re-attempted, and one that joined is reached.
  // Polling before the reset keeps this inside the non-idle window, so no new
  // transaction can start and claim the nonce while the set is being read.
  const seen = new Set(clients.map((client) => client.id));
  const targets = [...clients];
  for (const client of await windowClients()) {
    if (!seen.has(client.id)) {
      seen.add(client.id);
      targets.push(client);
    }
  }
  transactionState = "idle";
  transactionNonce = null;
  CLIENT_REPLY.clear();
  postTo(targets, { type, nonce, release: RELEASE_ID });
}

async function cleanupStaleCaches(nonce: string): Promise<void> {
  if (
    cleanupInFlight ||
    !/^[0-9a-f]{32}$/.test(nonce) ||
    self.registration.installing !== null ||
    self.registration.waiting !== null
  ) {
    return;
  }
  cleanupInFlight = true;
  cleanupNonce = nonce;
  try {
    const candidates = (await caches.keys())
      .filter(
        (name) =>
          name.startsWith("qrwarden-precache-") &&
          name !== CURRENT_CACHE &&
          name !== PREVIOUS_CACHE,
      )
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    if (candidates.length === 0) return;

    const initialClients = await windowClients();
    CLEANUP_REPLY.clear();
    postTo(initialClients, {
      type: "REPORT_LOADED_RELEASE",
      nonce,
      release: RELEASE_ID,
    });
    const deadline = performance.now() + PREPARE_TIMEOUT_MS;
    while (performance.now() < deadline) {
      if (
        initialClients.some((client) => {
          const release = CLEANUP_REPLY.get(client.id);
          return release !== undefined && release !== RELEASE_ID;
        })
      ) {
        return;
      }
      if (initialClients.every((client) => CLEANUP_REPLY.get(client.id) === RELEASE_ID)) {
        break;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    if (!initialClients.every((client) => CLEANUP_REPLY.get(client.id) === RELEASE_ID)) {
      return;
    }
    const stableClients = await windowClients();
    if (!sameClientSet(initialClients, stableClients)) return;

    for (const candidate of candidates) {
      if (
        self.registration.installing !== null ||
        self.registration.waiting !== null ||
        !(await activeReleaseIsCurrent())
      ) {
        return;
      }
      await caches.delete(candidate);
    }
  } finally {
    CLEANUP_REPLY.clear();
    cleanupInFlight = false;
    cleanupNonce = null;
  }
}

async function coordinateActivation(): Promise<void> {
  if (transactionState !== "idle") {
    return;
  }
  const nonce = nonce128();
  transactionNonce = nonce;
  transactionState = "preparing";
  let prepared = await windowClients();
  if (!(await collectReadiness(prepared, nonce))) {
    await abortTransaction(prepared, "RELEASE_UPDATE_PREPARE");
    return;
  }

  try {
    cacheVerified = await repairWithDeadline(nonce);
  } catch {
    cacheVerified = false;
  }
  cacheVerification = cacheVerified ? "verified" : "failed";
  if (!cacheVerified) {
    await abortTransaction(prepared, "ACTIVATION_FAILED");
    return;
  }

  transactionState = "finalizing";
  const finalClients = await windowClients();
  if (!sameClientSet(prepared, finalClients)) {
    if (!(await collectReadiness(finalClients, nonce))) {
      await abortTransaction(finalClients, "RELEASE_UPDATE_PREPARE");
      return;
    }
    prepared = finalClients;
  }
  const stableClients = await windowClients();
  if (!sameClientSet(prepared, stableClients)) {
    await abortTransaction(stableClients, "RELEASE_UPDATE_PREPARE");
    return;
  }

  transactionState = "committing";
  const committed = await requestActivationCommit(
    () => self.skipWaiting(),
    stableClients,
    {
      type: "ACTIVATION_COMMITTED",
      nonce,
      release: RELEASE_ID,
    },
  );
  if (!committed) {
    await abortTransaction(stableClients, "ACTIVATION_FAILED");
    return;
  }
  transactionState = "idle";
  transactionNonce = null;
  CLIENT_REPLY.clear();
}

// A failed first install can leave an empty named cache in WebKit. A
// subsequent install then resolves every put but cannot read back the keys
// from the first attempt. Recreate that empty cache only when no other
// worker can be serving it. Never clear a partial or shared deployment.
async function discardEmptyFirstInstallCache(): Promise<void> {
  const unowned = (): boolean =>
    self.registration.active === null && self.registration.waiting === null;
  if (!unowned() || !(await caches.keys()).includes(CURRENT_CACHE)) return;
  const cache = await caches.open(CURRENT_CACHE);
  if ((await cache.keys()).length === 0 && unowned()) {
    await caches.delete(CURRENT_CACHE);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      try {
        // Cleanup is optional. Verification of all files below is mandatory.
        await discardEmptyFirstInstallCache().catch(() => undefined);
        await precache.install(event);
        cacheVerified = await verifyCurrentCache();
        cacheVerification = cacheVerified ? "verified" : "failed";
        if (!cacheVerified) {
          throw new DOMException("Precache verification failed", "SecurityError");
        }
      } catch (error) {
        // Never delete the whole cache on failure: under a shared release id
        // an active sibling worker may still be serving from it, and wiping
        // it would turn one failed install into an outage for every open tab
        // and returning visitor. Drop only this manifest's invalid entries so
        // the browser's retried install refetches them.
        await deleteInvalidExpectedEntries().catch(() => undefined);
        throw error;
      }
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Pruning failure is deliberately non-fatal: foreign entries are inert
      // for serving, so a transient CacheStorage error must not stall claim.
      await pruneForeignCacheEntries().catch(() => undefined);
      await self.clients.claim().catch(() => undefined);
    })(),
  );
});

// Register before PrecacheRoute so both / and /?… run the same repair. Never
// forward the navigation request (which can contain a pending share token).
registerRoute(
  ({ request, url }) =>
    request.method === "GET" &&
    request.mode === "navigate" &&
    url.origin === self.location.origin &&
    url.pathname === "/",
  () => serveShell(rootEntry),
);

registerRoute(
  new PrecacheRoute(precache, {
    ignoreURLParametersMatching: [],
    cleanURLs: false,
    // Workbox's declaration omits null although its URL variation helper
    // accepts it to disable directory-index inference.
    // @ts-expect-error Workbox's declaration excludes the supported null value.
    directoryIndex: null,
  }),
);

const SHARE_TARGET_PATH = "/share-target";
const SHARE_TARGET_CLIENT_ATTEMPTS = 20;
const SHARE_TARGET_CLIENT_RETRY_MS = 250;
const SHARE_TARGET_PENDING_TTL_MS = 120_000;
const SHARE_TARGET_MAX_ADMITTED = 4;

interface ParkedShare {
  readonly token: string;
  readonly payload: SharePayload;
  readonly expires: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

// Shares whose resulting client cannot be identified wait here under the
// redirect's unguessable per-share token. Rejections use the same bounded
// queue so an invalid share still reaches its own document as an error.
// Token correlation, rather than multipart parse or navigation order, keeps
// simultaneous id-less shares paired when their bodies settle out of order.
// Drop references on a timer while the worker is running. A suspended
// worker can miss that timer, so admission and delivery also enforce expiry.
const pendingShares: ParkedShare[] = [];
// Admission is reserved before multipart parsing and retained while the
// payload waits for its redirect document. This single ownership set bounds
// parsing, client lookup, and parked payloads together.
const admittedShares = new Set<string>();

function releaseShareAdmission(token: string): void {
  admittedShares.delete(token);
}

function removeParkedShare(index: number): SharePayload {
  const share = pendingShares.splice(index, 1)[0]!;
  clearTimeout(share.timer);
  releaseShareAdmission(share.token);
  return share.payload;
}

function pruneExpiredShares(): void {
  const now = Date.now();
  for (let index = pendingShares.length - 1; index >= 0; index -= 1) {
    if (now >= pendingShares[index]!.expires) removeParkedShare(index);
  }
}

function reserveShareAdmission(token: string): boolean {
  pruneExpiredShares();
  if (
    admittedShares.has(token) ||
    admittedShares.size >= SHARE_TARGET_MAX_ADMITTED
  ) {
    return false;
  }
  admittedShares.add(token);
  return true;
}

function parkShare(token: string, payload: SharePayload): void {
  // Every parked payload owns one of the same four admission reservations,
  // so this array cannot exceed the bound without an admission invariant bug.
  pendingShares.push({
    token,
    payload,
    expires: Date.now() + SHARE_TARGET_PENDING_TTL_MS,
    timer: setTimeout(() => takePendingShare(token), SHARE_TARGET_PENDING_TTL_MS),
  });
}

function takePendingShare(token: string): SharePayload | null {
  pruneExpiredShares();
  const index = pendingShares.findIndex((share) => share.token === token);
  if (index < 0) {
    return null;
  }
  return removeParkedShare(index);
}

interface PendingPull {
  readonly token: string;
  readonly source: Client | ServiceWorker | MessagePort;
  readonly expires: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

// The redirected document posts PULL_SHARED_IMAGE exactly once, and nothing
// orders that message after the share's multipart parse. Pulls that arrive
// before their share is parked wait here under the same token, so parse order
// cannot cross-wire concurrent deliveries.
const pendingPulls: PendingPull[] = [];

function removeParkedPull(index: number): PendingPull["source"] {
  const pull = pendingPulls.splice(index, 1)[0]!;
  clearTimeout(pull.timer);
  return pull.source;
}

function pruneExpiredPulls(): void {
  const now = Date.now();
  for (let index = pendingPulls.length - 1; index >= 0; index -= 1) {
    if (now >= pendingPulls[index]!.expires) removeParkedPull(index);
  }
}

function parkPull(token: string, source: PendingPull["source"]): void {
  pruneExpiredPulls();
  if (pendingPulls.length >= SHARE_TARGET_MAX_ADMITTED) {
    return;
  }
  // A copied marker or duplicate startup message must not displace the first
  // document already waiting on this single-use capability.
  if (pendingPulls.some((pull) => pull.token === token)) return;
  pendingPulls.push({
    token,
    source,
    expires: Date.now() + SHARE_TARGET_PENDING_TTL_MS,
    timer: setTimeout(() => dropPendingPull(token), SHARE_TARGET_PENDING_TTL_MS),
  });
}

function takePendingPull(token: string): PendingPull["source"] | null {
  pruneExpiredPulls();
  const index = pendingPulls.findIndex((pull) => pull.token === token);
  if (index < 0) {
    return null;
  }
  return removeParkedPull(index);
}

function dropPendingPull(token: string): void {
  for (let index = pendingPulls.length - 1; index >= 0; index -= 1) {
    if (pendingPulls[index]!.token === token) {
      removeParkedPull(index);
    }
  }
}

// Only a token issued for a currently parsing share may park a raced-ahead
// pull. Unknown capabilities never consume the bounded queue or become able
// to claim a later share.
const sharesInFlight = new Set<string>();

function postSharePayload(
  target: { postMessage(message: unknown): void },
  payload: SharePayload,
): void {
  try {
    if (payload.kind === "image") {
      postWorkerToClient(target, {
        type: "SHARED_IMAGE",
        release: RELEASE_ID,
        file: payload.file,
      });
    } else {
      postWorkerToClient(target, {
        type: "SHARE_REJECTED",
        release: RELEASE_ID,
        reason: payload.reason,
      });
    }
  } catch {
    // A vanished document forfeits its share; the sender can re-share.
  }
}

/**
 * Finds the document created by the redirected share navigation through its
 * reserved client id. The id survives the worker's 303 redirect in Chromium,
 * but the document may not exist yet when the POST event fires, so the
 * lookup polls on a bounded schedule. When the engine reports no id at all
 * (some native share-sheet launches), this returns null and the share stays
 * parked for the marker-driven pull — the worker never guesses among open
 * windows, because a pre-existing tab would deterministically win.
 */
async function resultingShareClient(event: FetchEvent): Promise<Client | null> {
  const clientId = event.resultingClientId;
  if (clientId === "") {
    return null;
  }
  for (let attempt = 0; attempt < SHARE_TARGET_CLIENT_ATTEMPTS; attempt += 1) {
    const client = await self.clients.get(clientId);
    if (client !== undefined) {
      return client;
    }
    await new Promise((resolve) =>
      setTimeout(resolve, SHARE_TARGET_CLIENT_RETRY_MS),
    );
  }
  return null;
}

/**
 * Hands a shared image to the redirected document as an in-memory message.
 * Nothing is written to caches or storage: the share is parked in worker
 * memory behind a short deadline and dropped if no document claims it. The
 * resulting-client push and the token-driven pull consume the same bounded
 * state, so each share is delivered at most once and overlapping shares stay
 * correlated even when multipart parsing completes in reverse order. An
 * invalid share travels the same rendezvous as an explicit rejection so the
 * user sees an error instead of silence.
 * Validation here only bounds transport; the image intake pipeline
 * re-validates type and size like any chosen file.
 */
async function deliverSharedImage(
  event: FetchEvent,
  token: string,
): Promise<void> {
  sharesInFlight.add(token);
  try {
    const payload = await parseSharedImage(event.request);
    // The resulting client stays authoritative; a parked pull is the fallback
    // for engines that report no client id for the redirected document. The
    // payload stays local to this delivery, so a concurrent share can never
    // replace it or suppress its push. A direct delivery also consumes the
    // same token's raced-ahead pull; other shares' pulls remain untouched.
    const resulting = await resultingShareClient(event);
    if (resulting !== null) {
      dropPendingPull(token);
      postSharePayload(resulting, payload);
      return;
    }
    const waiting = takePendingPull(token);
    if (waiting !== null) {
      postSharePayload(waiting, payload);
      return;
    }
    parkShare(token, payload);
  } finally {
    sharesInFlight.delete(token);
    if (!pendingShares.some((share) => share.token === token)) {
      releaseShareAdmission(token);
      // A delivery that settled without a parked payload leaves no future
      // producer for this token, so any duplicate/raced pull is stale.
      dropPendingPull(token);
    }
  }
}

// Reject known foreign senders before parsing or reserving a slot. A browser
// may omit initiator metadata or expose an opaque Origin even for a local
// handoff. No combination of these hints proves consent. The page still asks.
function foreignShareSender(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (origin !== null && origin !== "null" && origin !== self.location.origin) return true;
  const site = request.headers.get("Sec-Fetch-Site");
  if (site !== null && site !== "none" && site !== "same-origin") return true;
  const referrer = request.referrer;
  return /^https?:\/\//u.test(referrer) && new URL(referrer).origin !== self.location.origin;
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    url.origin === self.location.origin &&
    url.pathname === SHARE_TARGET_PATH
  ) {
    // Keep a local tombstone. Falling through would send a form, including
    // its file, to the network even though this origin never accepted shares.
    if (!acceptsLegacyShares(url.origin)) {
      event.respondWith(new Response(null, { status: 410, headers: { "Cache-Control": "no-store" } }));
      return;
    }
    if (event.request.method === "POST") {
      if (foreignShareSender(event.request)) {
        event.respondWith(new Response(null, {
          status: 303, headers: { Location: shareRejectionLocation("unreadable") },
        }));
        return;
      }
      const token = nonce128();
      const admitted = reserveShareAdmission(token);
      event.respondWith(
        new Response(null, {
          status: 303,
          headers: {
            Location: admitted
              ? sharePendingLocation(token)
              : shareRejectionLocation("busy"),
          },
        }),
      );
      if (admitted) {
        event.waitUntil(deliverSharedImage(event, token));
      }
      return;
    }
    if (event.request.method === "GET" && event.request.mode === "navigate") {
      event.respondWith(
        Promise.resolve(
          new Response(null, {
            status: 303,
            headers: { Location: "/" },
          }),
        ),
      );
      return;
    }
  }
  if (
    event.request.method === "GET" &&
    event.request.mode === "navigate" &&
    url.origin === self.location.origin &&
    url.pathname === "/index.html" &&
    url.search === ""
  ) {
    event.respondWith(
      Promise.resolve(
        new Response(null, {
          status: 307,
          headers: { Location: "/" },
        }),
      ),
    );
    return;
  }
  if (
    event.request.method === "GET" &&
    event.request.mode === "navigate" &&
    url.origin === self.location.origin &&
    url.pathname !== "/" &&
    // Workbox owns exact precached routes, including the offline notices.
    // Never race its response with a second, network-only navigation.
    precache.getCacheKeyForURL(url.href) === undefined
  ) {
    event.respondWith(
      fetch(event.request).catch(
        () =>
          new Response("Not found", {
            status: 404,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          }),
      ),
    );
  }
});

self.addEventListener("message", (event) => {
  const data = readClientToWorkerMessage(event.data);
  if (data === null) return;
  if (data.type === "QUERY_WORKER_STATE") {
    const port = event.ports[0];
    if (port !== undefined) {
      postWorkerToClient(port, {
        type: "WORKER_STATE",
        releaseId: RELEASE_ID,
        transactionState,
        cacheVerified,
        cacheVerification,
      });
    }
    if (cacheVerification === "pending") {
      event.waitUntil(refreshCacheVerification().then(() => undefined));
    }
    return;
  }

  if (data.type === "BEGIN_UPDATE_COORDINATION") {
    event.waitUntil(coordinateActivation());
    return;
  }

  if (
    data.type === "PULL_SHARED_IMAGE" &&
    acceptsLegacyShares(self.location.origin) &&
    event.source !== null
  ) {
    const payload = takePendingShare(data.token);
    if (payload === null) {
      // The share POST may still be parsing its multipart body; park the
      // matching puller so delivery completes once that share settles. An
      // unknown or settled token is definitively unanswerable and is dropped.
      if (sharesInFlight.has(data.token)) {
        parkPull(data.token, event.source);
      }
      return;
    }
    postSharePayload(event.source, payload);
    return;
  }

  if (
    data.type === "CLEANUP_STALE_CACHES" &&
    data.release === RELEASE_ID
  ) {
    event.waitUntil(cleanupStaleCaches(data.nonce));
    return;
  }

  if (
    data.type === "LOADED_RELEASE" &&
    data.nonce === cleanupNonce &&
    event.source !== null &&
    "id" in event.source
  ) {
    CLEANUP_REPLY.set(event.source.id, data.release);
    return;
  }

  if (
    (data.type === "READY" || data.type === "BUSY") &&
    transactionNonce !== null &&
    data.nonce === transactionNonce &&
    data.release === RELEASE_ID &&
    event.source !== null &&
    "id" in event.source
  ) {
    CLIENT_REPLY.set(event.source.id, data.type);
    return;
  }

  if (data.type === "JOIN_UPDATE_STATE" && event.source !== null) {
    if (transactionState === "idle" || transactionNonce === null) {
      postWorkerToClient(event.source, {
        type: "NO_ACTIVE_PREPARE",
        release: RELEASE_ID,
      });
    } else {
      postWorkerToClient(event.source, {
        type: "PREPARE_UPDATE",
        nonce: transactionNonce,
        release: RELEASE_ID,
      });
    }
  }
});

export { CURRENT_CACHE, PREVIOUS_CACHE };
