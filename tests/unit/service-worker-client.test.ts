import { afterEach, describe, expect, it, vi } from "vitest";

import { DecoderWorkerClient, STARTUP_TIMEOUT_MS } from "../../src/decoder";
import {
  replayServiceWorkerStatus,
  requestPendingShare,
  ServiceWorkerClient,
  type OfflineState,
  type ServiceWorkerClientOptions,
  type WorkerState,
} from "../../src/sw/client";

type EventHandler = (event: Record<string, unknown>) => void;

class FakePort {
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  peer: FakePort | null = null;

  postMessage(data: unknown): void {
    queueMicrotask(() => this.peer?.onmessage?.({ data }));
  }

  close(): void {}
}

class FakeMessageChannel {
  readonly port1 = new FakePort();
  readonly port2 = new FakePort();

  constructor() {
    this.port1.peer = this.port2;
    this.port2.peer = this.port1;
  }
}

class FakeWorker {
  state: ServiceWorkerState = "activated";
  response: WorkerState | "malformed" | null;
  queryCount = 0;
  stateListenerAdds = 0;
  responseDelayMs = 0;
  readonly messages: Array<{ readonly type?: string }> = [];
  throwsOnPost = false;
  readonly #listeners = new Set<() => void>();

  constructor(response: WorkerState | "malformed" | null) {
    this.response = response;
  }

  postMessage(message: { readonly type?: string }, transfer?: readonly FakePort[]): void {
    if (this.throwsOnPost) throw new DOMException("Worker unavailable", "InvalidStateError");
    this.messages.push(message);
    if (message.type !== "QUERY_WORKER_STATE") return;
    this.queryCount += 1;
    if (this.response === null) return;
    const data = this.response === "malformed"
      ? { type: "WORKER_STATE", releaseId: 7 }
      : { type: "WORKER_STATE", ...this.response };
    const respond = (): void => transfer?.[0]?.postMessage(data);
    if (this.responseDelayMs > 0) {
      setTimeout(respond, this.responseDelayMs);
    } else {
      respond();
    }
  }

  addEventListener(type: string, listener: () => void): void {
    if (type === "statechange") {
      this.stateListenerAdds += 1;
      this.#listeners.add(listener);
    }
  }

  removeEventListener(type: string, listener: () => void): void {
    if (type === "statechange") this.#listeners.delete(listener);
  }

  transition(state: ServiceWorkerState): void {
    this.state = state;
    for (const listener of this.#listeners) listener();
  }
}

interface Harness {
  readonly registration: {
    active: FakeWorker | null;
    waiting: FakeWorker | null;
    installing: FakeWorker | null;
    readonly update: ReturnType<typeof vi.fn>;
  };
  readonly serviceWorkers: {
    controller: FakeWorker | null;
    readonly getRegistration: ReturnType<typeof vi.fn>;
    readonly register: ReturnType<typeof vi.fn>;
  };
  readonly windowHandlers: Map<string, EventHandler>;
  readonly documentHandlers: Map<string, EventHandler>;
  readonly workerHandlers: Map<string, EventHandler>;
  readonly storage: Map<string, string>;
}

const RELEASE = `v0.1.0+${"1".repeat(40)}`;

function installHarness(worker: FakeWorker | null): Harness {
  const windowHandlers = new Map<string, EventHandler>();
  const workerHandlers = new Map<string, EventHandler>();
  const documentHandlers = new Map<string, EventHandler>();
  const storage = new Map<string, string>();
  const registration = {
    active: worker,
    waiting: null,
    installing: null,
    update: vi.fn(() => Promise.resolve()),
  };
  const serviceWorkers = {
    controller: worker,
    getRegistration: vi.fn(() => Promise.resolve(registration)),
    register: vi.fn(() => Promise.resolve(registration)),
    addEventListener: vi.fn((type: string, handler: EventHandler) => {
      workerHandlers.set(type, handler);
    }),
  };
  vi.stubGlobal("MessageChannel", FakeMessageChannel);
  vi.stubGlobal("window", {
    isSecureContext: true,
    setTimeout,
    clearTimeout,
    addEventListener: (type: string, handler: EventHandler) => {
      windowHandlers.set(type, handler);
    },
  });
  vi.stubGlobal("document", {
    visibilityState: "visible",
    addEventListener: (type: string, handler: EventHandler) => {
      documentHandlers.set(type, handler);
    },
  });
  vi.stubGlobal("navigator", {
    onLine: true,
    serviceWorker: serviceWorkers,
  });
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  return {
    registration,
    serviceWorkers,
    windowHandlers,
    documentHandlers,
    workerHandlers,
    storage,
  };
}

function createClient(overrides: Partial<Omit<ServiceWorkerClientOptions, "scriptURL">> = {}): ServiceWorkerClient {
  return new ServiceWorkerClient({
    loadedRelease: overrides.loadedRelease ?? RELEASE,
    scriptURL: "/sw.js",
    isIdle: overrides.isIdle ?? (() => true),
    hasReport: overrides.hasReport ?? (() => false),
    onLockChange: overrides.onLockChange ?? (() => undefined),
    onState: overrides.onState ?? (() => undefined),
    dropReport: overrides.dropReport ?? (() => undefined),
    decoderSmoke: overrides.decoderSmoke ?? (() => Promise.resolve(true)),
    reload: overrides.reload ?? (() => undefined),
  });
}

function readyState(cacheVerified = true): WorkerState {
  return {
    releaseId: RELEASE,
    transactionState: "idle",
    cacheVerified,
    cacheVerification: cacheVerified ? "verified" : "pending",
  };
}

function failedCacheState(): WorkerState {
  return {
    releaseId: RELEASE,
    transactionState: "idle",
    cacheVerified: false,
    cacheVerification: "failed",
  };
}

function waitingState(): WorkerState {
  return {
    releaseId: `v0.2.0+${"2".repeat(40)}`,
    transactionState: "idle",
    cacheVerified: true,
    cacheVerification: "verified",
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("service-worker release gate races", () => {
  it("retires stale offline readiness without cancelling the current scan", async () => {
    const worker = new FakeWorker(readyState());
    const harness = installHarness(worker);
    const onState = vi.fn();
    const onLockChange = vi.fn();
    const client = createClient({ onState, onLockChange });
    await client.gate();
    onLockChange.mockClear();
    const message = harness.workerHandlers.get("message")!;
    const data = { type: "CACHE_FILES_MISSING", release: RELEASE };
    message({ data, source: new FakeWorker(readyState()) });
    message({ data: { ...data, release: waitingState().releaseId }, source: worker });
    expect(onState).toHaveBeenLastCalledWith("ready", false);
    message({ data, source: worker });
    expect(onState).toHaveBeenLastCalledWith("incomplete", false);
    expect(onLockChange).not.toHaveBeenCalled();
  });

  it("replays the latest status snapshot after the subscriber is installed", async () => {
    let current = {
      offlineState: "preparing" as OfflineState, locked: true,
      updateAvailable: false, canInstallWhileLocked: false,
    };
    const publish = vi.fn();

    replayServiceWorkerStatus(() => current, publish);
    current = { ...current, offlineState: "ready", locked: false, updateAvailable: true };
    await Promise.resolve();

    expect(publish).toHaveBeenCalledWith({
      offlineState: "ready",
      locked: false,
      updateAvailable: true,
      canInstallWhileLocked: false,
    });
  });

  it("does not unlock between an in-flight gate and its lifecycle replay", async () => {
    vi.useFakeTimers();
    const worker = new FakeWorker(readyState());
    worker.responseDelayMs = 1_000;
    const harness = installHarness(worker);
    const locks: boolean[] = [];
    const client = createClient({
      onLockChange: (locked) => locks.push(locked),
    });

    const firstGate = client.gate();
    harness.windowHandlers.get("pageshow")?.({ persisted: true });

    await vi.advanceTimersByTimeAsync(1_000);
    await expect(firstGate).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "ready",
    });
    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledTimes(2);
    expect(locks).not.toContain(false);

    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() => expect(locks.at(-1)).toBe(false));
  });

  it("keeps a released update lease locked while a lifecycle replay is pending", async () => {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState());
    const waiting = new FakeWorker(waitingState());
    const harness = installHarness(active);
    harness.registration.waiting = waiting;
    const locks: boolean[] = [];
    const client = createClient({
      onLockChange: (locked) => locks.push(locked),
    });
    const nonce = "9".repeat(32);
    const release = waitingState().releaseId;

    await client.gate();
    const message = harness.workerHandlers.get("message");
    message?.({
      data: { type: "PREPARE_UPDATE", nonce, release },
      source: waiting,
    });
    locks.length = 0;
    active.responseDelayMs = 1_000;
    waiting.responseDelayMs = 1_000;

    harness.windowHandlers.get("pageshow")?.({ persisted: true });
    harness.windowHandlers.get("pageshow")?.({ persisted: true });
    message?.({
      data: { type: "RELEASE_UPDATE_PREPARE", nonce, release },
      source: waiting,
    });

    expect(locks).not.toContain(false);
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.waitFor(() => expect(locks.at(-1)).toBe(false));
  });

