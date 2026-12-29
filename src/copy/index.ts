import type { AnalysisSignalCode, PayloadKind } from "../analyzer/types";
import type { SelectionPosition } from "../app/selection";

export interface SignalGlossaryCopy {
  readonly title: string;
  readonly explanation: string;
}

export const COPY = Object.freeze({
  brand: "QRWarden",
  tagline: "Scan. Inspect. Decide.",
  primaryMessage: "Inspect a QR code",
  privacyStatement: "Scans stay in this browser. The camera and image picker work without uploading your images.",
  noReviewHeading: "Check the address.",
  noReviewBody: "Match the full site name to an address you already trust.",
  subdomainNote: "Familiar words at the start can be misleading. Check the full site name.",
  openingDisabledHeading: "Opening is disabled.",
  userInfoBody:
    "The site starts after @. Login text before the @ sign can look like a site you know.",
  unavailableLinkBody: "QRWarden can’t check the complete address. See the details below.",
  reviewHeading: "Review before opening.",
  reviewBody: (count: number): string =>
    `${count} ${count === 1 ? "detail" : "details"} to review`,
  sharedSuffixNote: (suffix: string) =>
    `Sites under ${suffix} may be managed separately. Check the full name.`,
  exampleNote: "This site name is reserved for examples. Check why it’s here.",
  loopbackNote: "This link points back to this device. It could reach a service running here.",
  reviewReasons: Object.freeze({
    "forbidden-authority-character": "The site name, login or port contains a hidden or control character.",
    "malformed-web-url": "This looks like a web link, but QRWarden couldn’t read a complete address.",
    "partial-address": "This link is too long for the preview.",
    "incomplete-report": "Some details didn’t fit in this report. You can’t review the entire link.",
    "unverifiable-host-form": "QRWarden couldn’t check this name for letters that look alike.",
    "confusable-label": "Some characters in this site name look like other letters or numbers. Check the spelling.",
    "mixed-scripts": "The writing in this name is unusual or mixes alphabets. Check each part carefully.",
    "material-browser-rewrite": "Your browser would change the address in the code. Check the full address before opening.",
    "hidden-character": "The code contains characters you might not see. Check how the address would open.",
    "link-shortener": "This site has been used for short links. The code doesn’t tell us where you’ll end up.",
    "embedded-address": "This link may contain another address.",
    "http": "This link uses HTTP. Someone on the network could read or change what you receive.",
    "local-or-special-destination": "This address is reserved for special use or a local network. Check why it’s here.",
    "ip-address": "The code gives a network address instead of a site name. Check that you recognize it.",
    "non-default-port": "This link uses an unusual port. It may reach a different service on the same site.",
  }),
  inspectionNotes: Object.freeze({
    "wifi": "QRWarden won’t join this network.",
    "contact": "QRWarden won’t add this contact or open its links.",
    "calendar": "QRWarden won’t add this event to your calendar.",
    "email": "QRWarden won’t send an email or open a mail app.",
    "sms": "QRWarden won’t send a message.",
    "telephone": "QRWarden won’t place a call.",
    "payment": "QRWarden won’t start a payment. The recipient and amount haven’t been verified.",
    "geo": "QRWarden won’t open a map or request your location.",
    "otp": "Keep this code private. It may let someone generate sign-in codes.",
    "dpp": "QRWarden won’t set up a device or join a network.",
    "custom-uri": "This could be an instruction for another app. QRWarden won’t run it.",
  }),
  reviewNotice: "You’ll see the full address before deciding.",
  inspectOnlyHeading: "For inspection only",
  inspectOnlyBody: "QRWarden only displays this content. You choose what to copy.",
  rawBytesHeading: "Encoding could not be confirmed.",
  rawBytesBody:
    "QRWarden supports Latin-1, Shift JIS and UTF-8. It couldn’t confirm a text reading for this code. You can inspect the bytes in hexadecimal below.",
  emptyHeading: "Empty QR code.",
  emptyBody: "This QR code does not contain any data.",
  launchNotice: "Opening sends the full address to your browser or another app.",
  offlineLimitations: "QRWarden hasn’t checked the site, its owner or its certificate. Any site can redirect you, even without a short-link warning. The look-alike check skips names written entirely in ASCII. Check for substitutions like 0 in place of o.",
  openLink: "Open link",
  continueToLink: "Review link…",
  confirmHeading: "Open this link?",
  confirmBody: "We can’t tell who runs it. It may redirect you to another site.",
  confirmFullUrlLabel: "Complete address",
  scrollAddress: "Scroll to read",
  cancel: "Cancel",
  scanAnother: "Scan again",
  chooseImage: "Choose an image",
  retryCamera: "Try camera again",
  resumeScanning: "Resume scanning",
  tryAnotherCode: "Try another code",
  revealWarning: "Sensitive content may be visible to people nearby.",
  clipboardWarning:
    "Your operating system or cloud clipboard may share copied content with other devices or apps.",
  copied: "Displayed text copied.",
  summaryCopied: "Redacted summary copied.",
  copyWaiting: "Waiting for the clipboard. Check browser permissions if this continues.",
  copyBusy: "An earlier copy is still pending. Wait before pasting.",
  copyRetry: "Copy again before pasting. The clipboard may still contain the earlier item.",
  copyFailed: "Couldn’t copy. Check clipboard access and try again.",
  noQrHeading: "No QR code found.",
  noQrBody:
    "QRWarden could not find a QR code in this image. Try a sharper image, crop closer to the code, and reduce glare.",
  unsupportedCodeHeading: "No supported code found.",
  unsupportedCodeBody:
    "QRWarden can’t read this format or combine codes split into parts. Ask for the information another way.",
  tooManyHeading: "Too many codes.",
  tooManyBody:
    "QRWarden found at least nine codes. Crop the image, move closer, or scan fewer codes at once.",
  chooseCodeHeading: "Choose a code.",
  chooseAvailableBody: (numbers: readonly number[]) => {
    const choices = new Intl.ListFormat("en-US", { type: "disjunction" }).format(numbers.map(String));
    return `Some codes can’t be read. Choose code\u00a0${choices}. No links will open.`;
  },
  chooseCodeBody: "Choose a number on the map or list. No links will open.",
  choiceClearedBody: "Your code choices were cleared when you left. Scan again to choose a code.",
  timeoutHeading: "Took too long.",
  timeoutBody: "QRWarden couldn’t finish checking this image. Crop around one code, leave a clear border and try again.",
  imageUnconfirmedHeading: "Couldn’t confirm the code.",
  imageUnconfirmedBody:
    "QRWarden detected a code but couldn’t confirm the result. Crop around one code, leave a clear border and try again.",
  imageTooLargeHeading: "Image too large.",
  imageTooLargeBody:
    "Try a smaller image. For a 24 MP photo, crop around one code or zoom in and take a screenshot. Keep a clear border. Limits are 25 MB, 16,777,216 pixels total and 8,192 pixels per side.",
  unsupportedImageHeading: "Unsupported image type.",
  unsupportedImageBody:
    "Use a screenshot or export this image as JPEG, PNG, or WebP.",
  imageUnreadableHeading: "Image unreadable.",
  imageUnreadableBody:
    "Take a screenshot of the code or export a fresh JPEG, PNG, or WebP image. Keep a clear border around the code.",
  chooseOneImageHeading: "Choose one image.",
  chooseOneImageBody: "Use one JPEG, PNG, or WebP image at a time.",
  shareBusyHeading: "Too many shared images.",
  sharePromptHeading: "Read this shared image?",
  sharePromptBody: "Only continue if you just shared an image with QRWarden. We can’t confirm which app or site sent it.",
  shareAccept: "Read shared image",
  shareDiscard: "Discard image",
  shareBusyBody:
    "QRWarden couldn’t accept this share. Choose the image here to read it on this device.",
  shareMultipleFilesBody:
    "More than one image was shared. Choose a single JPEG, PNG or WebP image.",
  shareTooLargeBody:
    "Choose one image of 25 MB or less directly in QRWarden.",
  shareUnsupportedTypeBody:
    "Choose a JPEG, PNG or WebP image. You can also take a screenshot and choose that.",
  shareUnreadableBody:
    "QRWarden couldn’t read the shared image. Try choosing it directly or use a screenshot.",
  imageStoppedHeading: "Image reading stopped.",
  imageStoppedBody:
    "Reading stopped when QRWarden went into the background. Choose the image again to continue.",
  readerStoppedHeading: "Reader stopped.",
  readerStoppedBody:
    "The code reader stopped unexpectedly. Return to the scanner and try again.",
  linkChangedHeading: "Link opening stopped.",
  linkChangedBody:
    "QRWarden could not confirm that this action still matches the result you reviewed. Scan the code again.",
  preparingOfflineHeading: "Preparing offline use.",
  preparingOfflineBody: "You can scan while setup finishes.",
  checkingVersionHeading: "Checking app version.",
  checkingVersionBody: "Wait for this check to finish.",
  readyOfflineHeading: "Ready offline in this tab.",
  readyOfflineInstalled: "Ready offline.",
  privateTabNote: "Keep this tab open in private browsing. A new tab may need an internet connection.",
  offlineIncompleteHeading: "Offline setup incomplete.",
  offlineIncompleteBody:
    "Some app files may be missing. Reload while online to check them, then scan again.",
  updateReadyHeading: "Update ready.",
  updateReadyBody: "Installing reloads all QRWarden tabs. Finish any scans first.",
  updateFailedHeading: "Update or verification failed.",
  updateFailedBody:
    "QRWarden could not finish an update or verify the app files. Reload while online if scanning remains unavailable.",
  reviewPausedBody: "Your result is still here. Check again to unlock it, or clear the result before reloading.",
  retryVerification: "Check again",
  clearResult: "Clear result",
  reloadApp: "Reload app",
  installUpdate: "Install update",
  updateBusyBody: "Finish or leave this screen, then choose Install update.",
  updateStartingBody: "Starting the update…",
  updateDeferredBody:
    "Update paused. Finish any scans in other tabs and try again. If it still waits, close all QRWarden tabs and app windows, then reopen online.",
  updateUnavailableBody:
    "This update is no longer available. QRWarden will check again when scanning and review are idle.",
  cameraUnavailableHeading: "Camera unavailable.",
  cameraUnavailableBody:
    "Camera scanning is not available here. Choose an image instead.",
  cameraAccessHeading: "Camera access needed.",
  cameraAccessBody: "Allow camera access in this site’s browser settings, then try again. On iPhone or iPad, also check Settings → Privacy & Security → Camera. Or choose an image.",
  braveIosCameraBody:
    "Brave detected: iOS grants the camera to the Brave app as a whole. Open Settings → Apps → Brave, allow Camera, then try again.",
  noCameraHeading: "No camera found.",
  noCameraBody:
    "No camera is available on this device. Choose an image instead.",
  cameraStartHeading: "Camera could not start.",
  cameraStartBody:
    "The camera did not respond or could not start. Check camera permission, close other camera apps, try again, or choose an image instead.",
  cameraStoppedHeading: "Camera stopped.",
  cameraStoppedBody:
    "The camera stopped. Tap Resume scanning to start it again.",
  cameraPausedHeading: "Camera paused.",
  cameraPausedBody:
    "Scanning stopped while QRWarden was in the background. Tap Resume scanning to continue.",
  lookingForCode: "Scanning the full camera view…",
  startingCamera: "Starting camera…",
  torchUnavailableBody:
    "Flashlight unavailable. Still scanning.",
  zoomUnavailableBody:
    "Zoom unavailable. Still scanning.",
  switchUnavailableBody:
    "Couldn’t switch. Still using the previous camera.",
  installIphoneHeading: "iPhone or iPad",
  installIphone:
    "Choose Share, then Add to Home Screen. Leave Open as Web App on if you see it. Open QRWarden from your Home Screen while online and wait for Ready offline.",
  installMacHeading: "Safari on Mac",
  installMac:
    "On macOS Sonoma or later, choose File > Add to Dock. Open QRWarden from the Dock while online and wait for Ready offline. On earlier versions, use this tab.",
  installFirefoxWindowsHeading: "Firefox on Windows",
  installFirefoxWindows:
    "To install QRWarden, use the web apps button in the address bar if it appears. This requires a regular window and Firefox 143 or later from Mozilla or 150 or later from the Microsoft Store. You can also use this tab. Open QRWarden online and wait for Ready offline.",
  installTestedHeading: "Install QRWarden",
  installTested: "Look for Install or Add to Home Screen in the browser menu. After installing QRWarden, open the app while online and wait for Ready offline. You can also use this tab.",
  installUnavailableHeading: "Use this tab",
  installUnavailable:
    "You can scan without installing QRWarden. To prepare for offline use, open it while online and wait for Ready offline.",
  installInstalledHeading: "Already installed",
  installInstalled:
    "You’re using the installed app. Wait for Ready offline before disconnecting. If your device clears the app files, reconnect and reopen QRWarden.",
  pasteHint: "Paste or drop an image here",
  signalNeedsReview: "Needs review",
  signalContext: "Context",
  copyOriginal: "Copy original text",
  copyDisplayed: "Copy displayed text",
  emptyField: "(empty)",
  webSummaryNote: "Includes the site name, which can contain a personal ID. Hides logins, paths and parameter values. Dots appear as [.] to discourage automatic links.",
  reportSiteDots: "In site names, [.] means a dot.",
  previewSummary: "Preview summary",
  hidePreview: "Hide preview",
  summaryPreviewLabel: "Text to copy",
  summaryNote: "Includes the type of code and review details. Private fields stay hidden even after you reveal them.",
  imageTypes: "JPEG, PNG or WebP · Up to 25 MB",
  imageDimensions: "Up to 16,777,216 pixels total and 8,192 pixels per side.",
  imageSizeHelp: "For 24 MP photos, crop around one code and leave a clear border.",
  missedCodes: "Other codes can be missed. Crop around one code to check it.",
  missedCameraCodes: "Other codes can be missed. Keep only the code you want in view when you scan.",
  cameraRegion: "Camera view",
  versionFailed:
    "Scanning is paused. Reload online to check the app files. If that fails, try another browser.",
  awaitingCamera: "Allow camera access when prompted.",
  copyReportButton: "Copy redacted summary",
  reportTitle: "QRWarden redacted summary",
  reportAddressSummary: "Redacted address summary",
  reportBeforeAtHidden: "Text before @ was omitted.",
  reportHiddenValue: "(hidden)",
  reportPathSegmentsHidden: (count: number): string =>
    `(${count} ${count === 1 ? "segment" : "segments"} hidden)`,
  reportUrlEntriesHidden: (count: number): string =>
    `(${count} ${count === 1 ? "entry" : "entries"}; names and values hidden)`,
  reportQueryHidden: "(query hidden)",
  reportFragmentHidden: "(fragment hidden)",
  reportKindLabel: "Kind",
  reportStatusLabel: "Status",
  reportSignalsLabel: "Signals",
  reportTruncatedNote: "(value truncated for display)",
  skipToContent: "Skip to content",
  brandHomeLabel: "QRWarden home",
  navInfoLabel: "Information",
  navPrivacy: "Privacy",
  navAbout: "About",
  leaveScanHeading: "Leave this scan?",
  leaveScanBody: "Leaving stops the scan and clears any unfinished choice.",
  leaveShareBody: "Leaving discards this shared image without reading it.",
  stayHere: "Stay here",
  goToPrivacy: "Go to Privacy",
  goToAbout: "Go to About",
  themeToggleLabel: "Dark",
  themeToggleName: "Dark mode",
  themeToLight: "Switch to light mode",
  themeToDark: "Switch to dark mode",
  developmentBuild: "Unsigned development build. For testing only.",
  testBuild: "Test build",
  developmentInstall: "An installed copy still uses this test site. If QRWarden moves to a new address, you’ll need to install it again from there.",
  releaseVerification: "Release signatures let you verify downloaded files. This page can’t verify its own authenticity.",
  heroCopy: "See what’s inside and which site a link names. Nothing opens automatically.",
  sourcePreparing: "Getting ready…",
  sourceCameraTitle: "Scan with camera",
  sourceCameraBody: "Use a code in front of you",
  sourceImageTitle: "Choose an image",
  sourceImageBody: "Use a photo or screenshot",
  readingHeading: "Reading image…",
  readingBody: "The image is being decoded on this device.",
  cameraEyebrow: "Camera scan",
  cameraHeading: "Show one QR code",
  videoPreviewLabel: "Live camera preview",
  cameraSelectLabel: "Camera",
  cameraSelectedAutomatically: "Camera selected automatically",
  zoomLabel: "Zoom",
  flashlight: "Flashlight",
  torchOn: "On",
  torchOff: "Off",
  selectionEyebrow: "Image hidden for privacy",
  selectionCloseup: "Close-up map",
  sameHostDifferentAddress: "Same site, different addresses.",
  rowLabel: "Row",
  columnLabel: "column",
  unsupportedCodeChip: "Can’t read this format",
  positionLabels: Object.freeze<Record<SelectionPosition, string>>({
    "center": "center",
    "left": "left",
    "right": "right",
    "top": "top",
    "bottom": "bottom",
    "top left": "top left",
    "top right": "top right",
    "bottom left": "bottom left",
    "bottom right": "bottom right",
  }),
  codePrefix: "Code",
  chosenCode: (number: number, total: number): string => `Code ${number} of ${total}`,
  domainToCheck: "Main domain",
  unicodeSpelling: "Also written as",
  hostToCheck: "First site",
  hostAfterLogin: "First site · after @",
  originalAddress: "original address",
  addressPreview: "address preview",
  loginWarning: "May show a username or password.",
  addressSummaryLabel: "Address summary",
  redirectCaution: "Unsure? Don’t open it. Find the official site or app another way.",
  signalsHeading: "Details to notice",
  selectedFieldsOnly: "Only selected fields are listed. Reveal the original to check other details.",
  embeddedNotice: "This code may also contain a web address.",
  revealEmbedded: "Reveal site names",
  maskEmbedded: "Hide site names",
  embeddedPrivacy: "These names stay out of the copied summary.",
  contentsHeading: "Decoded contents",
  limitsHeading: "What remains unknown",
  sensitiveChip: "Sensitive",
  reveal: "Reveal",
  mask: "Mask",
  copyField: (label: string): string => `Copy displayed text for ${label}`,
  showField: (label: string): string => `Show ${label}`,
  hideField: (label: string): string => `Hide ${label}`,
  omittedFromDisplay: (omitted: number, total?: number): string =>
    total === undefined
      ? `${omitted} omitted from display.`
      : `${omitted} omitted from display (${total} total).`,
  partialField: (missing?: number): string => missing === undefined
    ? "Copy is unavailable for an incomplete field."
    : `${missing} ${missing === 1 ? "character" : "characters"} omitted. Copy is unavailable for this partial value.`,
  escapedField: "Special characters appear as codes. Copy keeps those codes.",
  lockedFieldDetails: "Details unavailable while the app version is checked.",
  backToScanner: "Back to scanner",
  backToReview: "Back to review",
  backToAbout: "Back to About",
  privacyEyebrow: "Privacy",
  privacyTitle: "What stays on your device",
  privacyNoLookupHeading: "No destination lookup",
  privacyNoLookupBody:
    "QRWarden reads the code using data included in the app. It doesn’t visit the site or check its reputation. Even a familiar name can be misleading.",
  privacyShareHeading:
    "Images from another app",
  privacyShareBody:
    "Open QRWarden and use “Choose an image.” Older installations may still appear in the system Share menu. Using that menu could send the image and its filename to the app host if the browser can’t handle the request locally. Discard any shared image you weren’t expecting.",
  privacyNoHistoryHeading: "No scan history",
  privacyNoHistoryBody:
    "The current scan stays in memory. QRWarden doesn’t add it to a URL, a database or the offline cache. Your browser can keep app files, your theme choice and a temporary version number during updates.",
  privacyHostingHeading: "App hosting traffic",
  privacyHostingBody:
    "Your browser downloads app files and checks for updates, sometimes in the background. The hosting provider can see your IP address, browser information, request time and file names. These requests don’t include scan contents.",
  privacyNetworkReports:
    "On qrwarden.pages.dev, your browser may report any failed request to Cloudflare, including the requested URL. The site asks for reports on all eligible failures and no successful requests. QRWarden doesn’t put scans in app URLs.",
  privacyActionsHeading: "Actions you control",
  privacyActionsBody:
    "Opening a link sends the full address to your browser or another app. Your browser may save it in your browsing history. The site can then receive information about you. Copied text goes to the system clipboard and may sync to other devices.",
  aboutEyebrow: "About",
  aboutTitle: "How QRWarden works",
  aboutLead:
    "QRWarden reads codes on this device and shows which site a web link names first. It can’t tell you if a site is safe.",
  aboutFormats:
    "You can also inspect Micro QR, rMQR, Data Matrix and Aztec codes. QRWarden can miss small or damaged codes. If you see more than one, crop around the code you want and leave a clear border.",
  aboutPayments:
    "Some payment codes, including EMV and SEPA transfer details, can appear as text. QRWarden can’t verify amounts or recipients. Check both in your payment app before paying.",
  aboutLanguage: "The interface is currently available in English only.",
  aboutTrademark: "QR Code is a registered trademark of DENSO WAVE INCORPORATED.",
  glossaryLink: "What each review signal means",
  appearanceHeading: "Appearance",
  appearanceFollowing: (theme: string): string =>
    `Following this device's ${theme} appearance.`,
  appearanceUsing: (theme: string): string => `Using ${theme} mode on this device.`,
  useDeviceSetting: "Use device setting",
  usingDeviceSetting: "Using device setting",
  technicalDetails: "Technical and release details",
  aboutReleaseLabel: "Application release",
  analyzerLabel: "Analyzer",
  aboutPslSnapshotLabel: "PSL snapshot",
  aboutIanaSnapshotLabel: "IANA IP snapshot",
  aboutSpecialUseSnapshotLabel: "IANA special-use domains",
  aboutShortenerReviewLabel: "Oldest link service review",
  aboutUnicodeLabel: "Unicode",
  aboutCodeLicenseLabel: "First-party code license",
  aboutDataLicensesLabel: "Bundled data licenses",
  aboutFingerprintLabel: "Release key fingerprint",
  aboutPublicKeyLabel: "Release public key",
  aboutDnsAnchorLabel: "DNS trust anchor",
  aboutSourceLabel: "Source code and licenses",
  aboutSourceDirections: "Copy this address into a browser to see the source for this build on GitHub.",
  aboutDevSource: "This build has no recorded revision. The project repository is on GitHub.",
  aboutNotices: "Licenses and notices (text file, opens in a new tab)",
  notConfiguredValue: "Not configured in this development build",
  glossaryEyebrow: "Signal glossary",
  glossaryTitle: "What each signal means",
  glossaryLead:
    "Signals describe observable properties of a decoded code. They are evidence to weigh, not a verdict about the destination.",
  footerFacts: "No scan history or analytics",
  footerLicense: "QRWarden · AGPL-3.0-or-later",
  titleCamera: "Camera scan",
  titleReading: "Reading image",
  titleSelection: "Choose a code",
  titleResult: "Inspection result",
  titleError: "Scanning problem",
  titlePrivacy: "Privacy",
  titleAbout: "About",
  titleGlossary: "Signal glossary",
  portLabel: "Port",
  kindLabels: Object.freeze<Record<PayloadKind, string>>({
    "web-url": "Web link",
    wifi: "Wi-Fi details",
    otp: "Sign-in code setup",
    dpp: "Device setup (DPP)",
    contact: "Contact",
    calendar: "Calendar entry",
    email: "Email details",
    sms: "Message details",
    telephone: "Telephone number",
    geo: "Location",
    payment: "Payment data",
    "custom-uri": "Possible app link",
    gs1: "GS1 data",
    "iso-15434": "ISO/IEC 15434 data",
    empty: "Empty QR code",
    text: "Text",
    binary: "Raw bytes",
  }),
  signalGlossary: Object.freeze<Record<AnalysisSignalCode, SignalGlossaryCopy>>({
    "assumed-iso-8859-1": {
      title: "ISO-8859-1 assumed (no ECI marker)",
      explanation:
        "The symbol did not declare an ECI encoding and its bytes were not valid UTF-8, so QRWarden interpreted them as ISO-8859-1. This describes how the text was interpreted, not an encoding declared by the symbol.",
    },
    "idn-hostname": {
      title: "Internationalized domain name",
      explanation:
        "The destination uses characters beyond plain ASCII. That is normal for many languages, so QRWarden shows both the Unicode and ASCII forms; check that the name you recognize matches both.",
    },
    "trailing-dot-host": {
      title: "Trailing-dot host",
      explanation:
        "The host ends with a dot, the explicit DNS root form. Browsers accept it, but links rarely use it and some sites treat the dotted name as a different origin.",
    },
    http: {
      title: "Unencrypted HTTP",
      explanation:
        "The address uses http://, so the connection is not encrypted. Anyone on the network path can read or change the page you would receive.",
    },
    "ip-address": {
      title: "IP-address destination",
      explanation:
        "The destination is a numeric network address instead of a domain name. Public services almost always share names, so a raw address deserves a closer look at where it actually points.",
    },
    "local-or-special-destination": {
      title: "Local or special-purpose destination",
      explanation:
        "The host or address is in a local or special-purpose category. That can mean local, private, documentation-only, multicast, reserved, or a globally reachable exception; review the category shown above.",
    },
    "non-default-port": {
      title: "Non-default port",
      explanation:
        "The address names an explicit port instead of the standard web port. That can be legitimate, but it is unusual in links meant for the public.",
    },
    "embedded-address": {
      title: "Web address inside the code",
      explanation: "An address in a message, contact, event or link can point to a different site. QRWarden can show up to three possible site names. If the name is unclear, QRWarden leaves it out.",
    },
    "possible-web-address": {
      title: "Possible web address",
      explanation:
        "Some text resembles a web address without a protocol. It can also mean something else. You can reveal the possible site name. It stays out of the copied summary.",
    },
    "shared-platform": {
      title: "Shared publishing platform",
      explanation:
        "Some services let customers publish a page, form or file under the same site name or on separate subdomains. QRWarden recognizes a few of these services offline. Check who shared the link with you.",
    },
    "escaped-path-space": {
      title: "Space in the path",
      explanation:
        "Browsers can use percent codes for characters in a web address. A space between words in a path may appear this way without changing the site name.",
    },
    "possible-sign-in": {
      title: "Possible sign-in request",
      explanation: "The beginning resembles a Telegram sign-in link. QRWarden cannot tell whether it is valid or who started it. Use the app you already have to check.",
    },
    "possible-device-link": {
      title: "Possible device link",
      explanation: "The beginning resembles a Signal device-link request. Only link a device you control, using the app you already have.",
    },
    "link-shortener": {
      title: "Link-shortener destination",
      explanation:
        "This domain has been used for short links. The list covers only some services, and older ones may have changed. Any site can redirect you. QRWarden doesn’t follow links to check.",
    },
    "mixed-scripts": {
      title: "Writing systems in the host",
      explanation:
        "Different writing systems on opposite sides of a dot are common in multilingual names. A mix within one part deserves a closer look. Compare the spelling with an address you trust.",
    },
    "confusable-label": {
      title: "ASCII-like internationalized label",
      explanation:
        "Some non-ASCII characters resemble ordinary ASCII letters or numbers. This check skips parts written entirely in ASCII, so it won’t flag a zero used in place of the letter o.",
    },
    "hidden-character": {
      title: "Hidden or control character",
      explanation:
        "Hidden characters can change how an address reads. If QRWarden can’t tell whether they affect the login, site name or port, it disables opening. The displayed original marks these characters with codes in brackets.",
    },
    "material-browser-rewrite": {
      title: "Material browser rewrite",
      explanation:
        "A browser would materially rewrite this address while parsing it, so what you read in the code is not exactly what would open. QRWarden shows the destination the browser parsed.",
    },
    userinfo: {
      title: "Text before @ is not the destination",
      explanation:
        "In a web address with login text, the site name follows the login’s last @ sign. An @ later in the path or query doesn’t change the site.",
    },
    "forbidden-authority-character": {
      title: "Forbidden character in the address authority",
      explanation:
        "QRWarden found a hidden or control character in the login, site name or port. Browsers can remove some of these characters. QRWarden disables opening even if a browser accepts the address.",
    },
    "malformed-web-url": {
      title: "Web address cannot be opened",
      explanation:
        "The text looks like a web address but does not parse as a complete, absolute HTTP or HTTPS address with a host, so there is no destination to open.",
    },
    "unverifiable-host-form": {
      title: "Host form could not be checked",
      explanation:
        "Your browser accepts this site name, but QRWarden can’t check its international spelling for look-alikes. Opening stays disabled. The browser identifies the host. QRWarden uses its offline Public Suffix List to find the main domain when available.",
    },
    "partial-address": {
      title: "Shortened address preview",
      explanation: "Choose “Review link…” to see the full address the browser would use. You can still cancel before opening it.",
    },
    "incomplete-report": {
      title: "Report is incomplete",
      explanation:
        "The payload was too large for QRWarden to describe in full, so at least one row is missing from this report. Treat the report as partial evidence and do not read the missing rows as absent findings.",
    },
  }),
});
