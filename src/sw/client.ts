import type { QrwardenTrustedScriptURL } from "../app/trustedScripts";
import {
  postClientToWorker,
  postClientToWorkerWithTransfer,
  readWorkerToClientMessage,
  type WorkerState,
  type WorkerToClientMessage,
} from "./protocol";
import { isSharePendingToken } from "./shareToken";

export type { WorkerState } from "./protocol";

const QUERY_TIMEOUT_MS = 2_000;
const QUERY_RETRY_MS = 500;
const REGISTRATION_TIMEOUT_MS = 10_000;
const MAX_REQUIRED_QUERY_ATTEMPTS = 3;
const PREPARE_LEASE_MS = 60_000;
// A return to the scanner is an idle opportunity, not a reason to tell
// the host when each scan finished. Throttle only explicit network polls.
// Browser updates, local waiting workers and release checks stay independent.
const UPDATE_POLL_INTERVAL_MS = 60 * 60 * 1_000;
const UPDATE_MARKER = "qrwarden-update-check";

function readUpdateMarker(): string | null {
  try {
    return sessionStorage.getItem(UPDATE_MARKER);
  } catch {
    return null;
  }
}

function writeUpdateMarker(release: string): boolean {
  try {
    sessionStorage.setItem(UPDATE_MARKER, release);
    return true;
  } catch {
    return false;
  }
}

function removeUpdateMarker(): void {
  try {
    sessionStorage.removeItem(UPDATE_MARKER);
  } catch {
    // Storage-restricted browser sessions remain usable without persistence.
  }
}

export type OfflineState =
  | "preparing"
  | "ready"
  | "incomplete"
  | "update-ready"
  | "update-failed";

export interface ReleaseGateResult {
  readonly controlsEnabled: boolean;
  readonly offlineState: OfflineState;
}

interface PendingGate {
  readonly result: Promise<ReleaseGateResult>;
  replay: boolean;
  keepScan: boolean;
}

export type WaitingUpdateActivationResult =
  | { readonly status: "started" }
  | { readonly status: "busy" }
  | { readonly status: "unavailable" };

export interface ServiceWorkerStatusSnapshot {
  readonly offlineState: OfflineState;
  readonly locked: boolean;
}

export function replayServiceWorkerStatus(
  read: () => ServiceWorkerStatusSnapshot,
  publish: (snapshot: ServiceWorkerStatusSnapshot) => void,
): void {
  queueMicrotask(() => publish(read()));
}

/**
 * Asks the controlling worker for a parked share-target image. Returns true
 * only when the pull was actually posted: a missing controller cannot serve
 * the pull, and a redundant one throws from postMessage — in both cases the
 * caller must keep the tokenized ?share-pending marker so a reload under the
 * replacing worker can still claim its parked share, and startup must not
 * abort. Invalid tokens never cross the worker boundary.
 */
export function requestPendingShare(
  controller: ServiceWorker | null,
  token: string,
): boolean {
  if (controller === null || !isSharePendingToken(token)) {
    return false;
  }
  try {
    postClientToWorker(controller, { type: "PULL_SHARED_IMAGE", token });
    return true;
  } catch {
    return false;
  }
}

export interface ServiceWorkerClientOptions {
  readonly loadedRelease: string;
  readonly scriptURL: string | URL | QrwardenTrustedScriptURL;
  readonly isIdle: () => boolean;
  readonly onLockChange: (locked: boolean, keepScan: boolean) => void;
  readonly onState: (state: OfflineState) => void;
  readonly dropReport: () => void;
  readonly decoderSmoke: () => Promise<boolean>;
  readonly reload?: () => void;
}

interface UpdateLease {
  readonly nonce: string;
  readonly release: string;
  readonly deadline: number;
  timeout: number;
}

type LeaseReconcileOutcome = "committed" | "failed" | "unknown";

type WorkerQueryResult =
  | { readonly kind: "absent" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "state"; readonly state: WorkerState };

function settleBeforeTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timeout = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new DOMException("Service worker operation timed out", "TimeoutError"));
    }, milliseconds);
    void promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        reject(error);
      },
    );
  });
}