  it("keeps controls usable when registration lookup is blocked", async () => {
    const harness = installHarness(null);
    harness.serviceWorkers.getRegistration.mockRejectedValueOnce(
      new DOMException("Storage blocked", "SecurityError"),
    );
    const locks: boolean[] = [];
    const states: OfflineState[] = [];
    const client = createClient({
      onLockChange: (locked) => locks.push(locked),
      onState: (state) => states.push(state),
    });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "incomplete",
    });
    expect(locks.at(-1)).toBe(false);
    expect(states.at(-1)).toBe("incomplete");
  });

  it("stays locked when registration lookup cannot verify an active controller", async () => {
    const worker = new FakeWorker(readyState());
    const harness = installHarness(worker);
    harness.serviceWorkers.getRegistration.mockRejectedValueOnce(
      new DOMException("Storage blocked", "SecurityError"),
    );
    const dropReport = vi.fn();
    const client = createClient({ dropReport });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: false,
      offlineState: "update-failed",
    });
    expect(dropReport).toHaveBeenCalledOnce();
  });

  it("keeps controls usable when first registration is blocked", async () => {
    const harness = installHarness(null);
    harness.serviceWorkers.register.mockRejectedValueOnce(
      new DOMException("Registration blocked", "SecurityError"),
    );
    const client = createClient();

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "incomplete",
    });
  });

  it("continues without a reload marker when session storage is unavailable", async () => {
    const worker = new FakeWorker(readyState());
    installHarness(worker);
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new DOMException("Storage blocked", "SecurityError");
      },
      setItem: () => {
        throw new DOMException("Storage blocked", "SecurityError");
      },
      removeItem: () => {
        throw new DOMException("Storage blocked", "SecurityError");
      },
    });
    const client = createClient();

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "ready",
    });
  });

  it("stays locked when a known post-update registration check fails", async () => {
    const worker = new FakeWorker(readyState());
    const harness = installHarness(worker);
    harness.storage.set("qrwarden-update-check", RELEASE);
    harness.serviceWorkers.getRegistration.mockRejectedValueOnce(
      new DOMException("Registration blocked", "SecurityError"),
    );
    const dropReport = vi.fn();
    const client = createClient({ dropReport });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: false,
      offlineState: "update-failed",
    });
    expect(dropReport).toHaveBeenCalledOnce();
  });

  it("stays locked instead of reload-looping when marker storage is blocked", async () => {
    const mismatchedWorker = new FakeWorker(waitingState());
    installHarness(mismatchedWorker);
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      setItem: () => {
        throw new DOMException("Storage blocked", "SecurityError");
      },
      removeItem: () => undefined,
    });
    const locks: boolean[] = [];
    const states: OfflineState[] = [];
    const reload = vi.fn();
    const client = createClient({
      onLockChange: (locked) => locks.push(locked),
      onState: (state) => states.push(state),
      reload,
    });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: false,
      offlineState: "update-failed",
    });
    expect(reload).not.toHaveBeenCalled();
    expect(locks.at(-1)).toBe(true);
    expect(states.at(-1)).toBe("update-failed");
  });

  it("recovers a release mismatch by expecting the serving worker's release", async () => {
    const worker = new FakeWorker(waitingState());
    const harness = installHarness(worker);
    const reload = vi.fn();
    const dropReport = vi.fn();
    const client = createClient({ reload, dropReport });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: false,
      offlineState: "update-failed",
    });
    expect(dropReport).toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
    // The marker must name the release the reloaded document will actually
    // run — the controlling worker's — not the dying page's.
    expect(harness.storage.get("qrwarden-update-check")).toBe(
      waitingState().releaseId,
    );

    // The reloaded document runs the worker's release and must be accepted.
    const reloaded = createClient({ loadedRelease: waitingState().releaseId });
    await expect(reloaded.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "ready",
    });
    expect(harness.storage.has("qrwarden-update-check")).toBe(false);
  });

  it("clears a poisoned reload marker so the tab session can recover", async () => {
    const worker = new FakeWorker(readyState());
    const harness = installHarness(worker);
    harness.storage.set("qrwarden-update-check", `v0.0.9+${"3".repeat(40)}`);
    const reload = vi.fn();
    const states: OfflineState[] = [];
    const client = createClient({
      onState: (state) => states.push(state),
      reload,
    });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: false,
      offlineState: "update-failed",
    });
    expect(reload).not.toHaveBeenCalled();
    expect(harness.storage.has("qrwarden-update-check")).toBe(false);

    harness.windowHandlers.get("pageshow")?.({ persisted: true });
    await vi.waitFor(() => expect(states.at(-1)).toBe("ready"));
  });

  it("keeps a timed-out query locked and retries instead of treating it as a mismatch", async () => {
    vi.useFakeTimers();
    const worker = new FakeWorker(null);
    const harness = installHarness(worker);
    harness.storage.set("qrwarden-update-check", RELEASE);
    const locks: boolean[] = [];
    const states: OfflineState[] = [];
    const dropReport = vi.fn();
    const reload = vi.fn();
    const client = createClient({
      onLockChange: (locked) => locks.push(locked),
      onState: (state) => states.push(state),
      dropReport,
      reload,
    });

    const gate = client.gate();
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(gate).resolves.toEqual({
      controlsEnabled: false,
      offlineState: "preparing",
    });
    expect(locks.at(-1)).toBe(true);
    expect(dropReport).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(harness.storage.get("qrwarden-update-check")).toBe(RELEASE);

    worker.response = readyState();
    await vi.advanceTimersByTimeAsync(500);
    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledTimes(2);
    expect(states.at(-1)).toBe("ready");
    expect(locks.at(-1)).toBe(false);
    expect(harness.storage.has("qrwarden-update-check")).toBe(false);
  });

  it.each([
    ["a controlled release", false],
    ["a post-update release", true],
  ] as const)(
    "bounds persistent worker-query failures for %s",
    async (_label, hasMarker) => {
      vi.useFakeTimers();
      const worker = new FakeWorker(null);
      const harness = installHarness(worker);
      if (hasMarker) harness.storage.set("qrwarden-update-check", RELEASE);
      const locks: boolean[] = [];
      const states: OfflineState[] = [];
      const dropReport = vi.fn();
      const client = createClient({
        onLockChange: (locked) => locks.push(locked),
        onState: (state) => states.push(state),
        dropReport,
      });

      const first = client.gate();
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(first).resolves.toEqual({
        controlsEnabled: false,
        offlineState: "preparing",
      });
      await vi.advanceTimersByTimeAsync(2_500);
      await vi.advanceTimersByTimeAsync(2_500);

      expect(states.at(-1)).toBe("update-failed");
      expect(locks.at(-1)).toBe(true);
      expect(dropReport).toHaveBeenCalledOnce();
      expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledTimes(3);
      if (hasMarker) {
        expect(harness.storage.get("qrwarden-update-check")).toBe(RELEASE);
      }

      await vi.advanceTimersByTimeAsync(20_000);
      expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledTimes(3);
    },
  );

  it("degrades an unresponsive controller-free registration without polling forever", async () => {
    vi.useFakeTimers();
    const worker = new FakeWorker(null);
    const harness = installHarness(worker);
    harness.serviceWorkers.controller = null;
    const locks: boolean[] = [];
    const states: OfflineState[] = [];
    const dropReport = vi.fn();
    const client = createClient({
      onLockChange: (locked) => locks.push(locked),
      onState: (state) => states.push(state),
      dropReport,
    });

    const first = client.gate();
    await vi.advanceTimersByTimeAsync(2_000);
    await first;
    await vi.advanceTimersByTimeAsync(2_500);
    await vi.advanceTimersByTimeAsync(2_500);

    expect(states.at(-1)).toBe("incomplete");
    expect(locks.at(-1)).toBe(false);
    expect(dropReport).not.toHaveBeenCalled();
    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledTimes(3);

    harness.windowHandlers.get("pageshow")?.({ persisted: true });
    await Promise.resolve();
    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledTimes(3);
    expect(locks.at(-1)).toBe(false);
  });

  it.each([false, true])(
    "ignores an unresponsive waiting worker after required state is verified (marker: %s)",
    async (hasMarker) => {
      vi.useFakeTimers();
      const active = new FakeWorker(readyState());
      const waiting = new FakeWorker(null);
      const harness = installHarness(active);
      harness.registration.waiting = waiting;
      if (hasMarker) harness.storage.set("qrwarden-update-check", RELEASE);
      const client = createClient();

      const gate = client.gate();
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(gate).resolves.toEqual({
        controlsEnabled: true,
        offlineState: "ready",
      });
      expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledOnce();
      expect(harness.storage.has("qrwarden-update-check")).toBe(false);

      await vi.advanceTimersByTimeAsync(10_000);
      expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledOnce();
    },
  );

  it("bounds a registration lookup that never settles", async () => {
    vi.useFakeTimers();
    const harness = installHarness(null);
    harness.serviceWorkers.getRegistration.mockReturnValueOnce(
      new Promise(() => undefined),
    );
    const client = createClient();

    const gate = client.gate();
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(gate).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "incomplete",
    });
    harness.windowHandlers.get("pageshow")?.({ persisted: true });
    await Promise.resolve();
    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledOnce();
  });

  it("bounds a first registration that never settles", async () => {
    vi.useFakeTimers();
    const harness = installHarness(null);
    harness.serviceWorkers.getRegistration.mockResolvedValueOnce(undefined);
    harness.serviceWorkers.register.mockReturnValueOnce(
      new Promise(() => undefined),
    );
    const client = createClient();

    const gate = client.gate();
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(gate).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "incomplete",
    });
    harness.windowHandlers.get("pageshow")?.({ persisted: true });
    await Promise.resolve();
    expect(harness.serviceWorkers.register).toHaveBeenCalledOnce();
  });

  it("coalesces concurrent lifecycle gates into one registration pass", async () => {
    const worker = new FakeWorker(readyState());
    const harness = installHarness(worker);
    let resolveRegistration!: (value: typeof harness.registration) => void;
    harness.serviceWorkers.getRegistration.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveRegistration = resolve;
      }),
    );
    const decoderSmoke = vi.fn(() => Promise.resolve(true));
    const client = createClient({ decoderSmoke });

    const first = client.gate();
    const second = client.gate();
    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledOnce();
    resolveRegistration(harness.registration);

    await expect(Promise.all([first, second])).resolves.toEqual([
      { controlsEnabled: true, offlineState: "ready" },
      { controlsEnabled: true, offlineState: "ready" },
    ]);
    expect(worker.queryCount).toBe(2);
    expect(decoderSmoke).toHaveBeenCalledOnce();
  });

  it("re-gates pages restored from bfcache but ignores ordinary pageshow", async () => {
    const worker = new FakeWorker(readyState());
    const harness = installHarness(worker);
    const client = createClient();
    await client.gate();
    const pageshow = harness.windowHandlers.get("pageshow");
    expect(pageshow).toBeDefined();

    pageshow?.({ persisted: false });
    await Promise.resolve();
    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledOnce();

    pageshow?.({ persisted: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledTimes(2);
  });

  it("retains the reload marker until cache and decoder validation succeed", async () => {
    vi.useFakeTimers();
    const worker = new FakeWorker(readyState(false));
    const harness = installHarness(worker);
    harness.storage.set("qrwarden-update-check", RELEASE);
    const client = createClient();

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: false,
      offlineState: "preparing",
    });
    expect(harness.storage.get("qrwarden-update-check")).toBe(RELEASE);

    worker.response = readyState(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(harness.storage.has("qrwarden-update-check")).toBe(false);
  });

  it("settles the gate fail-closed when the decoder worker never becomes ready", async () => {
    vi.useFakeTimers();
    const worker = new FakeWorker(readyState());
    installHarness(worker);
    class SilentDecoderWorker extends EventTarget {
      readonly postMessage = vi.fn();
      readonly terminate = vi.fn();
    }
    // Mirrors the main.tsx smoke wiring: a decoder worker that starts but
    // never posts "ready" must not leave gate() pending with controls locked.
    const decoderSmoke = async (): Promise<boolean> => {
      const decoder = new DecoderWorkerClient(
        () => new SilentDecoderWorker() as unknown as Worker,
      );
      try {
        await decoder.start();
        await decoder.smoke(0);
        return true;
      } catch {
        return false;
      } finally {
        decoder.dispose("cancelled");
      }
    };
    const locks: boolean[] = [];
    const states: OfflineState[] = [];
    const client = createClient({
      onLockChange: (locked) => locks.push(locked),
      onState: (state) => states.push(state),
      decoderSmoke,
    });

    const gate = client.gate();
    await vi.advanceTimersByTimeAsync(STARTUP_TIMEOUT_MS);

    await expect(gate).resolves.toEqual({
      controlsEnabled: false,
      offlineState: "update-failed",
    });
    expect(locks.at(-1)).toBe(true);
    expect(states.at(-1)).toBe("update-failed");
  });

  it("keeps the reload marker when post-reload decoder validation fails", async () => {
    const worker = new FakeWorker(readyState());
    const harness = installHarness(worker);
    harness.storage.set("qrwarden-update-check", RELEASE);
    const dropReport = vi.fn();
    const client = createClient({
      decoderSmoke: () => Promise.resolve(false),
      dropReport,
    });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: false,
      offlineState: "update-failed",
    });
    expect(harness.storage.get("qrwarden-update-check")).toBe(RELEASE);
    expect(dropReport).toHaveBeenCalledOnce();
  });

  it("converges a completed cache failure without polling forever", async () => {
    vi.useFakeTimers();
    const worker = new FakeWorker(failedCacheState());
    const harness = installHarness(worker);
    const client = createClient();

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "incomplete",
    });
    await vi.advanceTimersByTimeAsync(10_000);

    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledOnce();
    expect(worker.queryCount).toBe(2);
  });

  it("resumes an existing installing first worker without re-registering", async () => {
    const installing = new FakeWorker(null);
    installing.state = "installing";
    const harness = installHarness(null);
    harness.registration.installing = installing;
    const states: OfflineState[] = [];
    const client = createClient({ onState: (state) => states.push(state) });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "preparing",
    });
    expect(harness.serviceWorkers.register).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(installing.stateListenerAdds).toBe(1));

    installing.response = readyState();
    harness.registration.installing = null;
    harness.registration.active = installing;
    harness.serviceWorkers.controller = installing;
    installing.transition("activated");

    await vi.waitFor(() => expect(states.at(-1)).toBe("ready"));
  });

  it("resumes an existing waiting first worker without re-registering", async () => {
    const waiting = new FakeWorker(readyState());
    waiting.state = "installed";
    const harness = installHarness(null);
    harness.registration.waiting = waiting;
    const reload = vi.fn();
    const client = createClient({ reload });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "preparing",
    });
    expect(harness.serviceWorkers.register).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(waiting.stateListenerAdds).toBe(1));
    expect(reload).not.toHaveBeenCalled();

    harness.registration.waiting = null;
    harness.registration.active = waiting;
    waiting.transition("activated");

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(harness.storage.get("qrwarden-update-check")).toBe(RELEASE);
  });

  it("resumes an existing activating first worker without re-registering", async () => {
    const activating = new FakeWorker(readyState());
    activating.state = "activating";
    const harness = installHarness(null);
    harness.registration.active = activating;
    const reload = vi.fn();
    const client = createClient({ reload });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "preparing",
    });
    expect(harness.serviceWorkers.register).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(activating.stateListenerAdds).toBe(1));
    expect(reload).not.toHaveBeenCalled();

    activating.transition("activated");

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  });

  it("keeps an existing active registration with a waiting worker on the update path", async () => {
    const active = new FakeWorker(readyState());
    const waiting = new FakeWorker(waitingState());
    const harness = installHarness(active);
    harness.registration.waiting = waiting;
    const decoderSmoke = vi.fn(async () => true);
    const onState = vi.fn();
    const client = createClient({ decoderSmoke, onState });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "ready",
    });
    expect(onState).toHaveBeenLastCalledWith("ready", true);
    expect(decoderSmoke).toHaveBeenCalledOnce();
    expect(harness.serviceWorkers.register).not.toHaveBeenCalled();
    expect(active.stateListenerAdds).toBe(0);
    expect(waiting.stateListenerAdds).toBe(0);
  });

  it.each([false, true])("reports incomplete offline files alongside a waiting update (detected during poll: %s)", async (duringPoll) => {
    vi.useFakeTimers();
    const active = new FakeWorker(duringPoll ? readyState() : failedCacheState());
    const harness = installHarness(active);
    const waiting = new FakeWorker(waitingState());
    const onState = vi.fn();
    const client = createClient({ onState });
    if (!duringPoll) harness.registration.waiting = waiting;
    await client.gate();
    if (duringPoll) {
      harness.registration.waiting = waiting;
      const poll = client.checkForUpdateWhenIdle();
      harness.workerHandlers.get("message")!({
        data: { type: "CACHE_FILES_MISSING", release: RELEASE }, source: active,
      });
      await poll;
    }
    expect(onState).toHaveBeenLastCalledWith("incomplete", true);
    expect(client.activateWaitingUpdate()).toEqual({ status: "started" });
  });

  it("rechecks a pending active cache while a waiting update remains available", async () => {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState(false));
    const harness = installHarness(active);
    harness.registration.waiting = new FakeWorker(waitingState());
    const onState = vi.fn();
    const decoderSmoke = vi.fn(async () => true);
    const client = createClient({ onState, decoderSmoke });
    await expect(client.gate()).resolves.toEqual({ controlsEnabled: true, offlineState: "preparing" });
    expect(onState).toHaveBeenLastCalledWith("preparing", true);
    expect(decoderSmoke).not.toHaveBeenCalled();
    active.response = readyState();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onState).toHaveBeenLastCalledWith("ready", true);
    expect(decoderSmoke).toHaveBeenCalledOnce();
    expect(harness.registration.update).not.toHaveBeenCalled();
  });

  it("keeps cache loss reported during the reader check alongside a waiting update", async () => {
    const active = new FakeWorker(readyState());
    const harness = installHarness(active);
    harness.registration.waiting = new FakeWorker(waitingState());
    const onState = vi.fn();
    const client = createClient({
      onState,
      decoderSmoke: async () => {
        harness.workerHandlers.get("message")!({
          data: { type: "CACHE_FILES_MISSING", release: RELEASE }, source: active,
        });
        return true;
      },
    });
    await expect(client.gate()).resolves.toEqual({ controlsEnabled: true, offlineState: "incomplete" });
    expect(onState).toHaveBeenCalledExactlyOnceWith("incomplete", true);
  });

  it("does not offer recovery or unlock over a controller replacement during the reader check", async () => {
    const harness = installHarness(new FakeWorker(readyState()));
    const replacement = new FakeWorker(waitingState());
    harness.registration.waiting = replacement;
    const onLockChange = vi.fn();
    const reload = vi.fn();
    const client = createClient({
      onLockChange, reload,
      decoderSmoke: async () => {
        harness.registration.active = replacement;
        harness.registration.waiting = null;
        harness.serviceWorkers.controller = replacement;
        return true;
      },
    });
    await client.gate();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(onLockChange.mock.calls.every(([locked, , recovery]) => locked && !recovery)).toBe(true);
    expect(harness.storage.get("qrwarden-update-check")).toBe(waitingState().releaseId);
  });

  it.each([false, true])("permits only update recovery if the current reader fails (post-reload: %s)", async (postReload) => {
    const harness = installHarness(new FakeWorker(readyState()));
    if (postReload) harness.storage.set("qrwarden-update-check", RELEASE);
    const waiting = new FakeWorker(waitingState());
    harness.registration.waiting = waiting;
    const onState = vi.fn();
    const onLockChange = vi.fn();
    const dropReport = vi.fn();
    const decoderSmoke = vi.fn(async () => false);
    const client = createClient({ decoderSmoke, onState, onLockChange, dropReport });
    await expect(client.gate()).resolves.toEqual({ controlsEnabled: false, offlineState: "update-failed" });
    expect(onState).toHaveBeenLastCalledWith("update-failed", true);
    expect(onLockChange).toHaveBeenLastCalledWith(true, false, true);
    expect(dropReport).toHaveBeenCalledOnce();
    expect(client.activateWaitingUpdate()).toEqual({ status: "started" });
    const message = harness.workerHandlers.get("message")!;
    const nonce = "a".repeat(32);
    const release = waitingState().releaseId;
    message({ data: { type: "PREPARE_UPDATE", nonce, release }, source: waiting });
    expect(onLockChange).toHaveBeenLastCalledWith(true, false, false);
    expect(client.activateWaitingUpdate()).toEqual({ status: "busy" });
    message({ data: { type: "RELEASE_UPDATE_PREPARE", nonce, release }, source: waiting });
    await vi.waitFor(() => expect(onLockChange).toHaveBeenLastCalledWith(true, false, true));
    expect(onLockChange.mock.calls.every(([locked]) => locked)).toBe(true);
    expect(decoderSmoke).toHaveBeenCalledTimes(2);
    if (postReload) expect(harness.storage.get("qrwarden-update-check")).toBe(RELEASE);
  });

  it.each([false, true])("locks actions but retains first-claim work until the release is known (mismatch=%s)", async (mismatch) => {
    const worker = new FakeWorker(null);
    worker.state = "installing";
    const harness = installHarness(null);
    harness.registration.installing = worker;
    const locks: [boolean, boolean][] = [];
    const dropReport = vi.fn();
    const reload = vi.fn();
    const decoderSmoke = vi.fn(async () => true);
    const client = createClient({
      onLockChange: (locked, keepScan) => locks.push([locked, keepScan]),
      isIdle: () => false, dropReport, reload, decoderSmoke,
    });
    await client.gate();
    locks.length = 0;
    harness.registration.installing = null;
    harness.registration.active = worker;
    harness.serviceWorkers.controller = worker;
    worker.response = mismatch ? waitingState() : readyState();
    worker.transition("activated");
    harness.workerHandlers.get("controllerchange")?.({});
    expect(locks).toEqual([[true, true]]);
    if (mismatch) {
      await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
      expect(harness.storage.get("qrwarden-update-check")).toBe(waitingState().releaseId);
      expect(dropReport).toHaveBeenCalledOnce();
      expect(locks.every(([locked]) => locked)).toBe(true);
      expect(decoderSmoke).not.toHaveBeenCalled();
    } else {
      await vi.waitFor(() => expect(locks.at(-1)).toEqual([false, false]));
      expect(decoderSmoke).toHaveBeenCalledOnce();
      expect(dropReport).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
      harness.workerHandlers.get("controllerchange")?.({});
      expect(locks.at(-1)).toEqual([true, false]);
    }
  });

  it.each(["matching", "mismatch", "reader failure", "no reply"] as const)(
    "verifies a delayed first claim after the activation timeout (%s)",
    async (outcome) => {
      vi.useFakeTimers();
      const worker = new FakeWorker(null);
      worker.state = "installing";
      const harness = installHarness(null);
      harness.registration.installing = worker;
      const onLockChange = vi.fn();
      const onState = vi.fn();
      const dropReport = vi.fn();
      const reload = vi.fn();
      const decoderSmoke = vi.fn(async () => outcome !== "reader failure");
      const client = createClient({
        isIdle: () => false, onLockChange, onState, dropReport, reload, decoderSmoke,
      });
      await expect(client.gate()).resolves.toEqual({ controlsEnabled: true, offlineState: "preparing" });
      onLockChange.mockClear();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(onState).toHaveBeenLastCalledWith("incomplete", false);
      expect(onLockChange).toHaveBeenLastCalledWith(false, false, false);
      expect(vi.getTimerCount()).toBe(0);

      harness.registration.installing = null;
      harness.registration.active = worker;
      harness.serviceWorkers.controller = worker;
      worker.responseDelayMs = 100;
      if (outcome !== "no reply") worker.response = outcome === "mismatch" ? waitingState() : readyState();
      worker.transition("activated");
      harness.workerHandlers.get("controllerchange")!({});
      expect(onLockChange).toHaveBeenLastCalledWith(true, true, false);
      await vi.advanceTimersByTimeAsync(99);
      expect(onLockChange).toHaveBeenLastCalledWith(true, true, false);
      expect(reload).not.toHaveBeenCalled();
      expect(dropReport).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(8_000);
      if (outcome === "matching") {
        expect(onState).toHaveBeenLastCalledWith("ready", false);
        expect(onLockChange).toHaveBeenLastCalledWith(false, false, false);
        expect(onLockChange).not.toHaveBeenCalledWith(true, false, false);
        expect(decoderSmoke).toHaveBeenCalledOnce();
        expect(reload).not.toHaveBeenCalled();
        expect(dropReport).not.toHaveBeenCalled();
        // This exception expires with the first claim, even on the same release.
        harness.workerHandlers.get("controllerchange")!({});
        expect(onLockChange).toHaveBeenLastCalledWith(true, false, false);
        await vi.advanceTimersByTimeAsync(100);
      } else {
        expect(onState).toHaveBeenLastCalledWith("update-failed", false);
        expect(onLockChange).toHaveBeenLastCalledWith(true, false, false);
        expect(dropReport).toHaveBeenCalledOnce();
        expect(reload).toHaveBeenCalledTimes(outcome === "mismatch" ? 1 : 0);
        if (outcome === "mismatch") {
          expect(harness.storage.get("qrwarden-update-check")).toBe(waitingState().releaseId);
        }
      }
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("publishes first-install readiness after the non-blocking preparing result", async () => {
    const installing = new FakeWorker(null);
    installing.state = "installing";
    const active = new FakeWorker(readyState());
    const harness = installHarness(null);
    harness.serviceWorkers.getRegistration.mockResolvedValueOnce(undefined);
    harness.registration.installing = installing;
    const states: OfflineState[] = [];
    const client = createClient({ onState: (state) => states.push(state) });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "preparing",
    });
    harness.windowHandlers.get("pageshow")?.({ persisted: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(installing.stateListenerAdds).toBe(1);
    harness.registration.active = active;
    harness.serviceWorkers.controller = active;
    installing.transition("activated");
    await vi.waitFor(() => expect(states).toContain("ready"));
  });

  it("waits for an installed first worker to activate before publishing readiness", async () => {
    const installing = new FakeWorker(null);
    installing.state = "installing";
    const harness = installHarness(null);
    harness.serviceWorkers.getRegistration.mockResolvedValueOnce(undefined);
    harness.registration.installing = installing;
    const states: OfflineState[] = [];
    const reload = vi.fn();
    const client = createClient({
      reload,
      onState: (state) => states.push(state),
    });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "preparing",
    });
    await vi.waitFor(() => expect(installing.stateListenerAdds).toBe(1));

    harness.registration.installing = null;
    harness.registration.waiting = installing;
    installing.transition("installed");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(states.at(-1)).toBe("preparing");
    expect(reload).not.toHaveBeenCalled();

    installing.response = readyState();
    harness.registration.waiting = null;
    harness.registration.active = installing;
    harness.serviceWorkers.controller = installing;
    installing.transition("activated");

    await vi.waitFor(() => expect(states.at(-1)).toBe("ready"));
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads after a waiting first worker activates without claiming the page", async () => {
    const waiting = new FakeWorker(readyState());
    waiting.state = "installed";
    const harness = installHarness(null);
    harness.serviceWorkers.getRegistration.mockResolvedValueOnce(undefined);
    harness.registration.waiting = waiting;
    const reload = vi.fn();
    const client = createClient({ reload });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "preparing",
    });
    await vi.waitFor(() => expect(waiting.stateListenerAdds).toBe(1));
    expect(reload).not.toHaveBeenCalled();

    harness.registration.waiting = null;
    harness.registration.active = waiting;
    waiting.transition("activated");

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(harness.storage.get("qrwarden-update-check")).toBe(RELEASE);
  });

  it("waits for an activating first worker before using the reload fallback", async () => {
    const activating = new FakeWorker(readyState());
    activating.state = "activating";
    const harness = installHarness(null);
    harness.serviceWorkers.getRegistration.mockResolvedValueOnce(undefined);
    harness.serviceWorkers.register.mockImplementationOnce(() => {
      harness.registration.active = activating;
      return Promise.resolve(harness.registration);
    });
    const reload = vi.fn();
    const client = createClient({ reload });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "preparing",
    });
    await vi.waitFor(() => expect(activating.stateListenerAdds).toBe(1));
    expect(reload).not.toHaveBeenCalled();

    activating.transition("activated");

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  });

  it("keeps the immediate fallback for a first registration already activated", async () => {
    const active = new FakeWorker(readyState());
    const harness = installHarness(null);
    harness.serviceWorkers.getRegistration.mockResolvedValueOnce(undefined);
    harness.serviceWorkers.register.mockImplementationOnce(() => {
      harness.registration.active = active;
      return Promise.resolve(harness.registration);
    });
    const reload = vi.fn();
    const client = createClient({ reload });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "preparing",
    });

    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(active.stateListenerAdds).toBe(0);
  });

  it("can verify a late first claim after an unwritable reload marker", async () => {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState());
    active.state = "activating";
    const harness = installHarness(null);
    harness.registration.active = active;
    const reload = vi.fn();
    const onState = vi.fn();
    const onLockChange = vi.fn();
    const decoderSmoke = vi.fn(async () => true);
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      setItem: () => { throw new DOMException("Blocked", "SecurityError"); },
    });
    const client = createClient({ reload, onState, onLockChange, decoderSmoke });
    await client.gate();
    active.transition("activated");
    await vi.advanceTimersByTimeAsync(0);
    expect(onState).toHaveBeenLastCalledWith("update-failed", false);
    expect(onLockChange).toHaveBeenLastCalledWith(true, false, false);
    harness.serviceWorkers.controller = active;
    harness.workerHandlers.get("controllerchange")!({});
    await vi.advanceTimersByTimeAsync(0);
    expect(decoderSmoke).toHaveBeenCalledOnce();
    expect(onState).toHaveBeenLastCalledWith("ready", false);
    expect(onLockChange).toHaveBeenLastCalledWith(false, false, false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("keeps the first-install scan during a missed active reply before claim", async () => {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState());
    active.state = "activating";
    const harness = installHarness(null);
    harness.registration.active = active;
    const onLockChange = vi.fn();
    const reload = vi.fn();
    const client = createClient({ isIdle: () => false, onLockChange, reload });
    await client.gate();
    onLockChange.mockClear();
    active.response = null;
    active.transition("activated");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onLockChange).toHaveBeenLastCalledWith(true, true, false);
    active.response = readyState();
    await vi.advanceTimersByTimeAsync(500);
    harness.serviceWorkers.controller = active;
    harness.workerHandlers.get("controllerchange")!({});
    await vi.advanceTimersByTimeAsync(0);
    expect(onLockChange).not.toHaveBeenCalledWith(true, false, false);
    expect(onLockChange).toHaveBeenLastCalledWith(false, false, false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("defers the uncontrolled first-install reload until the runtime is idle", async () => {
    vi.useFakeTimers();
    const installing = new FakeWorker(null);
    installing.state = "installing";
    const active = new FakeWorker(readyState());
    const harness = installHarness(null);
    harness.serviceWorkers.getRegistration.mockResolvedValueOnce(undefined);
    harness.registration.installing = installing;
    let idle = false;
    const reload = vi.fn();
    const dropReport = vi.fn();
    const client = createClient({ isIdle: () => idle, reload, dropReport });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "preparing",
    });
    harness.registration.active = active;
    harness.registration.installing = null;
    installing.transition("activated");
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();

    // Still mid-scan at the first recheck: the reload keeps waiting.
    await vi.advanceTimersByTimeAsync(500);
    expect(reload).not.toHaveBeenCalled();

    idle = true;
    await vi.advanceTimersByTimeAsync(500);
    expect(reload).toHaveBeenCalledOnce();
    expect(dropReport).not.toHaveBeenCalled();
  });

  it.each(["idle", "claim", "mismatch"] as const)(
    "retains busy first-install work across foreground checks until %s",
    async (outcome) => {
      vi.useFakeTimers();
      const active = new FakeWorker(readyState());
      active.state = "activating";
      const harness = installHarness(null);
      harness.registration.active = active;
      const reload = vi.fn();
      const dropReport = vi.fn();
      const onState = vi.fn();
      let idle = false;
      const client = createClient({ isIdle: () => idle, reload, dropReport, onState });
      await client.gate();
      active.transition("activated");
      await vi.advanceTimersByTimeAsync(0);

      // Reports, pending images and native pickers all retain their BUSY
      // vote across these checks, even when clients.claim() never arrived.
      harness.documentHandlers.get("visibilitychange")!({});
      harness.windowHandlers.get("pageshow")!({ persisted: true });
      await vi.advanceTimersByTimeAsync(500);
      expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledTimes(3);
      expect(reload).not.toHaveBeenCalled();
      expect(dropReport).not.toHaveBeenCalled();
      expect(harness.storage.size).toBe(0);
      expect(onState).toHaveBeenLastCalledWith("preparing", false);

      if (outcome === "idle") idle = true;
      if (outcome === "claim") {
        harness.serviceWorkers.controller = active;
        harness.workerHandlers.get("controllerchange")!({});
      }
      if (outcome === "mismatch") active.response = waitingState();
      await vi.advanceTimersByTimeAsync(1_500);
      expect(reload).toHaveBeenCalledTimes(outcome === "claim" ? 0 : 1);
      expect(dropReport).toHaveBeenCalledTimes(outcome === "mismatch" ? 1 : 0);
      if (outcome === "claim") expect(onState).toHaveBeenLastCalledWith("ready", false);
      else expect(harness.storage.get("qrwarden-update-check")).toBe(
        outcome === "idle" ? RELEASE : waitingState().releaseId,
      );
    },
  );

  it("ignores an obsolete uncontrolled snapshot when first claim arrives during rechecking", async () => {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState());
    active.state = "activating";
    const harness = installHarness(null);
    harness.registration.active = active;
    const reload = vi.fn();
    const dropReport = vi.fn();
    const onState = vi.fn();
    const client = createClient({ isIdle: () => false, reload, dropReport, onState });
    await client.gate();
    active.transition("activated");
    await vi.advanceTimersByTimeAsync(0);
    active.responseDelayMs = 100;
    harness.documentHandlers.get("visibilitychange")!({});
    await vi.advanceTimersByTimeAsync(50);
    harness.serviceWorkers.controller = active;
    harness.workerHandlers.get("controllerchange")!({});
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onState).toHaveBeenLastCalledWith("ready", false);
    expect(reload).not.toHaveBeenCalled();
    expect(dropReport).not.toHaveBeenCalled();
  });

  it("keeps a scan on first claim during same-worker cache verification", async () => {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState());
    active.state = "activating";
    const harness = installHarness(null);
    harness.registration.active = active;
    const locks: [boolean, boolean][] = [];
    const client = createClient({
      isIdle: () => false,
      onLockChange: (locked, keep) => locks.push([locked, keep]),
    });
    await client.gate();
    active.transition("activated");
    await vi.advanceTimersByTimeAsync(0);
    locks.length = 0;
    active.responseDelayMs = 100;
    harness.workerHandlers.get("message")!({
      data: { type: "CACHE_VERIFICATION_COMPLETE", release: RELEASE }, source: active,
    });
    await vi.advanceTimersByTimeAsync(50);
    harness.serviceWorkers.controller = active;
    harness.workerHandlers.get("controllerchange")!({});
    await vi.advanceTimersByTimeAsync(1_000);
    expect(locks.at(-1)).toEqual([false, false]);
    expect(locks.slice(0, -1).every(([locked, keep]) => locked && keep)).toBe(true);
  });

  it("retains the first-install idle veto after a transient registration lookup error", async () => {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState());
    active.state = "activating";
    const harness = installHarness(null);
    harness.registration.active = active;
    const reload = vi.fn();
    const dropReport = vi.fn();
    let idle = false;
    const client = createClient({ isIdle: () => idle, reload, dropReport });
    await client.gate();
    active.transition("activated");
    await vi.advanceTimersByTimeAsync(0);
    harness.serviceWorkers.getRegistration.mockRejectedValueOnce(new DOMException("Blocked", "SecurityError"));
    harness.documentHandlers.get("visibilitychange")!({});
    await vi.advanceTimersByTimeAsync(500);
    harness.windowHandlers.get("pageshow")!({ persisted: true });
    await vi.advanceTimersByTimeAsync(500);
    expect(reload).not.toHaveBeenCalled();
    expect(dropReport).not.toHaveBeenCalled();
    idle = true;
    await vi.advanceTimersByTimeAsync(500);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("finishes a deferred first install without reloading once claim lands", async () => {
    vi.useFakeTimers();
    const installing = new FakeWorker(null);
    installing.state = "installing";
    const active = new FakeWorker(readyState());
    const harness = installHarness(null);
    harness.serviceWorkers.getRegistration.mockResolvedValueOnce(undefined);
    harness.registration.installing = installing;
    const idle = false;
    const reload = vi.fn();
    const states: OfflineState[] = [];
    const client = createClient({
      isIdle: () => idle,
      reload,
      onState: (state) => states.push(state),
    });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "preparing",
    });
    harness.registration.active = active;
    harness.registration.installing = null;
    installing.transition("activated");
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).not.toHaveBeenCalled();

    // clients.claim() hands over control while the deferral timer is pending.
    harness.serviceWorkers.controller = active;
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(states).toContain("ready"));
    expect(reload).not.toHaveBeenCalled();
  });

  it("retries an empty registration left by a failed first install", async () => {
    const installing = new FakeWorker(null);
    installing.state = "installing";
    const active = new FakeWorker(readyState());
    const harness = installHarness(null);
    harness.serviceWorkers.register.mockImplementationOnce(() => {
      harness.registration.installing = installing;
      return Promise.resolve(harness.registration);
    });
    const states: OfflineState[] = [];
    const dropReport = vi.fn();
    const reload = vi.fn();
    const client = createClient({
      onState: (state) => states.push(state),
      dropReport,
      reload,
    });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "preparing",
    });
    expect(harness.serviceWorkers.register).toHaveBeenCalledWith("/sw.js", {
      scope: "/",
      type: "module",
      updateViaCache: "none",
    });
    expect(dropReport).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();

    harness.registration.active = active;
    harness.serviceWorkers.controller = active;
    installing.transition("activated");
    await vi.waitFor(() => expect(states).toContain("ready"));
  });
});

