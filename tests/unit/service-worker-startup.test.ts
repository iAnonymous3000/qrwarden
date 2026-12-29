import type { VNode } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppProps, AppStatusDetail } from "../../src/render/App";
import { startShareDelivery } from "../../src/sw/shareDelivery";

const { render } = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock("preact", async (original) => ({
  ...await original<typeof import("preact")>(),
  render,
}));
vi.mock("../../src/render/App", () => ({ App: () => null }));
vi.mock("../../src/render/theme", () => ({ createBrowserThemeController: () => ({}) }));
vi.mock("../../src/app/trustedScripts", () => ({
  initializeTrustedWorkerScripts: () => ({}),
  createQrwardenModuleWorker: vi.fn(),
}));

const RELEASE = "current-release";
const TOKEN = "1".repeat(32);
const SHARE = `/?share-pending=${TOKEN}`;

function startup(path: string) {
  vi.resetModules();
  const location = new URL(path, "https://qrwarden.pages.dev/");
  const history = {
    state: null,
    replaceState: vi.fn((_state: unknown, _title: string, url: URL) => {
      location.href = url.href;
    }),
  };
  const startupHelp = { remove: vi.fn() };
  const controller = { postMessage: vi.fn() };
  const workers = Object.assign(new EventTarget(), {
    controller: controller as typeof controller | null,
    startMessages: vi.fn(),
  });
  const deliver = (data: unknown) => workers.dispatchEvent(new MessageEvent("message", { data }));
  const details: AppStatusDetail[] = [];
  render.mockImplementation((vnode: VNode<AppProps>) => {
    vnode.props.statusEvents.addEventListener("status", (event) => {
      details.push((event as CustomEvent<AppStatusDetail>).detail);
    });
  });
  vi.stubGlobal("__QRWARDEN_RELEASE_ID__", RELEASE);
  vi.stubGlobal("__QRWARDEN_SIGNING_PUBLIC_KEY__", "");
  vi.stubGlobal("__QRWARDEN_SIGNING_FINGERPRINT__", "");
  vi.stubGlobal("__QRWARDEN_DNS_KEY_OWNER__", "");
  vi.stubGlobal("__QRWARDEN_SOURCE_REPOSITORY__", null);
  vi.stubGlobal("location", location);
  vi.stubGlobal("history", history);
  vi.stubGlobal("navigator", { serviceWorker: workers });
  vi.stubGlobal("window", { location, setTimeout, clearTimeout });
  vi.stubGlobal("document", {
    getElementById: (id: string) => id === "startup" ? startupHelp : id === "app" ? {} : null,
  });
  return { location, history, startupHelp, workers, controller, deliver, details };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("document startup and recovery", () => {
  it.each(["/", "/index.html?source=shortcut"])("retires script-free help only after mounting at %s", async (path) => {
    const { startupHelp, workers } = startup(path);
    await import("../../src/main");
    expect(render).toHaveBeenCalledBefore(workers.startMessages);
    expect(workers.startMessages).toHaveBeenCalledBefore(startupHelp.remove);
    expect(startupHelp.remove).toHaveBeenCalledOnce();
  });

  it("leaves the fallback and pending share untouched if mounting fails", async () => {
    const { startupHelp, controller, history } = startup(SHARE);
    render.mockImplementationOnce(() => { throw new Error("Failed mount"); });
    await expect(import("../../src/main")).rejects.toThrow("Failed mount");
    expect(startupHelp.remove).not.toHaveBeenCalled();
    expect(controller.postMessage).not.toHaveBeenCalled();
    expect(history.replaceState).not.toHaveBeenCalled();
  });

  it("leaves recovery available instead of mounting an uncoordinated shell", async () => {
    const { startupHelp } = startup("/other");
    await expect(import("../../src/main")).rejects.toThrow("Unsupported application path");
    expect(render).not.toHaveBeenCalled();
    expect(startupHelp.remove).not.toHaveBeenCalled();
  });

  it("keeps a rejected share visible when history writes are blocked", async () => {
    const { startupHelp, history, details } = startup("/?share-rejected=busy");
    history.replaceState.mockImplementation(() => { throw new DOMException("Blocked", "SecurityError"); });
    await import("../../src/main");
    expect(startupHelp.remove).toHaveBeenCalledOnce();
    expect(details).toContainEqual({ shareRejected: "busy" });
  });

  it("receives a buffered push after mount with no later pull or rejection", async () => {
    vi.useFakeTimers();
    const { controller, workers, details, deliver, location } = startup(SHARE);
    const file = new File(["a"], "shared.png", { type: "image/png" });
    workers.startMessages.mockImplementation(() => deliver({ type: "SHARED_IMAGE", release: RELEASE, file }));
    await import("../../src/main");
    expect(controller.postMessage).not.toHaveBeenCalled();
    expect(location.search).toBe("");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(details.filter((detail) => detail.shareRejected || detail.sharedImage)).toEqual([{ sharedImage: file }]);
  });

  it("prevents update activation before a posted pull reaches App's intake queue", async () => {
    vi.useFakeTimers();
    vi.stubEnv("DEV", false);
    const { deliver } = startup(SHARE);
    render.mockImplementationOnce((vnode: VNode<AppProps>) => {
      // App itself has no queued work until the worker replies.
      vnode.props.bridge.isIdle = () => true;
    });
    await import("../../src/main");
    const app = render.mock.calls[0]![0] as VNode<AppProps>;
    const worker = app.props.serviceWorker!;
    await worker.gate();
    expect(worker.activateWaitingUpdate()).toEqual({ status: "busy" });
    deliver({ type: "SHARE_REJECTED", release: RELEASE, reason: "unreadable" });
    expect(worker.activateWaitingUpdate()).toEqual({ status: "unavailable" });
  });
});

describe("pending share ownership", () => {
  it.each([SHARE, "/?share-rejected=busy", "/", "/?unrelated"])("ignores legacy deliveries on a new origin at %s", async (path) => {
    vi.useFakeTimers();
    const { location, workers, controller, deliver } = startup("https://new.example" + path + "#keep");
    const publish = vi.fn();
    const delivery = startShareDelivery(RELEASE, publish);
    expect(delivery.pending).toBe(false);
    expect(location.href).toBe("https://new.example" + (path === "/?unrelated" ? path : "/") + "#keep");
    expect(workers.startMessages).toHaveBeenCalledOnce();
    workers.dispatchEvent(new Event("controllerchange"));
    deliver({ type: "SHARED_IMAGE", release: RELEASE, file: new File(["a"], "ignored.png") });
    deliver({ type: "SHARE_REJECTED", release: RELEASE, reason: "busy" });
    await vi.advanceTimersByTimeAsync(20_001);
    expect(controller.postMessage).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("offers immediate recovery when this browser cannot receive a share", () => {
    const { location } = startup(SHARE);
    vi.stubGlobal("navigator", {});
    const publish = vi.fn();
    const delivery = startShareDelivery(RELEASE, publish);
    expect(delivery.pending).toBe(false);
    expect(publish).toHaveBeenCalledExactlyOnceWith({ kind: "rejected", reason: "unreadable" });
    expect(location.search).toBe("");
  });

  it("turns a silent, restarted worker into a single recovery and ignores late replies", async () => {
    vi.useFakeTimers();
    const { controller, deliver, location } = startup(SHARE);
    const publish = vi.fn();
    const delivery = startShareDelivery(RELEASE, publish);
    expect(delivery.pending).toBe(true);
    expect(controller.postMessage).toHaveBeenCalledExactlyOnceWith({ type: "PULL_SHARED_IMAGE", token: TOKEN });
    expect(location.search).toBe("");
    deliver({ type: "SHARE_REJECTED", reason: "busy", release: "another-release" });
    await vi.advanceTimersByTimeAsync(19_999);
    expect(publish).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(delivery.pending).toBe(false);
    deliver({ type: "SHARED_IMAGE", release: RELEASE, file: new File(["a"], "late.png") });
    expect(publish).toHaveBeenCalledExactlyOnceWith({ kind: "rejected", reason: "unreadable" });
  });

  it.each(["absent", "redundant"] as const)("retries on first control after an %s controller", async (initial) => {
    vi.useFakeTimers();
    const { controller, workers, deliver, location } = startup(SHARE);
    if (initial === "absent") workers.controller = null;
    else controller.postMessage.mockImplementationOnce(() => { throw new DOMException("Redundant", "InvalidStateError"); });
    const publish = vi.fn();
    const delivery = startShareDelivery(RELEASE, publish);
    expect(location.search).toContain(TOKEN);
    const replacement = { postMessage: vi.fn() };
    workers.controller = replacement;
    workers.dispatchEvent(new Event("controllerchange"));
    workers.dispatchEvent(new Event("controllerchange"));
    expect(replacement.postMessage).toHaveBeenCalledExactlyOnceWith({ type: "PULL_SHARED_IMAGE", token: TOKEN });
    expect(location.search).toBe("");
    await vi.advanceTimersByTimeAsync(15_000);
    const file = new File(["a"], "shared.png");
    deliver({ type: "SHARED_IMAGE", release: RELEASE, file });
    deliver({ type: "SHARE_REJECTED", release: RELEASE, reason: "busy" });
    expect(delivery.pending).toBe(false);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(publish).toHaveBeenCalledExactlyOnceWith({ kind: "image", file });
  });

  it("retires a pending capability on release failure even if history cleanup fails", async () => {
    vi.useFakeTimers();
    const { history, deliver } = startup(SHARE);
    history.replaceState.mockImplementation(() => { throw new DOMException("Blocked", "SecurityError"); });
    const publish = vi.fn();
    const delivery = startShareDelivery(RELEASE, publish);
    delivery.discard();
    deliver({ type: "SHARED_IMAGE", release: RELEASE, file: new File(["a"], "late.png") });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(delivery.pending).toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });

  it("leaves ordinary URLs and independent unmarked deliveries alone", async () => {
    vi.useFakeTimers();
    const { controller, history, deliver } = startup(`${SHARE}&extra=1`);
    const publish = vi.fn();
    const delivery = startShareDelivery(RELEASE, publish);
    expect(delivery.pending).toBe(false);
    expect(controller.postMessage).not.toHaveBeenCalled();
    expect(history.replaceState).not.toHaveBeenCalled();
    deliver({ type: "SHARE_REJECTED", release: RELEASE, reason: "busy" });
    deliver({ type: "SHARE_REJECTED", release: RELEASE, reason: "too-large" });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(publish).toHaveBeenCalledTimes(2);
  });
});
