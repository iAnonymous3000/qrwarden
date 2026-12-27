import { expect, test, type Page, type Request } from "@playwright/test";

declare global {
  interface Window {
    qrwardenTestStream(canvas: HTMLCanvasElement, fps: number, observer?: {
      draw(count: number): void;
      stop(): void;
    }): MediaStream;
  }
}

// A one-pixel change between near-whites can disappear during video conversion.
// Give each captured frame visible motion while leaving the codes stationary.
// The scanner still consumes the browser's actual video presentation counters.
export async function installCanvasStream(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let current: MediaStreamTrack | undefined;
    window.qrwardenTestStream = (canvas, fps, observer) => {
      const context = canvas.getContext("2d", { alpha: false })!;
      const stream = canvas.captureStream(fps);
      const track = stream.getVideoTracks()[0]!;
      current = track;
      document.body.dataset.camera = "running";
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      let draws = 0;
      const timer = window.setInterval(() => {
        if (track.readyState === "ended") {
          clearInterval(timer);
          observer?.stop();
          if (track === current) {
            document.body.dataset.cameraDraws = String(draws);
            document.body.dataset.camera = "stopped";
          }
          return;
        }
        // The centered image leaves at least 80 pixels above the codes.
        context.fillStyle = "white";
        context.fillRect(0, 0, canvas.width, 32);
        context.fillStyle = "black";
        context.fillRect(8 + (24 * draws++) % (canvas.width - 32), 8, 16, 16);
        observer?.draw(draws);
      }, 1000 / fps);
      return stream;
    };
  });
}

// Observe the real worker boundary, including rejected and intermediate frames.
// Record counts only. A screenshot test alone would miss a briefly drawn image.
export async function watchSelectionTransfers(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.Worker = class extends Worker {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        this.addEventListener("message", ({ data }: MessageEvent<{
          type: string; outcome?: { kind: string; width: number; height: number };
        }>) => {
          const { outcome } = data;
          if (data.type !== "result") return;
          const log = document.body.dataset;
          if (outcome?.kind === "no-result") log.misses = String(Number(log.misses ?? 0) + 1);
          if (outcome?.kind !== "selection") return;
          log.selections = String(Number(log.selections ?? 0) + 1);
          if (Object.keys(outcome).sort().join(",") !== "detections,height,kind,width" ||
              !Number.isSafeInteger(outcome.width) || !Number.isSafeInteger(outcome.height)) {
            log.unexpectedTransfer = "yes";
          }
        });
      }
    };
  });
}

async function firstControlSnapshot(page: Page): Promise<unknown> {
  const evaluation = page.evaluate(async () => {
    const worker = (value: ServiceWorker | null): { scriptURL: string; state: ServiceWorkerState } | null =>
      value === null ? null : { scriptURL: value.scriptURL, state: value.state };
    let registration: unknown;
    try {
      const result = await Promise.race([
        navigator.serviceWorker.getRegistration().then((value) => ({ kind: "value" as const, value })),
        new Promise<{ kind: "timeout" }>((resolve) => {
          window.setTimeout(() => resolve({ kind: "timeout" }), 1_000);
        }),
      ]);
      registration = result.kind === "timeout"
        ? { kind: "timeout" }
        : {
            kind: "value",
            active: worker(result.value?.active ?? null),
            installing: worker(result.value?.installing ?? null),
            waiting: worker(result.value?.waiting ?? null),
          };
    } catch (error) {
      registration = {
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      };
    }
    const strip = document.querySelector<HTMLElement>(".offline-strip");
    return {
      href: window.location.href,
      documentReadyState: document.readyState,
      visibilityState: document.visibilityState,
      online: navigator.onLine,
      controller: worker(navigator.serviceWorker.controller),
      registration,
      offlineStrip: strip === null
        ? null
        : { className: strip.className, text: strip.textContent?.trim() ?? "" },
      fileInputDisabled: document.querySelector<HTMLInputElement>('input[type="file"]')?.disabled ?? null,
    };
  }).catch((error: unknown) => ({
    evaluationError: error instanceof Error ? error.message : String(error),
  }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      evaluation,
      new Promise<{ evaluationTimeout: true }>((resolve) => {
        timer = setTimeout(() => resolve({ evaluationTimeout: true }), 2_000);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Settles a first visit before a flow begins: the freshly installed service
 * worker must take control of the page (via clients.claim() or its fallback
 * reload) and the release gate must unlock. Interacting earlier races that
 * handoff, which closes open dialogs and briefly disables controls when it
 * lands mid-flow. The poll tolerates the fallback reload destroying the
 * evaluation context.
 *
 * Startup-state tests (locked shell, blocked storage, denied registration,
 * offline cold-launch) must NOT use this helper — the unsettled states are
 * what they assert.
 */
export async function gotoControlled(page: Page, url = "/"): Promise<void> {
  const pageErrors: string[] = [];
  const requestFailures: Array<{ url: string; errorText: string | null }> = [];
  const onPageError = (error: Error): void => {
    pageErrors.push(error.message);
  };
  const onRequestFailed = (request: Request): void => {
    requestFailures.push({
      url: request.url(),
      errorText: request.failure()?.errorText ?? null,
    });
  };
  page.on("pageerror", onPageError);
  page.on("requestfailed", onRequestFailed);

  try {
    await page.goto(url);
    // A cold first install fetches and verifies the whole precache before the
    // worker can claim the page. The inner deadline is a wedged-worker
    // backstop, and the retained snapshot below records which lifecycle slot
    // stalled.
    //
    // A per-test timeout does not replace this bounded controller check: the
    // poll owns its own failure and diagnostic boundary.
    await expect
      .poll(
        () =>
          page
            .evaluate(() => navigator.serviceWorker.controller !== null)
            .catch(() => false),
        { timeout: 75_000 },
      )
      .toBe(true);
    await expect(page.locator('input[type="file"]').first()).toBeEnabled({
      timeout: 20_000,
    });
  } catch (error) {
    await test.info().attach("goto-controlled-failure.json", {
      body: JSON.stringify({
        snapshot: await firstControlSnapshot(page),
        pageErrors,
        requestFailures,
      }, null, 2),
      contentType: "application/json",
    });
    throw error;
  } finally {
    page.off("pageerror", onPageError);
    page.off("requestfailed", onRequestFailed);
  }
}