describe("idle update checks", () => {
  it("does not send a network update check for each scan, but observes a local waiting release", async () => {
    const harness = installHarness(new FakeWorker(readyState()));
    const onState = vi.fn();
    const client = createClient({ onState });
    await client.gate();
    await client.checkForUpdateWhenIdle();
    await client.checkForUpdateWhenIdle();
    harness.registration.waiting = new FakeWorker(waitingState());
    await client.checkForUpdateWhenIdle();
    expect(harness.registration.update).toHaveBeenCalledTimes(1);
    expect(onState).toHaveBeenLastCalledWith("ready", true);
  });

  it("checks again in a long-running tab without persisting scan or update timestamps", async () => {
    const harness = installHarness(new FakeWorker(readyState()));
    const client = createClient({});
    await client.gate();
    const clock = vi.spyOn(performance, "now").mockReturnValue(100);
    try {
      await client.checkForUpdateWhenIdle();
      clock.mockReturnValue(101);
      await client.checkForUpdateWhenIdle();
      expect(harness.registration.update).toHaveBeenCalledTimes(1);
      clock.mockReturnValue(3_600_101);
      await client.checkForUpdateWhenIdle();
      expect(harness.registration.update).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });

  it("bridges an update that is still installing when the check runs", async () => {
    const active = new FakeWorker(readyState());
    const harness = installHarness(active);
    const installing = new FakeWorker(null);
    installing.state = "installing";
    const waiting = new FakeWorker(waitingState());
    harness.registration.update.mockImplementation(() => {
      harness.registration.installing = installing;
      return Promise.resolve();
    });
    const onState = vi.fn();
    const client = createClient({ onState });
    await client.gate();

    const check = client.checkForUpdateWhenIdle();
    await vi.waitFor(() => expect(installing.stateListenerAdds).toBe(1));
    harness.registration.installing = null;
    harness.registration.waiting = waiting;
    installing.transition("installed");
    await check;

    expect(onState).toHaveBeenLastCalledWith("ready", true);
  });

  it("abandons an idle check whose new worker becomes redundant", async () => {
    const active = new FakeWorker(readyState());
    const harness = installHarness(active);
    const installing = new FakeWorker(null);
    installing.state = "installing";
    harness.registration.update.mockImplementation(() => {
      harness.registration.installing = installing;
      return Promise.resolve();
    });
    const states: OfflineState[] = [];
    const client = createClient({ onState: (state) => states.push(state) });
    await client.gate();

    const check = client.checkForUpdateWhenIdle();
    await vi.waitFor(() => expect(installing.stateListenerAdds).toBe(1));
    harness.registration.installing = null;
    installing.transition("redundant");
    await check;

    expect(states.at(-1)).toBe("ready");
    expect(active.messages).not.toContainEqual(
      expect.objectContaining({ type: "CLEANUP_STALE_CACHES" }),
    );
  });
});

describe("pending share marker pull", () => {
  it("reports a posted pull only for a live controller", () => {
    const token = "a".repeat(32);
    expect(requestPendingShare(null, token)).toBe(false);

    const controller = new FakeWorker(null);
    expect(
      requestPendingShare(controller as unknown as ServiceWorker, token),
    ).toBe(true);
    expect(controller.messages).toContainEqual({
      type: "PULL_SHARED_IMAGE",
      token,
    });
  });

  it("refuses malformed or ambiguous share capabilities", () => {
    const controller = new FakeWorker(null);

    for (const token of [
      "",
      "a".repeat(31),
      "A".repeat(32),
      `${"a".repeat(32)}x`,
    ]) {
      expect(
        requestPendingShare(controller as unknown as ServiceWorker, token),
      ).toBe(false);
    }
    expect(controller.messages).toHaveLength(0);
  });

  it("survives a redundant controller rejecting the pull", () => {
    const controller = new FakeWorker(null);
    controller.throwsOnPost = true;

    expect(
      requestPendingShare(
        controller as unknown as ServiceWorker,
        "b".repeat(32),
      ),
    ).toBe(false);
  });
});

describe("waiting update activation", () => {
  it("reports busy without messaging the waiting worker when work is active", async () => {
    const active = new FakeWorker(readyState());
    const waiting = new FakeWorker(waitingState());
    const harness = installHarness(active);
    harness.registration.waiting = waiting;
    let idle = true;
    const client = createClient({ isIdle: () => idle });

    await expect(client.gate()).resolves.toEqual({
      controlsEnabled: true,
      offlineState: "ready",
    });
    idle = false;

    expect(client.activateWaitingUpdate()).toEqual({ status: "busy" });
    expect(waiting.messages).not.toContainEqual({
      type: "BEGIN_UPDATE_COORDINATION",
    });
  });

  it("reports started after messaging an idle waiting worker", async () => {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState());
    const waiting = new FakeWorker(waitingState());
    const harness = installHarness(active);
    harness.registration.waiting = waiting;
    const client = createClient();

    await client.gate();

    expect(client.activateWaitingUpdate()).toEqual({ status: "started" });
    expect(waiting.messages).toContainEqual({
      type: "BEGIN_UPDATE_COORDINATION",
    });
  });

  it.each(["scan", "reader recovery", "prepare in progress"] as const)(
    "checks an unanswered update request while preserving %s",
    async (situation) => {
      vi.useFakeTimers();
      const active = new FakeWorker(readyState());
      const harness = installHarness(active);
      const waiting = new FakeWorker(waitingState());
      harness.registration.waiting = waiting;
      const onState = vi.fn();
      const onLockChange = vi.fn();
      let idle = true;
      const client = createClient({
        onState, onLockChange, isIdle: () => idle,
        decoderSmoke: async () => situation !== "reader recovery",
      });
      await client.gate();
      expect(client.activateWaitingUpdate()).toEqual({ status: "started" });
      onState.mockClear();
      onLockChange.mockClear();
      if (situation === "scan") idle = false;
      if (situation === "prepare in progress") {
        waiting.response = { ...waitingState(), transactionState: "preparing" };
      }
      await vi.advanceTimersByTimeAsync(2_000);
      if (situation === "prepare in progress") {
        expect(waiting.messages).toContainEqual({ type: "JOIN_UPDATE_STATE", loadedRelease: RELEASE });
        expect(onLockChange.mock.calls.every(([locked]) => locked)).toBe(true);
        expect(client.activateWaitingUpdate()).toEqual({ status: "busy" });
        return;
      }
      if (situation === "scan") {
        expect(onLockChange).toHaveBeenNthCalledWith(1, true, true, false);
        expect(onLockChange).toHaveBeenLastCalledWith(false, false, false);
        expect(onState).toHaveBeenLastCalledWith("ready", true);
        idle = true;
      } else {
        expect(onLockChange.mock.calls.every(([locked]) => locked)).toBe(true);
        expect(onLockChange).toHaveBeenLastCalledWith(true, false, true);
        expect(onState).toHaveBeenLastCalledWith("update-failed", true);
      }
      expect(client.activateWaitingUpdate()).toEqual({ status: "started" });
    },
  );

  it("restores a deferred waiting update as unlocked and retryable", async () => {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState());
    const waiting = new FakeWorker(waitingState());
    const harness = installHarness(active);
    harness.registration.waiting = waiting;
    const locks: boolean[] = [];
    const states: OfflineState[] = [];
    const client = createClient({
      onLockChange: (locked) => locks.push(locked),
      onState: (state) => states.push(state),
    });
    const nonce = "a".repeat(32);
    const release = waitingState().releaseId;

    await client.gate();
    const message = harness.workerHandlers.get("message");
    expect(message).toBeDefined();
    locks.length = 0;
    states.length = 0;
    expect(client.activateWaitingUpdate()).toEqual({ status: "started" });
    message?.({
      data: { type: "PREPARE_UPDATE", nonce, release },
      source: waiting,
    });
    expect(locks.at(-1)).toBe(true);
    expect(waiting.messages).toContainEqual({ type: "READY", nonce, release });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledOnce();
    expect(locks).not.toContain(false);

    message?.({
      data: { type: "RELEASE_UPDATE_PREPARE", nonce, release },
      source: waiting,
    });

    await vi.waitFor(() => expect(states.at(-1)).toBe("ready"));
    expect(states).not.toContain("update-failed");
    expect(locks.at(-1)).toBe(false);
    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledTimes(2);
    expect(client.activateWaitingUpdate()).toEqual({ status: "started" });
    expect(
      waiting.messages.filter((entry) => entry.type === "BEGIN_UPDATE_COORDINATION"),
    ).toHaveLength(2);
  });

  it("releases the prepare lease when the requesting worker went redundant", async () => {
    // A worker that goes redundant between posting PREPARE_UPDATE and this
    // task being dispatched throws InvalidStateError from postMessage. The
    // lease is taken and published before the reply, so an escaping exception
    // left every control disabled for the whole lease window with nothing able
    // to release it: a redundant worker can never send RELEASE_UPDATE_PREPARE.
    const active = new FakeWorker(readyState());
    const waiting = new FakeWorker(waitingState());
    waiting.state = "installed";
    const harness = installHarness(active);
    harness.registration.waiting = waiting;
    const locks: boolean[] = [];
    const client = createClient({
      onLockChange: (locked) => locks.push(locked),
    });
    const nonce = "b".repeat(32);
    const release = waitingState().releaseId;

    await client.gate();
    const message = harness.workerHandlers.get("message");
    expect(message).toBeDefined();
    locks.length = 0;

    waiting.throwsOnPost = true;
    expect(() =>
      message?.({
        data: { type: "PREPARE_UPDATE", nonce, release },
        source: waiting,
      }),
    ).not.toThrow();
    expect(locks.at(-1) ?? false).toBe(false);
  });

  it("keeps the active cache retry when the requesting worker immediately disappears", async () => {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState(false));
    const harness = installHarness(active);
    const onState = vi.fn();
    const client = createClient({ onState });
    await client.gate();
    const waiting = new FakeWorker(waitingState());
    waiting.throwsOnPost = true;
    harness.workerHandlers.get("message")!({
      data: { type: "PREPARE_UPDATE", nonce: "a".repeat(32), release: waitingState().releaseId },
      source: waiting,
    });
    active.response = readyState();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onState).toHaveBeenLastCalledWith("ready", false);
    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledTimes(2);
  });

  it("retains update-failed for a genuine activation failure", async () => {
    const active = new FakeWorker(readyState());
    const waiting = new FakeWorker(waitingState());
    const harness = installHarness(active);
    harness.registration.waiting = waiting;
    const locks: boolean[] = [];
    const states: OfflineState[] = [];
    const client = createClient({
      onLockChange: (locked) => locks.push(locked),
      onState: (state) => states.push(state),
    });
    const nonce = "b".repeat(32);
    const release = waitingState().releaseId;

    await client.gate();
    const message = harness.workerHandlers.get("message");
    expect(message).toBeDefined();
    locks.length = 0;
    states.length = 0;
    message?.({
      data: { type: "PREPARE_UPDATE", nonce, release },
      source: waiting,
    });
    expect(locks.at(-1)).toBe(true);

    message?.({
      data: { type: "ACTIVATION_FAILED", nonce, release },
      source: waiting,
    });

    await vi.waitFor(() => expect(states.at(-1)).toBe("update-failed"));
    expect(locks.at(-1)).toBe(false);
  });

  it.each(["removed", "replaced", "changed during check"] as const)(
    "rechecks a failed prepare immediately when its worker was %s",
    async (change) => {
      vi.useFakeTimers();
      const active = new FakeWorker(readyState());
      const waiting = new FakeWorker(waitingState());
      const replacement = new FakeWorker({ ...waitingState(), releaseId: `v0.3.0+${"3".repeat(40)}` });
      const harness = installHarness(active);
      harness.registration.waiting = waiting;
      const onState = vi.fn();
      const onLockChange = vi.fn();
      const decoderSmoke = vi.fn(async () => true);
      const client = createClient({ onState, onLockChange, decoderSmoke });
      await client.gate();
      onLockChange.mockClear();
      const message = harness.workerHandlers.get("message")!;
      const nonce = "b".repeat(32);
      const release = waitingState().releaseId;
      message({ data: { type: "PREPARE_UPDATE", nonce, release }, source: waiting });
      if (change === "changed during check") waiting.responseDelayMs = 100;
      else harness.registration.waiting = change === "removed" ? null : replacement;
      message({ data: { type: "ACTIVATION_FAILED", nonce, release }, source: waiting });
      if (change === "changed during check") harness.registration.waiting = replacement;
      await vi.advanceTimersByTimeAsync(100);
      expect(decoderSmoke).toHaveBeenCalledTimes(2);
      expect(onLockChange.mock.calls.filter(([locked]) => !locked)).toHaveLength(1);
      expect(onLockChange).toHaveBeenLastCalledWith(false, false, false);
      expect(onState).toHaveBeenLastCalledWith("ready", change !== "removed");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(onState).toHaveBeenCalledTimes(2);
      expect(harness.storage.size).toBe(0);
    },
  );

  it.each(["before", "during"] as const)("honors activation %s the failure check", async (timing) => {
    vi.useFakeTimers();
    const harness = installHarness(new FakeWorker(readyState()));
    const waiting = new FakeWorker(waitingState());
    harness.registration.waiting = waiting;
    const reload = vi.fn();
    const onLockChange = vi.fn();
    const client = createClient({ reload, onLockChange });
    await client.gate();
    onLockChange.mockClear();
    const message = harness.workerHandlers.get("message")!;
    const nonce = "b".repeat(32);
    const release = waitingState().releaseId;
    message({ data: { type: "PREPARE_UPDATE", nonce, release }, source: waiting });
    const failed = () => message({ data: { type: "ACTIVATION_FAILED", nonce, release }, source: waiting });
    if (timing === "during") failed();
    harness.registration.waiting = null;
    harness.registration.active = waiting;
    if (timing === "before") failed();
    await vi.advanceTimersByTimeAsync(500);
    expect(onLockChange.mock.calls.every(([locked]) => locked)).toBe(true);
    expect(reload).toHaveBeenCalledOnce();
    expect(harness.storage.get("qrwarden-update-check")).toBe(release);
  });

  it("does not retry lease reconciliation forever when workers stop responding", async () => {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState());
    const waiting = new FakeWorker(waitingState());
    const harness = installHarness(active);
    harness.registration.waiting = waiting;
    const reload = vi.fn();
    const client = createClient({ reload });
    const nonce = "c".repeat(32);
    const release = waitingState().releaseId;

    await client.gate();
    const message = harness.workerHandlers.get("message");
    message?.({
      data: { type: "PREPARE_UPDATE", nonce, release },
      source: waiting,
    });
    active.response = null;
    waiting.response = null;
    message?.({
      data: { type: "ACTIVATION_COMMITTED", nonce, release },
      source: waiting,
    });

    await vi.advanceTimersByTimeAsync(32_000);

    expect(reload).toHaveBeenCalledOnce();
    expect(harness.storage.get("qrwarden-update-check")).toBe(release);
  });

  it("does not mark an unresponsive failed activation as committed", async () => {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState());
    const waiting = new FakeWorker(waitingState());
    const harness = installHarness(active);
    harness.registration.waiting = waiting;
    const locks: boolean[] = [];
    const states: OfflineState[] = [];
    const reload = vi.fn();
    const client = createClient({
      onLockChange: (locked) => locks.push(locked),
      onState: (state) => states.push(state),
      reload,
    });
    const nonce = "d".repeat(32);
    const release = waitingState().releaseId;

    await client.gate();
    const message = harness.workerHandlers.get("message");
    message?.({
      data: { type: "PREPARE_UPDATE", nonce, release },
      source: waiting,
    });
    active.response = null;
    waiting.response = null;
    message?.({
      data: { type: "ACTIVATION_FAILED", nonce, release },
      source: waiting,
    });

    await vi.advanceTimersByTimeAsync(62_000);

    expect(reload).not.toHaveBeenCalled();
    expect(harness.storage.has("qrwarden-update-check")).toBe(false);
    expect(states.at(-1)).toBe("update-failed");
    expect(locks.at(-1)).toBe(false);
  });

  it("keeps an unknown unresponsive lease locked without writing a marker", async () => {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState());
    const waiting = new FakeWorker(waitingState());
    const harness = installHarness(active);
    harness.registration.waiting = waiting;
    const locks: boolean[] = [];
    const states: OfflineState[] = [];
    const dropReport = vi.fn();
    const reload = vi.fn();
    const client = createClient({
      onLockChange: (locked) => locks.push(locked),
      onState: (state) => states.push(state),
      dropReport,
      reload,
    });
    const nonce = "e".repeat(32);
    const release = waitingState().releaseId;

    await client.gate();
    const message = harness.workerHandlers.get("message");
    message?.({
      data: { type: "PREPARE_UPDATE", nonce, release },
      source: waiting,
    });
    active.response = null;
    waiting.response = null;

    await vi.advanceTimersByTimeAsync(62_000);

    expect(reload).not.toHaveBeenCalled();
    expect(harness.storage.has("qrwarden-update-check")).toBe(false);
    expect(dropReport).toHaveBeenCalledOnce();
    expect(states.at(-1)).toBe("update-failed");
    expect(locks.at(-1)).toBe(true);

    active.response = readyState();
    waiting.response = waitingState();
    message?.({
      data: { type: "ACTIVATION_FAILED", nonce, release },
      source: waiting,
    });
    await vi.waitFor(() => expect(locks.at(-1)).toBe(false));
    states.length = 0;
    harness.windowHandlers.get("pageshow")?.({ persisted: true });
    await vi.waitFor(() => expect(states.at(-1)).toBe("ready"));
    expect(locks.at(-1)).toBe(false);
  });

  it.each(["silent workers", "lost registration", "a late reader check"] as const)(
    "keeps manual recovery visible after an unresolved lease with %s",
    async (failure) => {
      vi.useFakeTimers();
      const active = new FakeWorker(readyState());
      const waiting = new FakeWorker(waitingState());
      const harness = installHarness(active);
      harness.registration.waiting = waiting;
      const onLockChange = vi.fn();
      const onState = vi.fn();
      const decoderSmoke = vi.fn(async () => true);
      const client = createClient({ onLockChange, onState, decoderSmoke });
      await client.gate();
      const message = harness.workerHandlers.get("message")!;
      const nonce = "e".repeat(32);
      const release = waitingState().releaseId;
      message({ data: { type: "PREPARE_UPDATE", nonce, release }, source: waiting });
      await vi.advanceTimersByTimeAsync(59_000);
      if (failure === "a late reader check") {
        decoderSmoke.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
          setTimeout(() => resolve(true), 4_000);
        }));
        message({ data: { type: "CACHE_VERIFICATION_COMPLETE", release: RELEASE }, source: active });
        await vi.advanceTimersByTimeAsync(0);
        expect(decoderSmoke).toHaveBeenCalledTimes(2);
      }
      if (failure === "lost registration") {
        harness.serviceWorkers.getRegistration.mockRejectedValueOnce(new Error("Unavailable"));
        harness.documentHandlers.get("visibilitychange")!({});
      } else {
        active.response = null;
      }
      await vi.advanceTimersByTimeAsync(4_000);
      expect(onState).toHaveBeenLastCalledWith("update-failed", false);

      // Cache readiness says nothing about the outcome of this lease.
      active.response = readyState();
      message({ data: { type: "CACHE_VERIFICATION_COMPLETE", release: RELEASE }, source: active });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(onState).toHaveBeenLastCalledWith("update-failed", false);
      expect(onLockChange).toHaveBeenLastCalledWith(true, false, false);
      expect(client.activateWaitingUpdate()).toEqual({ status: "busy" });

      message({ data: { type: "RELEASE_UPDATE_PREPARE", nonce, release }, source: waiting });
      await vi.advanceTimersByTimeAsync(0);
      expect(onState).toHaveBeenLastCalledWith("ready", true);
      expect(onLockChange).toHaveBeenLastCalledWith(false, false, false);
    },
  );

  it.each(["ACTIVATION_FAILED", "ACTIVATION_COMMITTED"] as const)(
    "honors %s if registration lookup fails while holding a lease",
    async (outcome) => {
      vi.useFakeTimers();
      const active = new FakeWorker(readyState());
      const waiting = new FakeWorker(waitingState());
      const harness = installHarness(active);
      harness.registration.waiting = waiting;
      const onLockChange = vi.fn();
      const reload = vi.fn();
      const client = createClient({ onLockChange, reload });
      await client.gate();
      const message = harness.workerHandlers.get("message")!;
      const nonce = "d".repeat(32);
      const release = waitingState().releaseId;
      message({ data: { type: "PREPARE_UPDATE", nonce, release }, source: waiting });
      harness.serviceWorkers.getRegistration.mockRejectedValueOnce(new Error("Unavailable"));
      harness.documentHandlers.get("visibilitychange")!({});
      await vi.advanceTimersByTimeAsync(0);
      message({ data: { type: outcome, nonce, release }, source: waiting });
      await vi.advanceTimersByTimeAsync(30_000);
      if (outcome === "ACTIVATION_COMMITTED") {
        expect(reload).toHaveBeenCalledOnce();
        expect(harness.storage.get("qrwarden-update-check")).toBe(release);
        expect(onLockChange).toHaveBeenLastCalledWith(true, false, false);
      } else {
        expect(reload).not.toHaveBeenCalled();
        expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledTimes(3);
        expect(onLockChange).toHaveBeenLastCalledWith(false, false, false);
      }
    },
  );

  it("does not let stale lease reconciliation release a newer lease", async () => {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState());
    const waiting = new FakeWorker(waitingState());
    const harness = installHarness(active);
    harness.registration.waiting = waiting;
    const locks: boolean[] = [];
    const states: OfflineState[] = [];
    const client = createClient({
      onLockChange: (locked) => locks.push(locked),
      onState: (state) => states.push(state),
    });
    const firstNonce = "f".repeat(32);
    const secondNonce = "0".repeat(32);
    const release = waitingState().releaseId;

    await client.gate();
    const message = harness.workerHandlers.get("message");
    message?.({
      data: { type: "PREPARE_UPDATE", nonce: firstNonce, release },
      source: waiting,
    });
    active.responseDelayMs = 1_000;
    waiting.responseDelayMs = 1_000;
    message?.({
      data: { type: "ACTIVATION_FAILED", nonce: firstNonce, release },
      source: waiting,
    });
    message?.({
      data: { type: "RELEASE_UPDATE_PREPARE", nonce: firstNonce, release },
      source: waiting,
    });
    message?.({
      data: { type: "PREPARE_UPDATE", nonce: secondNonce, release },
      source: waiting,
    });
    locks.length = 0;
    states.length = 0;

    await vi.advanceTimersByTimeAsync(1_000);

    expect(locks).not.toContain(false);
    expect(states).not.toContain("update-failed");
  });

  it("reports unavailable and reconciles when no waiting worker remains", async () => {
    const active = new FakeWorker(readyState());
    const waiting = new FakeWorker(waitingState());
    const harness = installHarness(active);
    harness.registration.waiting = waiting;
    const onState = vi.fn();
    const client = createClient({ onState });

    await client.gate();
    harness.registration.waiting = null;

    expect(client.activateWaitingUpdate()).toEqual({ status: "unavailable" });
    await vi.waitFor(() => expect(onState).toHaveBeenLastCalledWith("ready", false));
    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledTimes(2);
  });

  it("reports unavailable and reconciles when the waiting worker rejects the message", async () => {
    const active = new FakeWorker(readyState());
    const waiting = new FakeWorker(waitingState());
    const harness = installHarness(active);
    harness.registration.waiting = waiting;
    const onState = vi.fn();
    const client = createClient({ onState });

    await client.gate();
    waiting.throwsOnPost = true;

    expect(client.activateWaitingUpdate()).toEqual({ status: "unavailable" });
    harness.registration.waiting = null;
    await vi.waitFor(() => expect(onState).toHaveBeenLastCalledWith("ready", false));
    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledTimes(2);
  });
});

