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
  | "update-failed";

export interface ReleaseGateResult {
  readonly controlsEnabled: boolean;
  readonly offlineState: OfflineState;
}

interface PendingGate {
  readonly result: Promise<ReleaseGateResult>;
  replay: boolean;
  keepScan: boolean;
  cacheLost: boolean;
}

export type WaitingUpdateActivationResult =
  | { readonly status: "started" }
  | { readonly status: "busy" }
  | { readonly status: "unavailable" };

export interface ServiceWorkerStatusSnapshot {
  readonly offlineState: OfflineState;
  readonly locked: boolean;
  readonly updateAvailable: boolean;
  readonly canInstallWhileLocked: boolean;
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
  readonly hasReport: () => boolean;
  readonly onLockChange: (locked: boolean, keepScan: boolean, canInstallWhileLocked: boolean) => void;
  readonly onState: (state: OfflineState, updateAvailable: boolean) => void;
  readonly dropReport: () => void;
  readonly decoderSmoke: () => Promise<boolean | "identity-mismatch">;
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
  #offlineState: OfflineState = "preparing";
  #waitingUpdate: ServiceWorker | null = null;
  #gateAllowsControls = false;
  #canInstallWhileLocked = false;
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
  #reportNeedsVerification = false;

  constructor(options: ServiceWorkerClientOptions) {
    this.#options = options;
  }

  gate(): Promise<ReleaseGateResult> {
    return this.#gate(false);
  }