async function queryWorker(
  worker: ServiceWorker | null,
): Promise<WorkerQueryResult> {
  if (worker === null) {
    return { kind: "absent" };
  }
  return new Promise<WorkerQueryResult>((resolve) => {
    const channel = new MessageChannel();
    let settled = false;
    const finish = (result: WorkerQueryResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timeout);
      channel.port1.close();
      resolve(result);
    };
    const timeout = window.setTimeout(
      () => finish({ kind: "unavailable" }),
      QUERY_TIMEOUT_MS,
    );
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      const data = readWorkerToClientMessage(event.data);
      if (data?.type !== "WORKER_STATE") {
        finish({ kind: "unavailable" });
        return;
      }
      finish({
        kind: "state",
        state: {
          releaseId: data.releaseId,
          transactionState: data.transactionState,
          cacheVerified: data.cacheVerified,
          cacheVerification: data.cacheVerification,
        },
      });
    };
    try {
      postClientToWorkerWithTransfer(
        worker,
        { type: "QUERY_WORKER_STATE" },
        [channel.port2],
      );
    } catch {
      finish({ kind: "unavailable" });
    }
  });
}

function queriedState(result: WorkerQueryResult): WorkerState | null {
  return result.kind === "state" ? result.state : null;
}

function queryUnavailable(...results: readonly WorkerQueryResult[]): boolean {
  return results.some(({ kind }) => kind === "unavailable");
}

function waitForState(
  worker: ServiceWorker,
  accepted: readonly ServiceWorkerState[],
  milliseconds: number,
): Promise<ServiceWorkerState> {
  if (accepted.includes(worker.state)) {
    return Promise.resolve(worker.state);
  }
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new DOMException("Service worker state timed out", "TimeoutError"));
    }, milliseconds);
    const onChange = (): void => {
      if (accepted.includes(worker.state)) {
        cleanup();
        resolve(worker.state);
      }
    };
    const cleanup = (): void => {
      window.clearTimeout(timeout);
      worker.removeEventListener("statechange", onChange);
    };
    worker.addEventListener("statechange", onChange);
  });
}

export class ServiceWorkerClient {
  readonly #options: ServiceWorkerClientOptions;
  #registration: ServiceWorkerRegistration | null = null;
  #firstInstall = false;
  #firstInstallInFlight: Promise<void> | null = null;
  #firstInstallRecheckTimer: number | null = null;
  #reloadStarted = false;
  #lease: UpdateLease | null = null;
  #listenersInstalled = false;
  #nextUpdatePoll = 0;
  #gateInFlight: PendingGate | null = null;
  #queryRetryTimer: number | null = null;
  #requiredQueryAttempts = 0;
  #terminalGateResult: ReleaseGateResult | null = null;

  constructor(options: ServiceWorkerClientOptions) {
    this.#options = options;
  }

  gate(): Promise<ReleaseGateResult> {
    return this.#gate(false);
  }