it("does not cancel a busy scanner when another tab abandons its prepare", async () => {
  const active = new FakeWorker(readyState());
  const waiting = new FakeWorker(waitingState());
  const harness = installHarness(active);
  harness.registration.waiting = waiting;
  const locks: [boolean, boolean][] = [];
  const client = createClient({
    isIdle: () => false,
    onLockChange: (locked, keep) => locks.push([locked, keep]),
  });
  await client.gate();
  locks.length = 0;
  const message = harness.workerHandlers.get("message")!;
  const nonce = "a".repeat(32);
  const release = waitingState().releaseId;
  message({ data: { type: "PREPARE_UPDATE", nonce, release }, source: waiting });
  expect(waiting.messages).toContainEqual({ type: "BUSY", nonce, release });
  message({ data: { type: "RELEASE_UPDATE_PREPARE", nonce, release }, source: waiting });
  expect(locks).toEqual([[true, true]]);
  await vi.waitFor(() => expect(locks.at(-1)).toEqual([false, false]));
});

describe("foreground verification with a finished result", () => {
  async function reviewedTab() {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState());
    const harness = installHarness(active);
    let reviewing = false;
    const dropReport = vi.fn(() => { reviewing = false; });
    const onLockChange = vi.fn();
    const onState = vi.fn();
    const reload = vi.fn();
    const decoderSmoke = vi.fn<ServiceWorkerClientOptions["decoderSmoke"]>().mockResolvedValue(true);
    const client = createClient({
      isIdle: () => !reviewing,
      hasReport: () => reviewing,
      dropReport, onLockChange, onState, reload, decoderSmoke,
    });
    await client.gate();
    reviewing = true;
    decoderSmoke.mockClear();
    onLockChange.mockClear();
    onState.mockClear();
    const foreground = () => harness.documentHandlers.get("visibilitychange")!({});
    return { client, harness, active, foreground, decoderSmoke, onLockChange, onState, dropReport, reload };
  }

  it("retries one transient reader failure under the same uninterrupted lock", async () => {
    const { foreground, decoderSmoke, onLockChange, onState, dropReport } = await reviewedTab();
    decoderSmoke.mockResolvedValueOnce(false);
    foreground();
    expect(onLockChange).toHaveBeenCalledExactlyOnceWith(true, false, false);
    await vi.advanceTimersByTimeAsync(0);
    expect(decoderSmoke).toHaveBeenCalledTimes(2);
    expect(onLockChange.mock.calls).toEqual([[true, false, false], [false, false, false]]);
    expect(onState).toHaveBeenCalledExactlyOnceWith("ready", false);
    expect(dropReport).not.toHaveBeenCalled();
  });

  it("parks a result after three silent queries and restarts a fresh gate only on request", async () => {
    const { client, harness, active, foreground, decoderSmoke, onLockChange, onState, dropReport } = await reviewedTab();
    active.response = null;
    foreground();
    await vi.advanceTimersByTimeAsync(7_000);
    expect(onState).toHaveBeenLastCalledWith("update-failed", false);
    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledTimes(4); // startup + three attempts
    active.response = readyState();
    foreground();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(decoderSmoke).not.toHaveBeenCalled();
    expect(onLockChange.mock.calls.every(([locked]) => locked)).toBe(true);
    client.retryReportVerification();
    client.retryReportVerification();
    expect(onState).toHaveBeenLastCalledWith("preparing", false);
    await vi.advanceTimersByTimeAsync(0);
    expect(decoderSmoke).toHaveBeenCalledOnce();
    expect(onLockChange).toHaveBeenLastCalledWith(false, false, false);
    expect(onState).toHaveBeenLastCalledWith("ready", false);
    expect(dropReport).not.toHaveBeenCalled();
  });

  it.each(["timeout", "rejection"])("keeps the result locked through a registration %s", async (failure) => {
    const { client, harness, foreground, onState, onLockChange, dropReport } = await reviewedTab();
    if (failure === "timeout") harness.serviceWorkers.getRegistration.mockReturnValueOnce(new Promise(() => {}));
    else harness.serviceWorkers.getRegistration.mockRejectedValueOnce(new Error("lookup unavailable"));
    foreground();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onState).toHaveBeenLastCalledWith("update-failed", false);
    expect(onLockChange.mock.calls.every(([locked]) => locked)).toBe(true);
    client.retryReportVerification();
    await vi.advanceTimersByTimeAsync(0);
    expect(onState).toHaveBeenLastCalledWith("ready", false);
    expect(onLockChange).toHaveBeenLastCalledWith(false, false, false);
    expect(dropReport).not.toHaveBeenCalled();
  });

  it("does not let a controller-free fallback or incomplete cache bypass a failed reader", async () => {
    const { client, harness, active, foreground, decoderSmoke, onState, onLockChange, dropReport } = await reviewedTab();
    decoderSmoke.mockResolvedValue(false);
    foreground();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(decoderSmoke).toHaveBeenCalledTimes(2);
    expect(onState).toHaveBeenLastCalledWith("update-failed", false);
    harness.serviceWorkers.controller = null;
    harness.serviceWorkers.getRegistration.mockRejectedValueOnce(new Error("lookup unavailable"));
    client.retryReportVerification();
    await vi.advanceTimersByTimeAsync(0);
    expect(onState).toHaveBeenLastCalledWith("update-failed", false);
    harness.serviceWorkers.controller = active;
    active.response = failedCacheState();
    client.retryReportVerification();
    await vi.advanceTimersByTimeAsync(0);
    expect(decoderSmoke).toHaveBeenCalledTimes(4);
    expect(onState).toHaveBeenLastCalledWith("update-failed", false);
    expect(onLockChange.mock.calls.every(([locked]) => locked)).toBe(true);
    decoderSmoke.mockResolvedValue(true);
    client.retryReportVerification();
    await vi.advanceTimersByTimeAsync(0);
    expect(onLockChange).toHaveBeenLastCalledWith(false, false, false);
    expect(onState).toHaveBeenLastCalledWith("incomplete", false);
    expect(dropReport).not.toHaveBeenCalled();
  });

  it("vetoes an update while paused and allows recovery installation after explicit clearing", async () => {
    const { client, harness, foreground, decoderSmoke, dropReport, onLockChange } = await reviewedTab();
    const waiting = new FakeWorker(waitingState());
    harness.registration.waiting = waiting;
    decoderSmoke.mockResolvedValue(false);
    foreground();
    await vi.advanceTimersByTimeAsync(0);
    expect(onLockChange).toHaveBeenLastCalledWith(true, false, true);
    expect(dropReport).not.toHaveBeenCalled();
    const nonce = "a".repeat(32);
    const release = waitingState().releaseId;
    harness.workerHandlers.get("message")!({ data: { type: "PREPARE_UPDATE", nonce, release }, source: waiting });
    expect(waiting.messages).toContainEqual({ type: "BUSY", nonce, release });
    expect(client.activateWaitingUpdate()).toEqual({ status: "busy" });
    dropReport();
    client.retryReportVerification();
    expect(client.activateWaitingUpdate()).toEqual({ status: "started" });
    expect(onLockChange.mock.calls.every(([locked]) => locked)).toBe(true);
  });

  it.each(["initial", "retry"])("discards an incompatible decoder on the %s attempt", async (attempt) => {
    const { client, foreground, decoderSmoke, dropReport, onLockChange } = await reviewedTab();
    if (attempt === "retry") decoderSmoke.mockResolvedValueOnce(false);
    decoderSmoke.mockResolvedValueOnce("identity-mismatch");
    foreground();
    await vi.advanceTimersByTimeAsync(0);
    expect(dropReport).toHaveBeenCalledOnce();
    client.retryReportVerification();
    await vi.advanceTimersByTimeAsync(0);
    expect(decoderSmoke).toHaveBeenCalledTimes(attempt === "retry" ? 2 : 1);
    expect(onLockChange.mock.calls.every(([locked]) => locked)).toBe(true);
  });

  it("discards a result if either worker proves a different release while its peer stays silent", async () => {
    const { harness, foreground, dropReport, decoderSmoke, onLockChange } = await reviewedTab();
    harness.registration.active = new FakeWorker(waitingState());
    harness.serviceWorkers.controller = new FakeWorker(null);
    foreground();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(dropReport).toHaveBeenCalledOnce();
    expect(decoderSmoke).not.toHaveBeenCalled();
    expect(onLockChange.mock.calls.every(([locked]) => locked)).toBe(true);
  });

  it.each(["active", "controller"] as const)(
    "keeps the report locked when the %s slot disappears and recovers when it returns", async (slot) => {
      const { client, harness, active, foreground, decoderSmoke, dropReport, reload, onState, onLockChange } = await reviewedTab();
      if (slot === "active") harness.registration.active = null;
      else harness.serviceWorkers.controller = null;
      foreground();
      await vi.advanceTimersByTimeAsync(0);
      expect(onState).toHaveBeenLastCalledWith("update-failed", false);
      expect(onLockChange.mock.calls.every(([locked]) => locked)).toBe(true);
      expect(decoderSmoke).not.toHaveBeenCalled();
      expect(reload).not.toHaveBeenCalled();
      harness.registration.active = active;
      harness.serviceWorkers.controller = active;
      client.retryReportVerification();
      await vi.advanceTimersByTimeAsync(0);
      expect(onLockChange).toHaveBeenLastCalledWith(false, false, false);
      expect(decoderSmoke).toHaveBeenCalledOnce();
      expect(dropReport).not.toHaveBeenCalled();
    },
  );

  it("requires serving worker identifiers but ignores an unidentified waiting worker", async () => {
    const { client, harness, active, foreground, decoderSmoke, dropReport, reload, onState, onLockChange } = await reviewedTab();
    active.response = { ...readyState(), releaseId: "" };
    harness.registration.waiting = new FakeWorker({ ...waitingState(), releaseId: "" });
    foreground();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onState).toHaveBeenLastCalledWith("update-failed", false);
    expect(onLockChange.mock.calls.every(([locked]) => locked)).toBe(true);
    expect(decoderSmoke).not.toHaveBeenCalled();
    active.response = readyState();
    client.retryReportVerification();
    await vi.advanceTimersByTimeAsync(0);
    expect(decoderSmoke).toHaveBeenCalledOnce();
    expect(onState).toHaveBeenLastCalledWith("ready", false);
    expect(onLockChange).toHaveBeenLastCalledWith(false, false, false);
    expect(reload).not.toHaveBeenCalled();
    expect(dropReport).not.toHaveBeenCalled();
  });

  it("rejects a stale retry when another release takes control, even if the reader passes", async () => {
    const { harness, foreground, decoderSmoke, dropReport, reload, onLockChange } = await reviewedTab();
    const other = new FakeWorker(waitingState());
    decoderSmoke.mockResolvedValueOnce(false).mockImplementationOnce(async () => {
      harness.serviceWorkers.controller = other;
      harness.registration.active = other;
      return true;
    });
    foreground();
    await vi.advanceTimersByTimeAsync(0);
    expect(dropReport).toHaveBeenCalledOnce();
    expect(reload).toHaveBeenCalledOnce();
    expect(harness.storage.get("qrwarden-update-check")).toBe(waitingState().releaseId);
    expect(onLockChange.mock.calls.every(([locked]) => locked)).toBe(true);
  });

  it("still requires a successful reader if a waiting worker appears during a failed check", async () => {
    const { harness, active, foreground, decoderSmoke, onState, dropReport, onLockChange } = await reviewedTab();
    decoderSmoke.mockImplementationOnce(async () => {
      harness.registration.waiting = new FakeWorker(waitingState());
      active.response = failedCacheState();
      return false;
    });
    foreground();
    await vi.advanceTimersByTimeAsync(0);
    expect(decoderSmoke).toHaveBeenCalledTimes(2);
    expect(onLockChange.mock.calls.slice(0, -1).every(([locked]) => locked)).toBe(true);
    expect(onLockChange).toHaveBeenLastCalledWith(false, false, false);
    expect(onState).toHaveBeenLastCalledWith("incomplete", true);
    expect(dropReport).not.toHaveBeenCalled();
  });

  it("never retains a result or retries a failed reader during post-update verification", async () => {
    const { harness, foreground, decoderSmoke, dropReport, onLockChange } = await reviewedTab();
    harness.storage.set("qrwarden-update-check", RELEASE);
    decoderSmoke.mockResolvedValue(false);
    foreground();
    await vi.advanceTimersByTimeAsync(0);
    expect(decoderSmoke).toHaveBeenCalledOnce();
    expect(dropReport).toHaveBeenCalledOnce();
    expect(harness.storage.get("qrwarden-update-check")).toBe(RELEASE);
    expect(onLockChange.mock.calls.every(([locked]) => locked)).toBe(true);
  });
});

