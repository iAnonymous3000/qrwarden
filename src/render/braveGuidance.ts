/**
 * Brave on iOS masquerades as Safari in its user agent but injects an async
 * `navigator.brave.isBrave()` marker. iOS grants the camera to the Brave app
 * as a whole, and Brave has no per-site permission UI, so a denied app-level
 * permission is the dominant "camera never prompts" failure there. Detection
 * only ever adds one guidance sentence; it grants no capability.
 */

interface BraveMarker {
  readonly isBrave?: () => Promise<unknown>;
}

export interface BraveNavigatorLike {
  readonly userAgent: string;
  readonly maxTouchPoints?: number;
  readonly brave?: BraveMarker;
}

// Desktop-mode iPadOS can send the same Safari string as macOS, without
// "Mobile". Multi-touch helps choose instructions only, never permissions.
export function isIosUserAgent(userAgent: string, maxTouchPoints = 0): boolean {
  if (/iPhone|iPad|iPod/u.test(userAgent)) return true;
  if (!/\bMacintosh\b/u.test(userAgent)) return false;
  return /\bMobile\b/u.test(userAgent) ||
    (Number.isSafeInteger(maxTouchPoints) && maxTouchPoints > 1 &&
      /\bAppleWebKit\//u.test(userAgent) && !/\b(?:Chrome|Chromium|Edg|Firefox)\//u.test(userAgent));
}

export async function detectBraveIos(
  navigatorLike: BraveNavigatorLike,
): Promise<boolean> {
  try {
    if (!isIosUserAgent(navigatorLike.userAgent, navigatorLike.maxTouchPoints)) return false;
    const marker = navigatorLike.brave;
    return typeof marker?.isBrave === "function" && (await marker.isBrave()) === true;
  } catch {
    return false;
  }
}
