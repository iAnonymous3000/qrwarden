import { requestPendingShare } from "./client";
import { readShareDeliveryMessage, type SharePayload } from "./protocol";
import { acceptsLegacyShares, shareAdmissionRejectionFromUrl, sharePendingTokenFromUrl } from "./shareToken";

// The worker allows 10 seconds for parsing and 5 for client lookup. Allow
// another 5 for message delivery, without assuming the worker stayed alive.
const DELIVERY_TIMEOUT_MS = 20_000;

export interface ShareDelivery {
  readonly pending: boolean;
  discard(): void;
}

/** Receive a legacy share only after App has subscribed to intake events. */
export function startShareDelivery(
  release: string,
  publish: (payload: SharePayload) => void,
): ShareDelivery {
  const workers = navigator.serviceWorker;
  const startup = new URL(window.location.href);
  const legacy = acceptsLegacyShares(startup.origin);
  const rejection = shareAdmissionRejectionFromUrl(startup);
  let token = sharePendingTokenFromUrl(startup);
  const redirected = token !== null;
  let marker = redirected || rejection !== null ? startup.search : null;
  let timeout: number | undefined;

  const clearMarker = (): void => {
    // Preserve any fragment change made while waiting for first control.
    if (marker === null) return;
    const original = marker;
    marker = null;
    const current = new URL(window.location.href);
    if (current.search !== original) return;
    current.search = "";
    try {
      history.replaceState(history.state, "", current);
    } catch {
      // A restricted history API must not prevent recovery or start a
      // navigation. The marker contains no image data and is single-use.
    }
  };

  function pull(): void {
    if (token !== null && requestPendingShare(workers?.controller ?? null, token)) {
      workers?.removeEventListener("controllerchange", pull);
      clearMarker();
    }
  }

  function discard(): void {
    if (token === null) return;
    token = null;
    window.clearTimeout(timeout);
    workers?.removeEventListener("controllerchange", pull);
    workers?.removeEventListener("message", receive);
    clearMarker();
  }

  function receive(event: MessageEvent<unknown>): void {
    const message = readShareDeliveryMessage(event.data, release);
    if (message === null || (redirected && token === null)) return;
    // A share redirect owns exactly one delivery. Push, pull and timeout
    // race for it. A late reply must never start another scan after recovery.
    discard();
    publish(message.type === "SHARED_IMAGE"
      ? { kind: "image", file: message.file }
      : { kind: "rejected", reason: message.reason });
  }

  if (legacy) workers?.addEventListener("message", receive);
  // addEventListener alone does not enable buffered client messages.
  try {
    workers?.startMessages?.();
  } catch {
    // A startup queue failure must not abort rendering or the timeout.
  }
  if (!legacy) {
    token = null;
    clearMarker();
  } else if (rejection !== null) {
    clearMarker();
    publish({ kind: "rejected", reason: rejection });
  } else if (token !== null) {
    const unavailable = (): void => {
      if (token === null) return;
      discard();
      publish({ kind: "rejected", reason: "unreadable" });
    };
    if (workers === undefined) unavailable();
    else {
      timeout = window.setTimeout(unavailable, DELIVERY_TIMEOUT_MS);
      // Missing or redundant control may resolve during the first claim.
      workers.addEventListener("controllerchange", pull);
      pull();
    }
  }

  return { get pending() { return token !== null; }, discard };
}
