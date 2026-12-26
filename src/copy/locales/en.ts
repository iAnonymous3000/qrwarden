import type { AnalysisSignalCode, PayloadKind } from "../../analyzer/types";
import type { SelectionPosition } from "../../app/selectionPreview";

export interface SignalGlossaryCopy {
  readonly title: string;
  readonly explanation: string;
}

export const EN_COPY = Object.freeze({
  brand: "QRWarden",
  tagline: "Scan. Inspect. Decide.",
  primaryMessage: "Inspect a QR code",
  privacyStatement: "Scans stay in this browser. The camera and image picker work without uploading your images.",
  noReviewHeading: "Check the address.",
  noReviewBody: "Compare the entire site name with an address you already trust.",
  openingDisabledHeading: "Opening is disabled.",
  userInfoBody:
    "The site comes after @. QRWarden blocks this link because a login before @ can look like a different site.",
  unavailableLinkBody: "QRWarden can’t check the complete address. See the details below.",
  reviewHeading: "Review before opening.",
  reviewBody: (count: number): string =>
    `${count} ${count === 1 ? "detail" : "details"} to review`,
  loopbackNote: "This link points back to this device. It could reach a service running here.",
  reviewReasons: Object.freeze({
    "forbidden-authority-character": "The site name or login contains a hidden or forbidden character.",
    "malformed-web-url": "This looks like a web link, but QRWarden couldn’t read a complete address.",
    "incomplete-report": "Some details didn’t fit in this report. You can’t review the entire link.",
    "unverifiable-host-form": "QRWarden couldn’t check this name for letters that look alike.",
    "confusable-label": "Some characters in this site name look like other letters or numbers. Check the spelling.",
    "mixed-scripts": "The writing in this name is unusual or mixes alphabets. Check each part carefully.",
    "material-browser-rewrite": "Your browser would change the address in the code. Check the full address before opening.",
    "hidden-character": "The code contains characters you might not see. Check how the address would open.",
    "possible-sign-in": "This link may start a sign-in. Continue only if you started it and recognize the site.",
    "possible-device-link": "This link may connect another device to an account. Check that you requested it.",
    "link-shortener": "This site shortens links. The code doesn’t tell us where you’ll end up.",
    "embedded-address": "This link contains another web address. The first site may send you there.",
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
    "otp": "Keep this setup code private. It may let someone generate sign-in codes.",
    "dpp": "QRWarden won’t set up a device or join a network.",
    "custom-uri": "This could be an instruction for another app. QRWarden won’t run it.",
  }),
  reviewNotice: "You’ll see the full address before deciding.",
  inspectOnlyHeading: "For inspection only",
  inspectOnlyBody: "QRWarden only displays this content. You choose what to copy.",
  rawBytesHeading: "Encoding could not be confirmed.",
  rawBytesBody:
    "QRWarden could not read these bytes as text with a supported encoding. A hexadecimal preview is available below.",
  emptyHeading: "Empty QR code.",
  emptyBody: "This QR code does not contain any data.",
  launchNotice: "Opening sends the full address to your browser or another app.",
  offlineLimitations: "QRWarden hasn’t checked the site, its owner, its certificate or where it may redirect you.",
  openLink: "Open link",
  continueToLink: "Review link…",
  confirmHeading: "Open this link?",
  confirmBody: "It may redirect you to another site.",
  confirmFullUrlLabel: "Complete address",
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
  copyFailed: "Couldn’t copy. Check clipboard access and try again.",
  noQrHeading: "No QR code found.",
  noQrBody:
    "QRWarden could not find a QR code in this image. Try a sharper image, crop closer to the code, and reduce glare.",
  unsupportedCodeHeading: "Unsupported code type.",
  unsupportedCodeBody:
    "This is a code format QRWarden does not read (for example a multi-part or non-canonical code).",
  tooManyHeading: "Too many QR codes.",
  tooManyBody:
    "QRWarden found at least nine QR codes. Crop the image, move closer, or scan fewer codes at once.",
  chooseQrHeading: "Choose a QR code.",
  chooseQrBody: "Choose the matching number to inspect a code. No links will open.",
  timeoutHeading: "Took too long.",
  timeoutBody: "Reading this image timed out. Try a smaller or clearer image.",
  imageTooLargeHeading: "Image too large.",
  imageTooLargeBody:
    "Crop around the code, keeping a clear border, or save a smaller copy. Limits are 25 MB, 16,777,216 pixels total and 8,192 pixels per side.",
  unsupportedImageHeading: "Unsupported image type.",
  unsupportedImageBody:
    "Use a screenshot or export this image as JPEG, PNG, or WebP.",
  imageUnreadableHeading: "Image unreadable.",
  imageUnreadableBody:
    "Take a screenshot of the code or export a fresh JPEG, PNG, or WebP image. Keep a clear border around the code.",
  chooseOneImageHeading: "Choose one image.",
  chooseOneImageBody: "Drop one JPEG, PNG, or WebP image at a time.",
  shareBusyHeading: "Too many shared images.",
  shareBusyBody:
    "QRWarden is already handling four shared images. Return to the app you shared from and try this image again after the earlier shares finish.",
  shareMultipleFilesBody:
    "More than one image was shared. Return to the app you shared from and share one JPEG, PNG, or WebP image at a time.",
  shareTooLargeBody:
    "The shared image is larger than 25 MB. Return to the app you shared from and share a smaller image.",
  shareUnsupportedTypeBody:
    "The shared file is not a JPEG, PNG, or WebP image. Return to the app you shared from and share a supported image.",
  shareUnreadableBody:
    "QRWarden could not read the shared image. Return to the app you shared from and share another JPEG, PNG, or WebP image.",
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
  checkingVersionBody: "Scanning is paused during this check.",
  readyOfflineHeading: "Ready offline.",
  readyOfflineBody: "You can scan without an internet connection.",
  offlineIncompleteHeading: "Offline setup incomplete.",
  offlineIncompleteBody:
    "Some app files may be missing. Reload while online to check them, then scan again.",
  updateReadyHeading: "Update ready.",
  updateReadyBody: "Install when you’re ready to reload QRWarden.",
  updateFailedHeading: "Update or verification failed.",
  updateFailedBody:
    "QRWarden could not finish an update or verify the app files. Reload while online if scanning remains unavailable.",
  reloadApp: "Reload app",
  installUpdate: "Install update",
  updateBusyBody: "Finish or leave this screen, then choose Install update.",
  updateStartingBody: "Starting the update…",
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
  lookingForCode: "Looking for a code…",
  startingCamera: "Starting camera…",
  torchUnavailableBody:
    "The torch setting could not be changed. Scanning is still active.",
  zoomUnavailableBody:
    "The zoom setting could not be changed. Scanning is still active.",
  switchUnavailableBody:
    "QRWarden could not switch cameras. Scanning continues with the previous camera.",
  installIphoneHeading: "iPhone or iPad",
  installIphone:
    "Open Share, choose Add to Home Screen, leave Open as Web App turned on when it is shown, then open QRWarden from its Home Screen icon while online. Wait for Ready offline before using it offline.",
  installMacHeading: "Safari on Mac",
  installMac:
    "On macOS Sonoma or later, choose File > Add to Dock, open QRWarden from the Dock while online, and wait for Ready offline. Safari on earlier macOS versions cannot install web apps; QRWarden still works in this tab.",
  installTestedHeading: "Install QRWarden",
  installTested: "Look for Install or Add to Home Screen in the browser menu. If available, install QRWarden, open it while online and wait for Ready offline. You can also keep using this tab.",
  installUnavailableHeading: "Guidance unavailable",
  installUnavailable:
    "Install guidance is not available for this browser. You can still use QRWarden in this tab and prepare it for offline use.",
  installInstalledHeading: "Already installed",
  installInstalled:
    "You are using the installed QRWarden app on this device. No install steps are needed.",
  pasteHint: "Paste or drop an image here",
  signalNeedsReview: "Needs review",
  signalContext: "Context",
  copyOriginal: "Copy original text",
  copyDisplayed: "Copy displayed text",
  emptyField: "(empty)",
  webSummaryNote: "Includes the site name and review details. Hides logins, path segments and parameter values.",
  summaryNote: "Includes the type of code and review details. Private fields stay hidden even after you reveal them.",
  imageTypes: "JPEG, PNG or WebP · Up to 25 MB",
  openNotice: "Opens the full address in your browser or another app.",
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
  // The analyzer states its permanent limitations as these exact English
  // sentences; the copied report maps them onto the localized forms below.
  limitationContentOnly:
    "Analysis uses only the content contained in the QR code.",
  limitationNoVisit:
    "QRWarden does not visit the destination or check reputation, DNS, TLS, redirects, domain age, or page content.",
  skipToContent: "Skip to content",
  brandHomeLabel: "QRWarden home",
  navInfoLabel: "Information",
  navPrivacy: "Privacy",
  navAbout: "About",
  themeToggleLabel: "Dark",
  themeToggleName: "Dark mode",
  themeToLight: "Switch to light mode",
  themeToDark: "Switch to dark mode",
  heroCopy: "See what’s inside and where a link leads first. Nothing opens automatically.",
  sourceCameraTitle: "Scan with camera",
  sourceCameraBody: "Use a code in front of you",
  sourceImageTitle: "Choose an image",
  sourceImageBody: "Use a photo or screenshot",
  readingHeading: "Reading image…",
  readingBody: "The image is being decoded on this device.",
  cameraEyebrow: "Camera scan",
  cameraHeading: "Hold the QR code inside the frame",
  videoPreviewLabel: "Live camera preview",
  cameraSelectLabel: "Camera",
  cameraSelectedAutomatically: "Camera selected automatically",
  zoomLabel: "Zoom",
  torchOn: "Turn torch on",
  torchOff: "Turn torch off",
  selectionEyebrow: "Multiple codes",
  selectionUnavailable: "Unavailable",
  unsupportedCodeChip: "Unsupported code",
  positionUnavailable: "position unavailable",
  // The selection view's bounded relative-position tokens; English is the
  // identity mapping and a missing token fails the locale build.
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
  domainToCheck: "Main domain",
  unicodeSpelling: "Also written as",
  hostToCheck: "First site",
  actualDestination: "Address with private details hidden",
  redirectCaution: "We haven’t visited this site or checked who runs it. It may send you elsewhere.",
  signalsHeading: "Details to notice",
  revealEmbedded: "Reveal embedded hosts",
  maskEmbedded: "Hide embedded hosts",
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
    "Sharing from another app",
  privacyShareBody:
    "For private images, select “Choose an image” in QRWarden. The system Share menu sends a file to the installed app through a web request. QRWarden’s offline component handles it locally. If that component is missing, the request could reach the host.",
  privacyNoHistoryHeading: "No scan history",
  privacyNoHistoryBody:
    "The current scan stays in memory. QRWarden doesn’t add it to a URL, a database or the offline cache. Your browser can keep app files, your theme choice and a temporary version number during updates.",
  privacyHostingHeading: "App hosting traffic",
  privacyHostingBody:
    "Your browser downloads app files and checks for updates, sometimes in the background. The hosting provider can see your IP address, browser information, request time and file names. These requests don’t include scan contents.",
  privacyNetworkReports:
    "On qrwarden.pages.dev, your browser may send Cloudflare a network error report when a request fails. The report can include the requested URL. QRWarden never puts scan contents in URLs.",
  privacyActionsHeading: "Actions you control",
  privacyActionsBody:
    "Opening a link sends the full address to your browser or another app. The site can then receive information about you. Copied text goes to the system clipboard and may sync to other devices.",
  aboutEyebrow: "About",
  aboutTitle: "How QRWarden works",
  aboutLead:
    "QRWarden reads codes on this device and explains what opening a link would do. It can’t tell you if a site is safe.",
  aboutFormats:
    "You can also inspect Micro QR, rMQR, Data Matrix and Aztec codes.",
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
  aboutIanaSnapshotLabel: "IANA snapshot",
  aboutUnicodeLabel: "Unicode",
  aboutCodeLicenseLabel: "First-party code license",
  aboutDataLicensesLabel: "Bundled data licenses",
  aboutFingerprintLabel: "Release key fingerprint",
  aboutPublicKeyLabel: "Release public key",
  aboutDnsAnchorLabel: "DNS trust anchor",
  aboutSourceLabel: "Source",
  notConfiguredValue: "Not configured in this development build",
  aboutEnglishEvidenceNote: "Technical signal details are shown in English.",
  glossaryEyebrow: "Signal glossary",
  glossaryTitle: "What each signal means",
  glossaryLead:
    "Signals describe observable properties of a decoded code. They are evidence to weigh, not a verdict about the destination.",
  footerFacts: "No scan history or analytics",
  footerLicense: "QRWarden · AGPL-3.0-or-later",
  titleCamera: "Camera scan",
  titleReading: "Reading image",
  titleSelection: "Choose a QR code",
  titleResult: "Inspection result",
  titleError: "Scanning problem",
  titlePrivacy: "Privacy",
  titleAbout: "About",
  titleGlossary: "Signal glossary",
  // Exact analyzer evidence strings mapped to localized display strings.
  // English is the identity mapping; the keys mirror every label the
  // analyzer's fields.add call sites emit today. Unlisted labels fall back
  // to the emitted English text marked lang="en".
  fieldLabels: Object.freeze({
    "Action": "Action",
    "Address": "Address",
    "Anonymous identity": "Anonymous identity",
    "Byte count": "Byte count",
    "Calendar": "Calendar",
    "Complete bootstrap payload": "Complete bootstrap payload",
    "Complete setup payload": "Complete setup payload",
    "Contact": "Contact",
    "Coordinates": "Coordinates",
    "Decoded content": "Decoded content",
    "Description": "Description",
    "Destination category": "Destination category",
    "Destination host": "Destination host",
    "Email": "Email",
    "Email BCC": "Email BCC",
    "Email CC": "Email CC",
    "Email body": "Email body",
    "Email recipient": "Email recipient",
    "Email subject": "Email subject",
    "Declared EAP method (not validated)": "Declared EAP method (not validated)",
    "Ends": "Ends",
    "Event": "Event",
    "Fragment": "Fragment",
    "Fragment names": "Fragment names",
    "Hexadecimal preview": "Hexadecimal preview",
    "Declared hidden network (not validated)": "Declared hidden network (not validated)",
    "Identity": "Identity",
    "Location": "Location",
    "Message body": "Message body",
    "Message recipient": "Message recipient",
    "Name": "Name",
    "Name components": "Name components",
    "Network name (SSID)": "Network name (SSID)",
    "Note": "Note",
    "OTP setup type": "OTP setup type",
    "Organization": "Organization",
    "Original QR content": "Original QR content",
    "Password": "Password",
    "Path": "Path",
    "Declared phase 2 method (not validated)":
      "Declared phase 2 method (not validated)",
    "Declared phase 2 method (legacy H, not validated)":
      "Declared phase 2 method (legacy H, not validated)",
    "Payment": "Payment",
    "Port": "Port",
    "Provisioning type": "Provisioning type",
    "QR content": "QR content",
    "Query names": "Query names",
    "Registrable domain": "Registrable domain",
    "Declared security type (not validated)":
      "Declared security type (not validated)",
    "Starts": "Starts",
    "Structured format": "Structured format",
    "Telephone": "Telephone",
    "Telephone number": "Telephone number",
    "Text": "Text",
    "Possible Japanese text (Shift JIS)": "Possible Japanese text (Shift JIS)",
    "Title": "Title",
    "URI scheme": "URI scheme",
    "Unicode host": "Unicode host",
  }),
  // Exact analyzer-synthesized field VALUES mapped to localized display
  // strings; English is the identity mapping. Verbatim decoded content never
  // consults this table, and unlisted synthesized values (for example IANA
  // registry category names) fall back to the emitted English text marked
  // lang="en".
  fieldValues: Object.freeze({
    "None": "None",
    "Present": "Present",
    "Present (empty)": "Present (empty)",
    "Not present": "Not present",
    "Not available": "Not available",
    "Unavailable": "Unavailable",
    "Empty": "Empty",
    "Not specified": "Not specified",
    "Yes": "Yes",
    "No": "No",
    "TOTP setup payload": "TOTP setup payload",
    "HOTP setup payload": "HOTP setup payload",
    "DPP bootstrap data (public key not validated)":
      "DPP bootstrap data (public key not validated)",
    "vCard contact": "vCard contact",
    "MECARD contact": "MECARD contact",
    "Calendar entry": "Calendar entry",
    "Email details (inspect only)": "Email details (inspect only)",
    "Message details (inspect only)": "Message details (inspect only)",
    "Payment-related URI (payload not validated)":
      "Payment-related URI (payload not validated)",
    "URI scheme recognized; payload not validated":
      "URI scheme recognized; payload not validated",
    "URI scheme only (no payload)": "URI scheme only (no payload)",
    "Localhost": "Localhost",
    "Multicast DNS .local": "Multicast DNS .local",
    "Home network home.arpa": "Home network home.arpa",
  }),
  // The analyzer's parametric port descriptor, rebuilt at render time from
  // the digits it carries.
  portValueEffective: (port: string): string => `${port} (effective)`,
  portValueExplicit: (port: string): string => `${port} (explicit)`,
  // Exact analyzer signal titles mapped to localized titles, ordered like
  // the signal glossary. Signal details stay parametric English sentences
  // until the analyzer emits message identifiers.
  signalTitles: Object.freeze({
    "ISO-8859-1 assumed (no ECI marker)":
      "ISO-8859-1 assumed (no ECI marker)",
    "Internationalized domain name": "Internationalized domain name",
    "Trailing-dot host": "Trailing-dot host",
    "Unencrypted HTTP": "Unencrypted HTTP",
    "IP-address destination": "IP-address destination",
    "Local or special-purpose destination": "Local or special-purpose destination",
    "Non-default port": "Non-default port",
    "Link-shortener destination": "Link-shortener destination",
    "Web address inside the code": "Web address inside the code",
    "Possible sign-in request": "Possible sign-in request",
    "Possible device link": "Possible device link",
    "Writing systems in the host": "Writing systems in the host",
    "ASCII-like internationalized label": "ASCII-like internationalized label",
    "Hidden or control character": "Hidden or control character",
    "Material browser rewrite": "Material browser rewrite",
    "Text before @ is not the destination": "Text before @ is not the destination",
    "Forbidden character in the address authority":
      "Forbidden character in the address authority",
    "Web address cannot be opened": "Web address cannot be opened",
    "Host form could not be checked": "Host form could not be checked",
    "Report is incomplete": "Report is incomplete",
  }),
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
    "custom-uri": "App link",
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
      explanation: "An address in a message, contact, event or link can point to a different site. QRWarden shows up to three possible hosts without visiting them.",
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
        "The host is a link-shortening service, so the real destination is decided by whoever created the short link and stays hidden until it is opened. QRWarden does not follow redirects, so it cannot show you where this leads.",
    },
    "mixed-scripts": {
      title: "Writing systems in the host",
      explanation:
        "Names in different languages can be legitimate. Compare the spelling on each side of every dot with an address you know. Similar-looking letters can belong to different writing systems.",
    },
    "confusable-label": {
      title: "ASCII-like internationalized label",
      explanation:
        "Part of the host is written with non-ASCII characters that look like an ordinary ASCII name. A name that reads like a brand you know may be a different domain entirely.",
    },
    "hidden-character": {
      title: "Hidden or control character",
      explanation:
        "The code contains invisible or control characters outside the address authority. Hidden characters can make text read differently than it behaves.",
    },
    "material-browser-rewrite": {
      title: "Material browser rewrite",
      explanation:
        "A browser would materially rewrite this address while parsing it, so what you read in the code is not exactly what would open. QRWarden shows the destination the browser parsed.",
    },
    userinfo: {
      title: "Text before @ is not the destination",
      explanation:
        "Everything before the @ sign in a web address is ignored by the browser when choosing the site. Attackers place a familiar name there so the address reads like a site you trust.",
    },
    "forbidden-authority-character": {
      title: "Forbidden character in the address authority",
      explanation:
        "The part of the address that decides the destination contains characters that are never valid there. QRWarden disables opening because the destination cannot be shown faithfully.",
    },
    "malformed-web-url": {
      title: "Web address cannot be opened",
      explanation:
        "The text looks like a web address but does not parse as a complete, absolute HTTP or HTTPS address with a host, so there is no destination to open.",
    },
    "unverifiable-host-form": {
      title: "Host form could not be checked",
      explanation:
        "The browser accepts this host, but at least one label breaks the naming rules QRWarden pins, so its international form and the look-alike checks that depend on it are unavailable. The host and registrable domain shown come straight from the browser's own parse; opening stays disabled.",
    },
    "incomplete-report": {
      title: "Report is incomplete",
      explanation:
        "The payload was too large for QRWarden to describe in full, so at least one row is missing from this report. Treat the report as partial evidence and do not read the missing rows as absent findings.",
    },
  }),
});

/**
 * Widens the inferred literal string types of the English dictionary so any
 * locale with the same keys, function arities, and nested shapes conforms.
 */
type WidenCopy<T> = T extends string
  ? string
  : T extends (...args: infer Args) => string
    ? (...args: Args) => string
    : { readonly [K in keyof T]: WidenCopy<T[K]> };

export type CopyDictionary = WidenCopy<typeof EN_COPY>;
