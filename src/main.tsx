import { render } from "preact";

import { isDevelopmentBuild } from "./app/deployment";
import {
  createQrwardenModuleWorker,
  initializeTrustedWorkerScripts,
} from "./app/trustedScripts";
import { DecoderWorkerClient } from "./decoder";
import { App, type AppStatusDetail, type RuntimeBridge } from "./render/App";
import "./render/styles.css";
import { createBrowserThemeController } from "./render/theme";
import {
  replayServiceWorkerStatus,
  ServiceWorkerClient,
  type OfflineState,
} from "./sw/client";
import { startShareDelivery, type ShareDelivery } from "./sw/shareDelivery";

declare const __QRWARDEN_RELEASE_ID__: string;
declare const __QRWARDEN_SIGNING_PUBLIC_KEY__: string;
declare const __QRWARDEN_SIGNING_FINGERPRINT__: string;
declare const __QRWARDEN_DNS_KEY_OWNER__: string;
declare const __QRWARDEN_SOURCE_REPOSITORY__: string | null;

// A misconfigured host might serve index.html on an arbitrary path. Only
// start on a route covered by the document policy and update coordinator.
if (location.pathname !== "/" && location.pathname !== "/index.html") {
  throw new Error("Unsupported application path");
}
const root = document.getElementById("app");
if (root === null) {
  throw new TypeError("Missing application root");
}
const themeController = createBrowserThemeController();

const trustedScripts = initializeTrustedWorkerScripts();
const workerFactory = (): Worker =>
  createQrwardenModuleWorker(trustedScripts.decoder);

const statusEvents = new EventTarget();
const bridge: RuntimeBridge = {
  // The update coordinator must not enroll this document before App has
  // mounted and installed its authoritative idle predicate.
  isIdle: () => false,
  hasReport: () => false,
  dropReport: () => undefined,
};
const emit = (detail: AppStatusDetail): void => {
  statusEvents.dispatchEvent(new CustomEvent("status", { detail }));
};

let offlineState: OfflineState = "preparing";
let locked = true;
let updateAvailable = false;
let canInstallWhileLocked = false;
let serviceWorker: ServiceWorkerClient | null = null;
let shareDelivery: ShareDelivery | null = null;

const smokeDecoder = async (): Promise<boolean | "identity-mismatch"> => {
  let client: DecoderWorkerClient | null = null;
  try {
    client = new DecoderWorkerClient(workerFactory);
    await client.start();
    await client.smoke(0);
    return true;
  } catch {
    return client?.identityMismatch ? "identity-mismatch" : false;
  } finally {
    client?.dispose("cancelled");
  }
};

if (import.meta.env.DEV) {
  offlineState = "incomplete";
  locked = false;
} else {
  serviceWorker = new ServiceWorkerClient({
    loadedRelease: __QRWARDEN_RELEASE_ID__,
    scriptURL: trustedScripts.serviceWorker,
    // A posted pull has not yet transferred ownership to App's intake queue.
    isIdle: () => shareDelivery?.pending === false && bridge.isIdle(),
    hasReport: () => bridge.hasReport(),
    onLockChange: (next, keepScan, recovery) => {
      locked = next;
      canInstallWhileLocked = recovery;
      emit({ locked, keepScan, canInstallWhileLocked });
    },
    onState: (next, available) => {
      offlineState = next;
      updateAvailable = available;
      emit({ offlineState, updateAvailable, canInstallWhileLocked });
    },
    dropReport: () => {
      shareDelivery?.discard();
      bridge.dropReport();
    },
    decoderSmoke: smokeDecoder,
  });
}

render(
  <App
    workerFactory={workerFactory}
    serviceWorker={serviceWorker}
    initialOfflineState={offlineState}
    initialLocked={locked}
    development={isDevelopmentBuild(
      location.hostname, __QRWARDEN_RELEASE_ID__, __QRWARDEN_SIGNING_PUBLIC_KEY__, __QRWARDEN_DNS_KEY_OWNER__,
    )}
    releaseId={__QRWARDEN_RELEASE_ID__}
    signingPublicKey={__QRWARDEN_SIGNING_PUBLIC_KEY__}
    signingFingerprint={__QRWARDEN_SIGNING_FINGERPRINT__}
    dnsKeyOwner={__QRWARDEN_DNS_KEY_OWNER__}
    sourceRepository={__QRWARDEN_SOURCE_REPOSITORY__}
    statusEvents={statusEvents}
    bridge={bridge}
    themeController={themeController}
  />,
  root,
);

shareDelivery = startShareDelivery(__QRWARDEN_RELEASE_ID__, (payload) =>
  emit(payload.kind === "image"
    ? { sharedImage: payload.file }
    : { shareRejected: payload.reason }),
);

// Only retire the script-free retry after the real interface has mounted
// and started receiving any buffered share messages.
document.getElementById("startup")?.remove();

// Render the locked shell before service-worker registration or state queries.
// Slow mobile storage and lifecycle APIs must not leave a blank page, while no
// scan or report action becomes available until the gate explicitly unlocks.
if (serviceWorker !== null) {
  void serviceWorker.gate().catch(() => {
    offlineState = "update-failed";
    locked = true;
    emit({ offlineState, locked });
  });
}

// Replay the authoritative snapshot after App's subscription is installed so
// a synchronous startup state cannot be lost around the first commit.
replayServiceWorkerStatus(
  () => ({ offlineState, locked, updateAvailable, canInstallWhileLocked }),
  (snapshot) => emit(snapshot),
);