  async #gate(keepScan: boolean): Promise<ReleaseGateResult> {
    if (this.#terminalGateResult !== null) {
      return this.#applyGateResult(
        this.#terminalGateResult.controlsEnabled,
        this.#terminalGateResult.offlineState,
      );
    }
    // Lifecycle callers must synchronously disable every report/action control
    // before the first asynchronous registration query can yield.
    this.#publishLock(true, keepScan);
    if (this.#gateInFlight !== null) {
      return this.#gateInFlight.result;
    }
    const gate: PendingGate = { result: this.#runGate(), replay: false, keepScan };
    this.#gateInFlight = gate;
    try {
      return await gate.result;
    } finally {
      this.#gateInFlight = null;
      if (gate.replay) {
        queueMicrotask(() => this.#regateFromLifecycle(gate.keepScan));
      }
    }
  }

  async #runGate(): Promise<ReleaseGateResult> {
    if (!("serviceWorker" in navigator) || !window.isSecureContext) {
      return this.#applyGateResult(true, "incomplete");
    }
    const expectedAfterReload = readUpdateMarker();

    let registration: ServiceWorkerRegistration;
    try {
      this.#installListeners();
      const existing = await settleBeforeTimeout(
        navigator.serviceWorker.getRegistration("/"),
        REGISTRATION_TIMEOUT_MS,
      );
      if (
        existing === undefined ||
        (existing.active === null &&
          existing.installing === null &&
          existing.waiting === null)
      ) {
        this.#firstInstall = true;
        registration = await settleBeforeTimeout(
          navigator.serviceWorker.register(this.#options.scriptURL, {
            scope: "/",
            type: "module",
            updateViaCache: "none",
          }),
          REGISTRATION_TIMEOUT_MS,
        );
      } else {
        registration = existing;
        // getRegistration() can expose a first install while its worker is
        // still installing, waiting, or activating. With no activated worker
        // controlling the page, resume that lifecycle instead of treating it
        // as an update or registering the same script again.
        const existingActive = existing.active;
        this.#firstInstall =
          navigator.serviceWorker.controller === null &&
          (existingActive === null || existingActive.state === "activating");
      }
    } catch (error) {
      this.#registration = null;
      this.#firstInstall = false;
      const timedOut =
        error instanceof DOMException && error.name === "TimeoutError";
      if (
        expectedAfterReload !== null ||
        navigator.serviceWorker.controller !== null ||
        this.#lease !== null ||
        this.#reloadStarted
      ) {
        this.#options.dropReport();
        return timedOut
          ? this.#latchGateResult(false, "update-failed")
          : this.#applyGateResult(false, "update-failed");
      }
      return timedOut
        ? this.#latchGateResult(true, "incomplete")
        : this.#applyGateResult(true, "incomplete");
    }
    this.#registration = registration;

    const controllerSnapshot = navigator.serviceWorker.controller;
    const [activeQuery, controllerQuery, waitingQuery] = await Promise.all([
      queryWorker(registration.active),
      queryWorker(controllerSnapshot),
      queryWorker(registration.waiting),
    ]);
    if (
      activeQuery.kind === "unavailable" ||
      controllerQuery.kind === "unavailable"
    ) {
      return this.#handleRequiredQueryFailure(
        expectedAfterReload,
        controllerSnapshot,
      );
    }
    this.#resetRequiredQueryFailures();
    this.#clearQueryRetry();
    const active = queriedState(activeQuery);
    const controller = queriedState(controllerQuery);
    const waiting = waitingQuery.kind === "unavailable"
      ? null
      : queriedState(waitingQuery);

    if (expectedAfterReload !== null) {
      if (
        expectedAfterReload === this.#options.loadedRelease &&
        active?.releaseId === expectedAfterReload &&
        controller?.releaseId === expectedAfterReload
      ) {
        const readiness = await this.#readinessState(active);
        if (readiness === "ready") {
          removeUpdateMarker();
          return this.#applyGateResult(true, readiness);
        }
        if (readiness === "preparing") {
          this.#scheduleQueryRetry(QUERY_TIMEOUT_MS);
          return this.#applyGateResult(false, readiness);
        }
        this.#options.dropReport();
        return this.#applyGateResult(false, "update-failed");
      }
      // A marker that disagrees with the live worker state can never be
      // satisfied by this document; leaving it in sessionStorage would re-fail
      // every later gate, locking the tab for its whole session. Drop it so
      // the next lifecycle regate or manual reload re-evaluates from live
      // worker state, while this gate still fails closed.
      removeUpdateMarker();
      this.#options.dropReport();
      return this.#applyGateResult(false, "update-failed");
    }

    if (
      active?.releaseId === this.#options.loadedRelease &&
      controller?.releaseId === this.#options.loadedRelease
    ) {
      this.#firstInstall = false;
      if (waiting !== null && waiting.releaseId !== this.#options.loadedRelease) {
        if (waiting.transactionState !== "idle") {
          this.#joinWaitingUpdate(registration.waiting, waiting);
          return this.#applyGateResult(false, "update-ready");
        }
        return this.#applyGateResult(true, "update-ready");
      }
      return this.#completeReadiness(active);
    }

    if (
      this.#firstInstall &&
      controller === null &&
      (active === null || active.releaseId === this.#options.loadedRelease)
    ) {
      const result = this.#applyGateResult(true, "preparing");
      this.#startFirstInstall(registration);
      return result;
    }

    this.#options.dropReport();
    // The reloaded document is served by the controlling worker (or the
    // active worker when uncontrolled), so that release — not this dying
    // page's — is what the post-reload gate must accept.
    const servedRelease = controller?.releaseId ?? active?.releaseId;
    if (servedRelease === undefined) {
      return this.#applyGateResult(false, "update-failed");
    }
    this.#guardedReload(servedRelease);
    return this.#applyGateResult(false, "update-failed");
  }

  async checkForUpdateWhenIdle(): Promise<void> {
    if (
      !this.#options.isIdle() ||
      !navigator.onLine ||
      this.#registration === null ||
      this.#lease !== null
    ) {
      return;
    }
    const registration = this.#registration;
    try {
      const now = performance.now();
      if (now >= this.#nextUpdatePoll && !registration.installing && !registration.waiting) {
        // Claim the interval synchronously. Two idle notifications can arrive
        // before update() settles. Nothing survives a document reload.
        this.#nextUpdatePoll = now + UPDATE_POLL_INTERVAL_MS;
        await registration.update();
      }
      // update() resolves while a new worker may still be installing; bridge
      // the installing-to-waiting gap so the check observes the parked worker
      // instead of missing the update until the next lifecycle event.
      const installing = registration.installing;
      if (installing !== null) {
        const state = await waitForState(
          installing,
          ["installed", "activated", "redundant"],
          30_000,
        );
        if (state === "redundant") {
          return;
        }
      }
      const stillIdle = (): boolean =>
        registration === this.#registration && this.#lease === null && this.#options.isIdle();
      if (!stillIdle()) return;
      const waitingQuery = await queryWorker(registration.waiting);
      if (!stillIdle() || waitingQuery.kind === "unavailable") {
        return;
      }
      const waitingState = queriedState(waitingQuery);
      if (
        waitingState !== null &&
        waitingState.releaseId !== this.#options.loadedRelease
      ) {
        this.#setState("update-ready");
        return;
      }
      this.#requestStaleCacheCleanup();
    } catch {
      // A later online-idle launch retries; active work remains usable.
    }
  }

  activateWaitingUpdate(): WaitingUpdateActivationResult {
    if (!this.#options.isIdle()) {
      return { status: "busy" };
    }
    const waiting = this.#registration?.waiting;
    if (waiting === null || waiting === undefined) {
      queueMicrotask(() => this.#regateFromLifecycle());
      return { status: "unavailable" };
    }
    try {
      postClientToWorker(waiting, { type: "BEGIN_UPDATE_COORDINATION" });
      return { status: "started" };
    } catch {
      queueMicrotask(() => this.#regateFromLifecycle());
      return { status: "unavailable" };
    }
  }

  #installListeners(): void {
    if (this.#listenersInstalled) {
      return;
    }
    this.#listenersInstalled = true;
    navigator.serviceWorker.addEventListener("message", (event) => {
      // #handleWorkerMessage validates every field before acting on it.
      this.#handleWorkerMessage(
        event as MessageEvent<unknown> & { readonly source: ServiceWorker | null },
      );
    });
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      this.#resetRequiredQueryFailures();
      this.#handleControllerChange();
    });
    window.addEventListener("pageshow", (event) => {
      if ((event).persisted) {
        this.#regateFromLifecycle();
      }
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        this.#regateFromLifecycle();
      }
    });
  }

  async #readinessState(active: WorkerState): Promise<OfflineState> {
    if (active.cacheVerification === "pending") {
      return "preparing";
    }
    if (active.cacheVerification === "failed") return "incomplete";
    const smokePassed = await this.#options.decoderSmoke();
    return smokePassed ? "ready" : "update-failed";
  }

  async #completeReadiness(active: WorkerState): Promise<ReleaseGateResult> {
    const state = await this.#readinessState(active);
    if (state === "preparing") {
      // The current controller and release already match. Only the
      // cache check is pending, and the user can start a scan meanwhile.
      this.#scheduleQueryRetry(QUERY_TIMEOUT_MS, true);
    }
    if (state === "update-failed") {
      this.#options.dropReport();
      return this.#applyGateResult(false, state);
    }
    return this.#applyGateResult(true, state);
  }

  #startFirstInstall(registration: ServiceWorkerRegistration): void {
    if (this.#firstInstallInFlight !== null) {
      return;
    }
    const run = this.#finishFirstInstall(registration);
    this.#firstInstallInFlight = run;
    void run.then(() => {
      if (this.#firstInstallInFlight === run) {
        this.#firstInstallInFlight = null;
      }
    });
  }

  // Rechecks bypass #regateFromLifecycle on purpose: a regate pulses the
  // lock, which clears open confirmations and flickers controls — exactly
  // the interruption the deferred reload is avoiding.
  #scheduleFirstInstallRecheck(registration: ServiceWorkerRegistration): void {
    if (this.#firstInstallRecheckTimer !== null || this.#reloadStarted) {
      return;
    }
    this.#firstInstallRecheckTimer = window.setTimeout(() => {
      this.#firstInstallRecheckTimer = null;
      if (this.#firstInstall && !this.#reloadStarted) {
        this.#startFirstInstall(registration);
      }
    }, QUERY_RETRY_MS);
  }

  async #finishFirstInstall(
    registration: ServiceWorkerRegistration,
  ): Promise<void> {
    try {
      // During a first install, the worker can leave `installing` and occupy
      // `waiting` before the registration exposes it as `active`. Reaching
      // `installed` is therefore not completion: keep following that worker
      // until activation, while preserving the existing already-activated path.
      const activeWorker = registration.active;
      const firstInstallWorker = activeWorker?.state === "activating"
        ? activeWorker
        : activeWorker === null
          ? registration.installing ?? registration.waiting
          : null;
      if (firstInstallWorker !== null) {
        const state = await waitForState(
          firstInstallWorker,
          ["activated", "redundant"],
          30_000,
        );
        if (state === "redundant") {
          throw new DOMException("First install was redundant", "AbortError");
        }
      }
      // A real controllerchange takes over verification through the ordinary
      // gate. This waiter must never unlock the page over that newer check.
      if (!this.#firstInstall || this.#registration !== registration) return;
      const activeQuery = await queryWorker(registration.active);
      if (!this.#firstInstall || this.#registration !== registration) return;
      if (activeQuery.kind === "unavailable") {
        this.#handleRequiredQueryFailure(
          readUpdateMarker(),
          navigator.serviceWorker.controller,
        );
        return;
      }
      const active = queriedState(activeQuery);
      if (active === null) {
        throw new DOMException("First install has no active worker", "AbortError");
      }
      if (active.releaseId !== this.#options.loadedRelease) {
        this.#firstInstall = false;
        this.#regateFromLifecycle();
        return;
      }
      if (navigator.serviceWorker.controller === null) {
        // clients.claim() usually hands this page to the verified worker
        // without a navigation; the reload is only the fallback for losing
        // that race. It must never land on top of live work, so while the
        // runtime is busy keep rechecking quietly instead of reloading.
        if (!this.#options.isIdle()) {
          this.#scheduleFirstInstallRecheck(registration);
          return;
        }
        this.#guardedReload(this.#options.loadedRelease);
        return;
      }
      this.#handleControllerChange();
    } catch {
      if (!this.#firstInstall || this.#registration !== registration) return;
      this.#firstInstall = false;
      if (navigator.serviceWorker.controller !== null) this.#regateFromLifecycle();
      else this.#applyGateResult(true, "incomplete");
    }
  }

  #handleWorkerMessage(
    event: MessageEvent<unknown> & { readonly source: ServiceWorker | null },
  ): void {
    const message = readWorkerToClientMessage(event.data);
    if (message === null) return;
    if (message.type === "PREPARE_UPDATE") {
      const source = event.source;
      if (this.#leaseMatches(message)) {
        if (source !== null) {
          try {
            postClientToWorker(source, {
              type: "READY",
              nonce: message.nonce,
              release: message.release,
            });
          } catch {
            // Same redundant-worker case as below, with the lease already
            // held from the earlier prepare. Nothing can release it remotely.
            this.#releaseLease(false);
          }
        }
        return;
      }
      if (!this.#options.isIdle() || this.#lease !== null) {
        if (source !== null) {
          try {
            postClientToWorker(source, {
              type: "BUSY",
              nonce: message.nonce,
              release: message.release,
            });
          } catch {
            // No lease was taken on this path, so a dropped vote costs only
            // the worker's readiness poll, which times out on its own.
          }
        }
        return;
      }
      this.#acquireLease(message.nonce, message.release);
      if (source !== null) {
        try {
          postClientToWorker(source, {
            type: "READY",
            nonce: message.nonce,
            release: message.release,
          });
        } catch {
          // A worker that went redundant between posting PREPARE_UPDATE and
          // this task being dispatched throws InvalidStateError here. The
          // lease is already held and published, so letting the exception
          // escape the message listener would leave every control disabled
          // for the full lease window with no worker able to release it: a
          // redundant worker can never send RELEASE_UPDATE_PREPARE. Release
          // what was just taken instead. The lease must not be acquired after
          // the post: voting READY without holding it would let the worker
          // commit while this document still believes it is free.
          this.#releaseLease(false);
        }
      }
      return;
    }

    if (message.type === "REPORT_LOADED_RELEASE") {
      if (event.source !== null) {
        try {
          postClientToWorker(event.source, {
            type: "LOADED_RELEASE",
            nonce: message.nonce,
            release: this.#options.loadedRelease,
          });
        } catch {
          // A dropped reply only makes the worker skip stale-cache cleanup,
          // which it retries on a later activation. No lease is involved.
        }
      }
      return;
    }

    if (message.type === "CACHE_FILES_MISSING" &&
        message.release === this.#options.loadedRelease &&
        event.source !== null && event.source === navigator.serviceWorker.controller &&
        this.#lease === null && !this.#reloadStarted && this.#terminalGateResult === null) {
      // Report the loss without cancelling work or triggering a network check.
      this.#setState("incomplete");
      return;
    }

    if (
      message.type === "CACHE_VERIFICATION_COMPLETE" &&
      message.release === this.#options.loadedRelease
    ) {
      this.#resetRequiredQueryFailures();
      // An idle worker waking for another tab broadcasts to every client.
      // Recheck the release, but let work continue for this same controller.
      this.#regateFromLifecycle(event.source !== null && event.source === navigator.serviceWorker.controller);
      return;
    }

    if (
      message.type === "RELEASE_UPDATE_PREPARE" &&
      this.#leaseMatches(message)
    ) {
      // Another client being busy (or the prepared client set changing) is a
      // benign deferral, not an activation failure. Release this document's
      // prepare lease, then re-read the authoritative worker state so the
      // waiting update remains retryable when it is still present.
      this.#resetRequiredQueryFailures();
      this.#releaseLease(false);
      this.#regateFromLifecycle();
      return;
    }

    if (
      message.type === "ACTIVATION_FAILED" &&
      this.#leaseMatches(message)
    ) {
      this.#resetRequiredQueryFailures();
      void this.#reconcileLease("failed");
      return;
    }

    if (
      (message.type === "RELEASE_UPDATE_PREPARE" ||
        message.type === "ACTIVATION_FAILED" ||
        message.type === "NO_ACTIVE_PREPARE") &&
      this.#lease === null
    ) {
      // Abort notifications go to all tabs, including those that voted
      // BUSY and never took a lease. Recheck the release with actions
      // locked, but do not destroy a scan for a prepare that never committed.
      this.#regateFromLifecycle(message.type === "RELEASE_UPDATE_PREPARE");
      return;
    }

    if (message.type === "ACTIVATION_COMMITTED" && this.#leaseMatches(message)) {
      const lease = this.#lease;
      if (lease !== null) {
        window.clearTimeout(lease.timeout);
        const shortenedDeadline = Math.min(lease.deadline, performance.now() + 30_000);
        lease.timeout = window.setTimeout(() => {
          void this.#reconcileLease("committed");
        }, Math.max(0, shortenedDeadline - performance.now()));
      }
    }
  }

  #joinWaitingUpdate(worker: ServiceWorker | null, state: WorkerState): void {
    if (worker === null || state.transactionState === "idle") {
      return;
    }
    postClientToWorker(worker, {
      type: "JOIN_UPDATE_STATE",
      loadedRelease: this.#options.loadedRelease,
    });
  }

  #requestStaleCacheCleanup(): void {
    const worker = this.#registration?.active;
    if (worker === null || worker === undefined || !this.#options.isIdle()) return;
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const nonce = [...bytes]
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("");
    postClientToWorker(worker, {
      type: "CLEANUP_STALE_CACHES",
      nonce,
      release: this.#options.loadedRelease,
    });
  }

  #acquireLease(nonce: string, release: string): void {
    const deadline = performance.now() + PREPARE_LEASE_MS;
    const lease: UpdateLease = {
      nonce,
      release,
      deadline,
      timeout: 0,
    };
    lease.timeout = window.setTimeout(() => {
      void this.#reconcileLease("unknown");
    }, PREPARE_LEASE_MS);
    this.#lease = lease;
    this.#publishLock(true);
  }

  #releaseLease(failed: boolean): void {
    if (this.#lease !== null) {
      window.clearTimeout(this.#lease.timeout);
      this.#lease = null;
    }
    this.#publishLock(this.#reloadStarted);
    if (failed) {
      this.#setState("update-failed");
    }
  }

  #failUnverifiedLease(): void {
    if (this.#lease !== null) {
      window.clearTimeout(this.#lease.timeout);
    }
    this.#options.dropReport();
    this.#latchGateResult(false, "update-failed");
  }

  #leaseMatches(
    message: Extract<WorkerToClientMessage, { readonly nonce: string }>,
  ): boolean {
    return (
      this.#lease !== null &&
      message.nonce === this.#lease.nonce &&
      message.release === this.#lease.release
    );
  }

  async #reconcileLease(outcome: LeaseReconcileOutcome): Promise<void> {
    const lease = this.#lease;
    const registration = this.#registration;
    if (lease === null || registration === null) {
      return;
    }
    const [activeQuery, controllerQuery, waitingQuery] = await Promise.all([
      queryWorker(registration.active),
      queryWorker(navigator.serviceWorker.controller),
      queryWorker(registration.waiting),
    ]);
    if (this.#lease !== lease) {
      return;
    }
    if (queryUnavailable(activeQuery, controllerQuery, waitingQuery)) {
      const remaining = lease.deadline - performance.now();
      if (outcome === "committed") {
        this.#guardedReload(lease.release);
        return;
      }
      if (remaining <= 0) {
        if (outcome === "failed") {
          this.#releaseLease(true);
        } else {
          this.#failUnverifiedLease();
        }
        return;
      }
      if (this.#lease === lease) {
        window.clearTimeout(lease.timeout);
        lease.timeout = window.setTimeout(() => {
          void this.#reconcileLease(outcome);
        }, Math.min(QUERY_RETRY_MS, remaining));
      }
      return;
    }
    const active = queriedState(activeQuery);
    const controller = queriedState(controllerQuery);
    const waiting = queriedState(waitingQuery);
    if (
      active?.releaseId === lease.release ||
      controller?.releaseId === lease.release
    ) {
      this.#guardedReload(lease.release);
      return;
    }
    if (
      active?.releaseId === this.#options.loadedRelease &&
      controller?.releaseId === this.#options.loadedRelease &&
      waiting?.releaseId === lease.release
    ) {
      this.#releaseLease(true);
      return;
    }
    if (outcome === "committed") {
      this.#guardedReload(lease.release);
      return;
    }
    if (performance.now() >= lease.deadline) {
      const currentReleaseVerified =
        active?.releaseId === this.#options.loadedRelease &&
        controller?.releaseId === this.#options.loadedRelease;
      if (outcome === "failed" || currentReleaseVerified) {
        this.#releaseLease(true);
      } else {
        this.#failUnverifiedLease();
      }
    }
  }

  #handleControllerChange(): void {
    const lease = this.#lease;
    const controller = navigator.serviceWorker.controller;
    // On first claim only, lock all actions synchronously but let a local
    // scan finish while the normal release and decoder checks run. A mismatch
    // or a second transition still cancels the work and drops the report.
    const firstClaim = this.#firstInstall && controller !== null &&
      this.#registration?.active === controller &&
      this.#gateInFlight === null && !this.#reloadStarted;
    this.#firstInstall = false;
    if (lease === null) {
      this.#regateFromLifecycle(firstClaim);
      return;
    }
    this.#guardedReload(lease.release);
  }

  #guardedReload(expectedRelease: string): void {
    this.#publishLock(true);
    this.#clearQueryRetry();
    if (this.#reloadStarted) {
      this.#options.dropReport();
      this.#setState("update-failed");
      return;
    }
    this.#reloadStarted = true;
    if (!writeUpdateMarker(expectedRelease)) {
      this.#options.dropReport();
      this.#setState("update-failed");
      return;
    }
    (this.#options.reload ?? (() => location.reload()))();
  }

  #setState(state: OfflineState): void {
    this.#options.onState(state);
  }

  // The gate proposes a lock state, but lease/reload/replay ownership is
  // authoritative. Keeping that derivation here prevents one lifecycle path
  // from publishing an unlock while another still owns the lock.
  #publishLock(requestedLocked: boolean, keepScan = false): void {
    const gate = this.#gateInFlight;
    const activating = this.#lease !== null || this.#reloadStarted;
    const locked = requestedLocked || activating || gate?.replay === true;
    // A controller change or failed check wins over any number of
    // same-release notifications, including while a replay is pending.
    if (gate && (activating || (requestedLocked && !keepScan))) gate.keepScan = false;
    this.#assertLockInvariant(locked);
    this.#options.onLockChange(locked, locked && !activating && (gate?.keepScan ?? keepScan));
  }

  #assertLockInvariant(locked: boolean): void {
    if (!import.meta.env.DEV || locked) return;
    if (
      this.#lease !== null ||
      this.#reloadStarted ||
      this.#gateInFlight?.replay
    ) {
      throw new Error("Service worker lifecycle attempted an unsafe unlock");
    }
  }

  #scheduleQueryRetry(milliseconds = QUERY_RETRY_MS, keepScan = false): void {
    if (this.#queryRetryTimer !== null || this.#reloadStarted) {
      return;
    }
    this.#queryRetryTimer = window.setTimeout(() => {
      this.#queryRetryTimer = null;
      this.#regateFromLifecycle(keepScan);
    }, milliseconds);
  }

  #handleRequiredQueryFailure(
    expectedAfterReload: string | null,
    controllerSnapshot: ServiceWorker | null,
  ): ReleaseGateResult {
    this.#requiredQueryAttempts += 1;
    if (this.#requiredQueryAttempts < MAX_REQUIRED_QUERY_ATTEMPTS) {
      this.#scheduleQueryRetry();
      return this.#applyGateResult(false, "preparing");
    }

    this.#clearQueryRetry();
    const canDegrade =
      expectedAfterReload === null &&
      controllerSnapshot === null &&
      this.#lease === null &&
      !this.#reloadStarted;
    if (canDegrade) {
      this.#firstInstall = false;
      return this.#latchGateResult(true, "incomplete");
    }

    this.#options.dropReport();
    return this.#latchGateResult(false, "update-failed");
  }

  #latchGateResult(
    controlsEnabled: boolean,
    offlineState: OfflineState,
  ): ReleaseGateResult {
    const result = this.#applyGateResult(controlsEnabled, offlineState);
    this.#terminalGateResult = result;
    return result;
  }

  #resetRequiredQueryFailures(): void {
    this.#requiredQueryAttempts = 0;
    this.#terminalGateResult = null;
    this.#clearQueryRetry();
  }

  #clearQueryRetry(): void {
    if (this.#queryRetryTimer === null) {
      return;
    }
    window.clearTimeout(this.#queryRetryTimer);
    this.#queryRetryTimer = null;
  }

  #applyGateResult(
    controlsEnabled: boolean,
    offlineState: OfflineState,
  ): ReleaseGateResult {
    const effectiveControlsEnabled =
      controlsEnabled && this.#lease === null && !this.#reloadStarted;
    // A lifecycle event that arrives during this gate requests one fresh pass
    // over worker state. Do not publish a transient unlock between those two
    // passes: App could otherwise consume in-memory work and have the replay's
    // immediate lock cancel it. Preserve the effective result for callers and
    // terminal latching; only the UI publication waits for the replay.
    this.#publishLock(!effectiveControlsEnabled);
    this.#setState(offlineState);
    return { controlsEnabled: effectiveControlsEnabled, offlineState };
  }

  #regateFromLifecycle(keepScan = false): void {
    if (this.#terminalGateResult !== null) {
      this.#applyGateResult(
        this.#terminalGateResult.controlsEnabled,
        this.#terminalGateResult.offlineState,
      );
      return;
    }
    if (this.#gateInFlight !== null) {
      this.#gateInFlight.replay = true;
      this.#publishLock(true, keepScan);
      return;
    }
    void this.#gate(keepScan).catch(() => {
      this.#options.dropReport();
      this.#applyGateResult(false, "update-failed");
    });
  }
}
