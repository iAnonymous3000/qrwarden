/**
 * A timer, the media clock and even a successful canvas draw can all advance
 * while the camera preview is frozen. Prefer a compositor notification. On
 * older engines, only count frames the player has actually presented.
 * The caller supplies the stall deadline and cancels on stream changes.
 */
export function nextPresentation(
  video: HTMLVideoElement,
  track: MediaStreamTrack,
  previous: number,
  pollInterval: number,
  signal: AbortSignal,
): Promise<number> {
  return new Promise((resolve, reject) => {
    let callback: number | null = null;
    let timer: number | null = null;
    function cleanup(): void {
      if (callback !== null) video.cancelVideoFrameCallback(callback);
      if (timer !== null) window.clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
    function onAbort(): void {
      cleanup();
      reject(signal.reason);
    }
    function observe(count: number): boolean {
      if (signal.aborted) return true;
      if (track.readyState === "ended" || video.ended || video.error) {
        cleanup();
        reject(new DOMException("Camera stopped", "NotReadableError"));
        return true;
      }
      if (
        track.muted || video.paused || video.readyState < 2 ||
        video.videoWidth === 0 || video.videoHeight === 0 ||
        !Number.isSafeInteger(count) || count <= previous
      ) return false;
      cleanup();
      resolve(count);
      return true;
    }
    function onFrame(_now: number, metadata: VideoFrameCallbackMetadata): void {
      callback = null;
      if (!observe(metadata.presentedFrames)) requestFrame();
    }
    function requestFrame(): void {
      try {
        callback = video.requestVideoFrameCallback(onFrame);
      } catch (error) {
        cleanup();
        reject(error);
      }
    }
    function poll(): void {
      timer = null;
      try {
        const { totalVideoFrames, droppedVideoFrames } = video.getVideoPlaybackQuality();
        if (!observe(totalVideoFrames - droppedVideoFrames)) {
          timer = window.setTimeout(poll, pollInterval);
        }
      } catch (error) {
        cleanup();
        reject(error);
      }
    }

    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    if (
      typeof video.requestVideoFrameCallback === "function" &&
      typeof video.cancelVideoFrameCallback === "function"
    ) {
      requestFrame();
    } else {
      poll();
    }
  });
}