describe("cache verification while a scanner is busy", () => {
  function busyTab() {
    const active = new FakeWorker(readyState());
    const harness = installHarness(active);
    const locks: [boolean, boolean][] = [];
    const dropReport = vi.fn();
    const client = createClient({
      isIdle: () => false,
      dropReport,
      onLockChange: (locked, keep) => locks.push([locked, keep]),
    });
    const rechecked = () => harness.workerHandlers.get("message")!({
      data: { type: "CACHE_VERIFICATION_COMPLETE", release: RELEASE }, source: active,
    });
    return { active, harness, locks, client, rechecked, dropReport };
  }

  it.each(["RELEASE_UPDATE_PREPARE", "NO_ACTIVE_PREPARE", "ACTIVATION_FAILED"] as const)(
    "keeps the work that vetoes a concurrent prepare through %s",
    async (outcome) => {
      vi.useFakeTimers();
      const { client, locks, rechecked, harness, dropReport } = busyTab();
      await client.gate();
      locks.length = 0;
      const waiting = new FakeWorker({ ...waitingState(), transactionState: "preparing" });
      harness.registration.waiting = waiting;
      const message = harness.workerHandlers.get("message")!;
      const nonce = "a".repeat(32);
      const release = waitingState().releaseId;
      rechecked();
      await vi.advanceTimersByTimeAsync(0);
      expect(waiting.messages).toContainEqual({ type: "JOIN_UPDATE_STATE", loadedRelease: RELEASE });
      expect(locks.every(([locked, keep]) => locked && keep)).toBe(true);
      if (outcome !== "NO_ACTIVE_PREPARE") {
        message({ data: { type: "PREPARE_UPDATE", nonce, release }, source: waiting });
        expect(waiting.messages).toContainEqual({ type: "BUSY", nonce, release });
      }
      waiting.response = waitingState();
      message({
        data: outcome === "NO_ACTIVE_PREPARE" ? { type: outcome, release } : { type: outcome, nonce, release },
        source: waiting,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(locks.at(-1)).toEqual([false, false]);
      expect(locks.slice(0, -1).every(([locked, keep]) => locked && keep)).toBe(true);
      expect(dropReport).not.toHaveBeenCalled();
    },
  );

  it("keeps a BUSY vote made before the waiting worker's state query returns", async () => {
    vi.useFakeTimers();
    const { client, locks, rechecked, harness, dropReport } = busyTab();
    await client.gate();
    locks.length = 0;
    const waiting = new FakeWorker({ ...waitingState(), transactionState: "preparing" });
    waiting.responseDelayMs = 100;
    harness.registration.waiting = waiting;
    const message = harness.workerHandlers.get("message")!;
    const nonce = "a".repeat(32);
    const release = waitingState().releaseId;
    rechecked();
    await vi.advanceTimersByTimeAsync(50);
    message({ data: { type: "PREPARE_UPDATE", nonce, release }, source: waiting });
    expect(waiting.messages).toContainEqual({ type: "BUSY", nonce, release });
    waiting.response = waitingState();
    message({ data: { type: "RELEASE_UPDATE_PREPARE", nonce, release }, source: waiting });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(locks.at(-1)).toEqual([false, false]);
    expect(locks.slice(0, -1).every(([locked, keep]) => locked && keep)).toBe(true);
    expect(dropReport).not.toHaveBeenCalled();
  });

  it("recovers without unlocking over an unanswered join", async () => {
    vi.useFakeTimers();
    const active = new FakeWorker(readyState());
    const harness = installHarness(active);
    const waiting = new FakeWorker({ ...waitingState(), transactionState: "preparing" });
    harness.registration.waiting = waiting;
    const onLockChange = vi.fn();
    const client = createClient({ onLockChange });
    await expect(client.gate()).resolves.toEqual({ controlsEnabled: false, offlineState: "preparing" });
    expect(client.activateWaitingUpdate()).toEqual({ status: "busy" });
    waiting.response = waitingState();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(onLockChange).toHaveBeenLastCalledWith(false, false, false);
    expect(client.activateWaitingUpdate()).toEqual({ status: "started" });
  });

  it("keeps actions locked across coalesced checks without discarding a scan", async () => {
    const { client, locks, rechecked, harness, dropReport } = busyTab();
    await client.gate();
    locks.length = 0;
    rechecked();
    rechecked();
    expect(locks).toEqual([[true, true], [true, true]]);
    await vi.waitFor(() => expect(locks.at(-1)).toEqual([false, false]));
    expect(harness.serviceWorkers.getRegistration).toHaveBeenCalledTimes(3);
    expect(locks.slice(0, -1).every(([locked, keep]) => locked && keep)).toBe(true);
    expect(dropReport).not.toHaveBeenCalled();
  });

  it("never relaxes a controller change because a same-release check followed it", async () => {
    const { client, locks, rechecked, harness } = busyTab();
    await client.gate();
    locks.length = 0;
    rechecked();
    harness.workerHandlers.get("controllerchange")!({});
    rechecked();
    expect(locks.at(-1)).toEqual([true, false]);
    await vi.waitFor(() => expect(locks.at(-1)).toEqual([false, false]));
    expect(locks.slice(1, -1).every(([locked, keep]) => locked && !keep)).toBe(true);
  });

  it.each(["active", "controller"] as const)(
    "retires an unfinished scan or chooser when only the %s worker proves a release mismatch",
    async (mismatch) => {
      vi.useFakeTimers();
      const { active: controller, client, locks, harness, dropReport } = busyTab();
      // A pending cache check already has a scan-preserving retry scheduled.
      controller.response = readyState(false);
      await client.gate();
      locks.length = 0;
      const active = new FakeWorker(waitingState());
      harness.registration.active = active;
      controller.response = waitingState();
      const unavailable = mismatch === "active" ? controller : active;
      unavailable.throwsOnPost = true;
      harness.workerHandlers.get("message")!({
        data: { type: "NO_ACTIVE_PREPARE", release: waitingState().releaseId },
        source: new FakeWorker(waitingState()),
      });
      expect(locks).toEqual([[true, true]]);
      await vi.advanceTimersByTimeAsync(0);
      expect(dropReport).toHaveBeenCalledOnce();
      expect(locks.at(-1)).toEqual([true, false]);

      // The retry may unlock the scanner, never resume the retired work.
      harness.registration.active = controller;
      controller.throwsOnPost = false;
      controller.response = readyState();
      await vi.advanceTimersByTimeAsync(500);
      expect(locks.slice(1, -1).every(([locked, keep]) => locked && !keep)).toBe(true);
      expect(locks.at(-1)).toEqual([false, false]);
      expect(dropReport).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(["success", "controller change", "exhaustion"] as const)(
    "keeps a busy scan during bounded query retries until %s",
    async (outcome) => {
      vi.useFakeTimers();
      const { active, client, locks, rechecked, harness, dropReport } = busyTab();
      await client.gate();
      locks.length = 0;
      active.response = null;
      rechecked();
      await vi.advanceTimersByTimeAsync(4_500);
      expect(locks.length).toBeGreaterThan(1);
      expect(locks.every(([locked, keep]) => locked && keep)).toBe(true);
      expect(dropReport).not.toHaveBeenCalled();
      if (outcome !== "exhaustion") active.response = readyState();
      if (outcome === "controller change") {
        harness.workerHandlers.get("controllerchange")!({});
        expect(locks.at(-1)).toEqual([true, false]);
      }
      await vi.advanceTimersByTimeAsync(2_500);
      if (outcome === "exhaustion") {
        expect(locks.at(-1)).toEqual([true, false]);
        expect(dropReport).toHaveBeenCalledOnce();
      } else {
        expect(locks.at(-1)).toEqual([false, false]);
        if (outcome === "success") expect(locks).not.toContainEqual([true, false]);
        expect(dropReport).not.toHaveBeenCalled();
      }
    },
  );

  it("also preserves a scan when a pending cache check needs a timed retry", async () => {
    vi.useFakeTimers();
    const { active, client, locks, dropReport } = busyTab();
    active.response = readyState(false);
    await expect(client.gate()).resolves.toEqual({ controlsEnabled: true, offlineState: "preparing" });
    active.response = readyState();
    locks.length = 0;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(locks).toEqual([[true, true], [false, false]]);
    expect(dropReport).not.toHaveBeenCalled();
  });

  it("still cancels unfinished work when the reader check fails", async () => {
    const active = new FakeWorker(readyState());
    const harness = installHarness(active);
    const dropReport = vi.fn();
    const decoderSmoke = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    const client = createClient({ isIdle: () => false, dropReport, decoderSmoke });
    await client.gate();
    harness.workerHandlers.get("message")!({
      data: { type: "CACHE_VERIFICATION_COMPLETE", release: RELEASE }, source: active,
    });
    await vi.waitFor(() => expect(dropReport).toHaveBeenCalledTimes(1));
  });
});