  /** Only a retained result can retry a terminal check without a reload. */
  retryReportVerification(): void {
    if (
      !this.#reportNeedsVerification || !this.#options.hasReport() ||
      this.#offlineState !== "update-failed" || this.#gateInFlight !== null ||
      this.#lease !== null || this.#reloadStarted
    ) return;
    this.#resetRequiredQueryFailures();
    this.#regateFromLifecycle();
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
    this.#gateAllowsControls = false;
    this.#publishLock(true, keepScan);
    if (this.#gateInFlight !== null) {
      return this.#gateInFlight.result;
    }
    if (this.#reportNeedsVerification) this.#setState("preparing", null);
    const gate: PendingGate = { result: this.#runGate(), replay: false, keepScan, cacheLost: false };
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
    const controlledReview = this.#registration !== null && !this.#firstInstall && this.#options.hasReport();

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
        // controlling the page, resume that lifecycle. Activation alone also
        // doesn't end a deferred first install: an uncontrolled, busy page
        // still needs the claim or idle check after a foreground re-gate.
        const existingActive = existing.active;
        this.#firstInstall =
          navigator.serviceWorker.controller === null &&
          (this.#firstInstall || existingActive === null || existingActive.state === "activating");
      }
    } catch (error) {
      this.#registration = null;
      // A failed lookup cannot establish that a pending first claim ended.
      if (navigator.serviceWorker.controller !== null) this.#firstInstall = false;
      const timedOut =
        error instanceof DOMException && error.name === "TimeoutError";
      if (
        expectedAfterReload !== null ||
        controlledReview ||
        navigator.serviceWorker.controller !== null ||
        this.#lease !== null ||
        this.#reloadStarted
      ) {
        return this.#failVerification(expectedAfterReload !== null, { latch: timedOut });
      }
      return timedOut
        ? this.#latchGateResult(true, "incomplete")
        : this.#applyGateResult(true, "incomplete");
    }
    this.#registration = registration;

    const activeSnapshot = registration.active;
    const controllerSnapshot = navigator.serviceWorker.controller;
    const waitingSnapshot = registration.waiting;
    const firstInstall = this.#firstInstall;
    const stale = (): boolean =>
      registration.active !== activeSnapshot ||
      navigator.serviceWorker.controller !== controllerSnapshot ||
      registration.waiting !== waitingSnapshot;
    const recheck = (): ReleaseGateResult => {
      // In particular, clients.claim() may have completed during an old
      // controller-free query. A stale answer cannot justify either unlocking
      // the page or destroying its report for a reload.
      const current = navigator.serviceWorker.controller;
      const firstClaim = firstInstall && controllerSnapshot === null && current === activeSnapshot;
      this.#regateFromLifecycle(current === controllerSnapshot || firstClaim);
      return this.#applyGateResult(false, "preparing", { keepScan: true });
    };
    const [activeQuery, controllerQuery, waitingQuery] = await Promise.all([
      queryWorker(activeSnapshot),
      queryWorker(controllerSnapshot),
      queryWorker(waitingSnapshot),
    ]);
    if (stale()) return recheck();
    const active = queriedState(activeQuery);
    const controller = queriedState(controllerQuery);
    const mismatch = [active, controller].some(
      (state) => state !== null && state.releaseId !== this.#options.loadedRelease,
    );
    if (
      activeQuery.kind === "unavailable" ||
      controllerQuery.kind === "unavailable"
    ) {
      // A single disagreement invalidates unfinished scans and choices too.
      // Replace any scan-preserving retry while the reload target is unknown.
      if (mismatch) {
        this.#options.dropReport();
        if (this.#gateInFlight !== null) this.#gateInFlight.keepScan = false;
        this.#clearQueryRetry();
      }
      return this.#handleRequiredQueryFailure(
        expectedAfterReload,
        controllerSnapshot,
      );
    }
    this.#resetRequiredQueryFailures();
    this.#clearQueryRetry();
    const waiting = queriedState(waitingQuery);

    if (
      expectedAfterReload !== null &&
      (expectedAfterReload !== this.#options.loadedRelease ||
        active?.releaseId !== expectedAfterReload ||
        controller?.releaseId !== expectedAfterReload)
    ) {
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
      const update = waiting !== null && waiting.releaseId !== this.#options.loadedRelease
        ? waitingSnapshot
        : null;
      if (update !== null && waiting?.transactionState !== "idle") {
        this.#joinWaitingUpdate(update);
        // Joining is asynchronous. Keep actions locked, without cancelling
        // the scan that must still be present for the upcoming BUSY vote.
        return this.#applyGateResult(false, "preparing", { update, keepScan: true });
      }
      // A parked update says nothing about the currently serving cache or
      // decoder. Validate those exactly as if there were no update.
      const afterReload = expectedAfterReload !== null;
      let state = await this.#readinessState(active, controller);
      // A fresh worker can fail to start on foregrounding. Retry once with
      // a new reader while the same release still owns the locked report.
      if (state === "update-failed" && this.#canKeepReport(afterReload)) {
        // A changed worker slot may force a new gate instead. The new pass
        // still owes this report a successful reader check.
        this.#reportNeedsVerification = true;
        if (!this.#gateInFlight?.replay && !stale()) {
          state = await this.#readinessState(active, controller);
        }
      }
      // Decoder identity is relative to this document even if worker slots
      // changed during the smoke check. Never retry an incompatibility.
      if (state === "identity-mismatch") this.#options.dropReport();
      if (stale()) return recheck();
      if (state === "identity-mismatch") {
        return this.#applyGateResult(false, "update-failed", { update });
      }
      return this.#completeReadiness(state, update, afterReload);
    }

    // A disappearing controller or active slot is not proof of another
    // release. Do not reload an already-controlled review on that evidence.
    if (!mismatch && (controlledReview || this.#reportNeedsVerification) &&
        this.#canKeepReport(expectedAfterReload !== null)) {
      return this.#failVerification(false);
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
      this.#lease !== null ||
      !this.#gateAllowsControls ||
      this.#reloadStarted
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
        registration === this.#registration && this.#lease === null &&
        this.#gateAllowsControls && !this.#reloadStarted && this.#options.isIdle();
      if (!stillIdle()) return;
      const waiting = registration.waiting;
      const waitingQuery = await queryWorker(waiting);
      if (!stillIdle() || waitingQuery.kind === "unavailable" || waiting !== registration.waiting) {
        return;
      }
      const waitingState = queriedState(waitingQuery);
      if (
        waitingState !== null &&
        waitingState.releaseId !== this.#options.loadedRelease
      ) {
        this.#setState(this.#offlineState, waiting);
        return;
      }
      this.#requestStaleCacheCleanup();
    } catch {
      // A later online-idle launch retries; active work remains usable.
    }
  }

  activateWaitingUpdate(): WaitingUpdateActivationResult {
    if (
      !this.#options.isIdle() || this.#lease !== null || this.#reloadStarted ||
      this.#gateInFlight !== null || (!this.#gateAllowsControls && !this.#canInstallWhileLocked)
    ) {
      return { status: "busy" };
    }
    const waiting = this.#registration?.waiting;
    if (waiting === null || waiting === undefined || waiting !== this.#waitingUpdate) {
      queueMicrotask(() => this.#regateFromLifecycle());
      return { status: "unavailable" };
    }
    try {
      postClientToWorker(waiting, { type: "BEGIN_UPDATE_COORDINATION" });
      // A successful post does not guarantee a PREPARE reply. Re-read the
      // live transaction before offering a retry, preserving any new scan.
      this.#scheduleQueryRetry(QUERY_TIMEOUT_MS, true, "prepare");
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

  #canKeepReport(afterReload: boolean): boolean {
    return !afterReload && !this.#reloadStarted && this.#lease === null && this.#options.hasReport();
  }

  #failVerification(
    afterReload: boolean,
    options: { readonly latch?: boolean; readonly update?: ServiceWorker | null } = {},
  ): ReleaseGateResult {
    // The client never owns scanned content. App has already revoked actions
    // and masked fields. Keep only an existing completed report in its store.
    this.#reportNeedsVerification = this.#canKeepReport(afterReload);
    if (!this.#reportNeedsVerification) this.#options.dropReport();
    return options.latch
      ? this.#latchGateResult(false, "update-failed")
      : this.#applyGateResult(false, "update-failed", { update: options.update ?? null });
  }

  async #readinessState(active: WorkerState, controller: WorkerState): Promise<OfflineState | "identity-mismatch"> {
    const checks = [active.cacheVerification, controller.cacheVerification];
    const cache = checks.includes("failed") ? "incomplete" : checks.includes("pending") ? "preparing" : "ready";
    // A cache transition must not bypass a previous reader failure.
    if (cache !== "ready" && !this.#reportNeedsVerification) return cache;
    const smoke = await this.#options.decoderSmoke();
    if (smoke === "identity-mismatch") return smoke;
    return smoke === true ? cache : "update-failed";
  }

  #completeReadiness(
    readiness: OfflineState,
    update: ServiceWorker | null,
    afterReload: boolean,
  ): ReleaseGateResult {
    // A cache miss during the asynchronous reader check invalidates the
    // earlier verified snapshot. Reader failure still takes precedence.
    const state = this.#gateInFlight?.cacheLost && readiness !== "update-failed"
      ? "incomplete"
      : readiness;
    if (state === "update-failed" || (afterReload && state === "incomplete")) {
      return this.#failVerification(afterReload, { update });
    }
    this.#reportNeedsVerification = false;
    if (state === "preparing") {
      // A just-installed release must finish verification before first use.
      // A matching existing release can keep scanning during the cache check.
      this.#scheduleQueryRetry(QUERY_TIMEOUT_MS, !afterReload);
      return this.#applyGateResult(!afterReload, state, { update });
    }
    if (afterReload) removeUpdateMarker();
    return this.#applyGateResult(true, state, { update });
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
    } catch (error) {
      if (!this.#firstInstall || this.#registration !== registration) return;
      // The activation deadline bounds this wait, not the browser's install.
      // A late first claim still locks actions and verifies the live release
      // before deciding whether to discard the user's controller-free scan.
      this.#firstInstall = error instanceof DOMException && error.name === "TimeoutError";
      if (navigator.serviceWorker.controller !== null) this.#handleControllerChange();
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
      if (this.#gateInFlight !== null) this.#gateInFlight.cacheLost = true;
      if (this.#gateAllowsControls) this.#setState("incomplete");
      return;
    }

    if (
      message.type === "CACHE_VERIFICATION_COMPLETE" &&
      message.release === this.#options.loadedRelease
    ) {
      this.#resetRequiredQueryFailures();
      // An idle worker waking for another tab broadcasts to every client.
      // Recheck the release, but let work continue for this same controller.
      this.#regateFromLifecycle(event.source !== null &&
        (event.source === navigator.serviceWorker.controller ||
          (this.#firstInstall && event.source === this.#registration?.active)));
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
      this.#releaseLease(false, true);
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
      this.#regateFromLifecycle(true);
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

  #joinWaitingUpdate(worker: ServiceWorker): void {
    try {
      postClientToWorker(worker, {
        type: "JOIN_UPDATE_STATE",
        loadedRelease: this.#options.loadedRelease,
      });
    } catch {
      // A redundant worker cannot respond. The recheck below also covers a
      // worker that disappeared after receiving the message.
    }
    if (this.#lease === null) this.#scheduleQueryRetry(QUERY_TIMEOUT_MS, true, "prepare");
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
    // A lease supersedes a pending join. A cache retry for an already
    // verified release must survive if the requesting worker disappears.
    if (!this.#gateAllowsControls) this.#clearQueryRetry();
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

  #releaseLease(failed: boolean, recheck = false): void {
    if (this.#lease !== null) {
      window.clearTimeout(this.#lease.timeout);
      this.#lease = null;
    }
    // A prepare lease can overlap a release check or a failed decoder.
    // Ending the lease never authorizes scanning on its own.
    if (recheck || !this.#gateAllowsControls || this.#terminalGateResult !== null) {
      this.#resetRequiredQueryFailures();
      this.#regateFromLifecycle();
      return;
    }
    this.#publishLock(this.#reloadStarted);
    if (failed) {
      this.#setState("update-failed", null);
    }
  }

  #requireManualReload(): void {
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
    if (lease === null) return;
    if (registration === null) {
      // A concurrent lookup can fail while this tab holds a prepare lease.
      // Never let its last timer expire without a way to recover.
      if (outcome === "committed") this.#guardedReload(lease.release);
      else if (outcome === "failed") this.#releaseLease(true, true);
      else this.#requireManualReload();
      return;
    }
    const activeSnapshot = registration.active;
    const controllerSnapshot = navigator.serviceWorker.controller;
    const waitingSnapshot = registration.waiting;
    const [activeQuery, controllerQuery, waitingQuery] = await Promise.all([
      queryWorker(activeSnapshot),
      queryWorker(controllerSnapshot),
      queryWorker(waitingSnapshot),
    ]);
    if (this.#lease !== lease || this.#reloadStarted) {
      return;
    }
    const active = queriedState(activeQuery);
    const controller = queriedState(controllerQuery);
    const waiting = queriedState(waitingQuery);
    // The active slot can change before the controller. Retry stale answers
    // under the lease so the reload marker names the activated release.
    const stale = registration !== this.#registration ||
      registration.active !== activeSnapshot ||
      navigator.serviceWorker.controller !== controllerSnapshot;
    if (!stale && (active?.releaseId === lease.release || controller?.releaseId === lease.release)) {
      this.#guardedReload(lease.release);
      return;
    }
    if (!stale && outcome === "failed" && (
      registration.waiting !== waitingSnapshot ||
      waitingSnapshot === null || waitingSnapshot !== this.#waitingUpdate ||
      (waiting !== null && waiting.releaseId !== lease.release)
    )) {
      // A replacement worker needs its own release and readiness check.
      this.#releaseLease(true, true);
      return;
    }
    if (stale || queryUnavailable(activeQuery, controllerQuery, waitingQuery)) {
      const remaining = lease.deadline - performance.now();
      if (outcome === "committed") {
        this.#guardedReload(lease.release);
        return;
      }
      if (remaining <= 0) {
        if (outcome === "failed") {
          this.#releaseLease(true, stale);
        } else {
          this.#requireManualReload();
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
        this.#requireManualReload();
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
      this.#gateInFlight?.keepScan !== false && !this.#reloadStarted;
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
      this.#setState("update-failed", null);
      return;
    }
    if (!writeUpdateMarker(expectedRelease)) {
      // No navigation started. A delayed first claim can still verify this
      // document in place, without retrying an unguarded reload.
      this.#requireManualReload();
      return;
    }
    this.#reloadStarted = true;
    (this.#options.reload ?? (() => location.reload()))();
  }

  #setState(state: OfflineState, update = this.#waitingUpdate): void {
    this.#offlineState = state;
    this.#waitingUpdate = update;
    this.#options.onState(state, update !== null);
  }

  // The gate proposes a lock state, but lease/reload/replay ownership is
  // authoritative. Keeping that derivation here prevents one lifecycle path
  // from publishing an unlock while another still owns the lock.
  #publishLock(requestedLocked: boolean, keepScan = false, recovery = false): void {
    const gate = this.#gateInFlight;
    const activating = this.#lease !== null || this.#reloadStarted;
    const locked = requestedLocked || activating || gate?.replay === true;
    // A controller change or failed check wins over any number of
    // same-release notifications, including while a replay is pending.
    if (gate && (activating || (requestedLocked && !keepScan))) gate.keepScan = false;
    this.#assertLockInvariant(locked);
    this.#canInstallWhileLocked = recovery && !activating && !gate?.replay;
    this.#options.onLockChange(
      locked,
      locked && !activating && (gate?.keepScan ?? keepScan),
      this.#canInstallWhileLocked,
    );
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

  #scheduleQueryRetry(
    milliseconds: number,
    keepScan: boolean,
    reason: "verification" | "prepare" = "verification",
  ): void {
    if (this.#queryRetryTimer !== null || this.#reloadStarted) {
      return;
    }
    this.#queryRetryTimer = window.setTimeout(() => {
      this.#queryRetryTimer = null;
      // Once READY is sent the lease owns the deadline and reconciliation.
      if (reason === "prepare" && this.#lease !== null) return;
      this.#regateFromLifecycle(keepScan);
    }, milliseconds);
  }

  #handleRequiredQueryFailure(
    expectedAfterReload: string | null,
    controllerSnapshot: ServiceWorker | null,
  ): ReleaseGateResult {
    this.#requiredQueryAttempts += 1;
    if (this.#requiredQueryAttempts < MAX_REQUIRED_QUERY_ATTEMPTS) {
      // A delayed reply leaves the release unknown. Carry the gate's decision
      // across both the current lock and its retry. The first-install waiter
      // can also reach this path while a controller-free scan is running.
      const keepScan = this.#gateInFlight?.keepScan ?? this.#firstInstall;
      this.#scheduleQueryRetry(QUERY_RETRY_MS, keepScan);
      return this.#applyGateResult(false, "preparing", { keepScan });
    }

    this.#clearQueryRetry();
    const canDegrade =
      expectedAfterReload === null &&
      controllerSnapshot === null &&
      !this.#options.hasReport() &&
      this.#lease === null &&
      !this.#reloadStarted;
    if (canDegrade) {
      this.#firstInstall = false;
      return this.#latchGateResult(true, "incomplete");
    }

    return this.#failVerification(expectedAfterReload !== null, { latch: true });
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
    // A cache event cannot resolve an expired prepare. Keep the manual
    // reload available until that lease is released or the page navigates.
    if (this.#lease === null) this.#terminalGateResult = null;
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
    options: { readonly update?: ServiceWorker | null; readonly keepScan?: boolean } = {},
  ): ReleaseGateResult {
    // An earlier reader check may finish after the lease timed out.
    if (this.#lease !== null && this.#terminalGateResult?.offlineState === "update-failed") {
      return this.#terminalGateResult;
    }
    // An uncontrolled first-install fallback may allow scanning, but cannot
    // authorize a paused report. Only matched workers and a successful reader
    // check above (or clearing the result) can retire this requirement.
    if (this.#reportNeedsVerification && !this.#options.hasReport()) {
      this.#reportNeedsVerification = false;
    }
    if (this.#reportNeedsVerification && controlsEnabled) {
      controlsEnabled = false;
      offlineState = "update-failed";
    }
    this.#gateAllowsControls = controlsEnabled;
    const effectiveControlsEnabled =
      controlsEnabled && this.#lease === null && !this.#reloadStarted;
    // A lifecycle event that arrives during this gate requests one fresh pass
    // over worker state. Do not publish a transient unlock between those two
    // passes: App could otherwise consume in-memory work and have the replay's
    // immediate lock cancel it. Preserve the effective result for callers and
    // terminal latching; only the UI publication waits for the replay.
    const update = options.update ?? null;
    // A matching active release with a failed reader can still request an
    // update. Coordination verifies that worker before committing. All
    // scanning and review actions stay locked.
    const recovery = offlineState === "update-failed" && update !== null;
    this.#publishLock(!effectiveControlsEnabled, options.keepScan, recovery);
    this.#setState(offlineState, update);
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
      this.#failVerification(readUpdateMarker() !== null);
    });
  }
}
