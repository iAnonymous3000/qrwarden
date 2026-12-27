import { COPY } from "../copy";
import { isIosUserAgent } from "./braveGuidance";

export interface InstallGuidance {
  readonly heading: string;
  readonly body: string;
  readonly kind: "installed" | "ios" | "mac-safari" | "firefox-windows" | "tested-browser" | "unavailable";
}

const TAB_GUIDANCE: InstallGuidance = Object.freeze({
  heading: COPY.installUnavailableHeading,
  body: COPY.installUnavailable,
  kind: "unavailable",
});

// The browser and the installed window may have the same user agent.
// Neither signal tells us whether storage will survive a new session.
export function isInstalledWindow(): boolean {
  return window.matchMedia?.("(display-mode: standalone)").matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function detectInstallGuidance(
  userAgent: string,
  alreadyInstalled: boolean,
  maxTouchPoints = 0,
): InstallGuidance {
  // An installed app window needs no install steps, and its user agent is
  // identical to the browser tab's, so the caller passes the display-mode
  // signal explicitly.
  if (alreadyInstalled) {
    return {
      heading: COPY.installInstalledHeading,
      body: COPY.installInstalled,
      kind: "installed",
    };
  }
  // Android WebViews advertise a browser user agent but expose no browser
  // menu or install UI, so browser guidance would be impossible to follow.
  if (/; wv\)/u.test(userAgent)) return TAB_GUIDANCE;
  if (isIosUserAgent(userAgent, maxTouchPoints)) {
    return {
      heading: COPY.installIphoneHeading,
      body: COPY.installIphone,
      kind: "ios",
    };
  }
  // The Windows UA doesn't identify a Microsoft Store build or a private
  // window. State both version floors and condition installation on the UI.
  if (/\bWindows NT\b/u.test(userAgent) && /\bFirefox\b/u.test(userAgent)) {
    const major = Number(/\bFirefox\/([1-9]\d*)(?:\.\d+)*$/u.exec(userAgent)?.[1]);
    if (
      !Number.isSafeInteger(major) || major < 143 ||
      /\b(?:Android|Macintosh|Mobile|Chrome|Chromium|Edg|Safari|OPR)\b/u.test(userAgent)
    ) return TAB_GUIDANCE;
    return {
      heading: COPY.installFirefoxWindowsHeading,
      body: COPY.installFirefoxWindows,
      kind: "firefox-windows",
    };
  }
  if (
    /Macintosh/u.test(userAgent) &&
    /Safari/u.test(userAgent) &&
    !/Chrome|Chromium|CriOS|Edg|OPR/u.test(userAgent)
  ) {
    return {
      heading: COPY.installMacHeading,
      body: COPY.installMac,
      kind: "mac-safari",
    };
  }
  if (/Android|Chrome|Chromium|CriOS|Edg(?:A|iOS)?\//u.test(userAgent)) {
    return {
      heading: COPY.installTestedHeading,
      body: COPY.installTested,
      kind: "tested-browser",
    };
  }
  return TAB_GUIDANCE;
}
