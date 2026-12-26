import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";

import { canCopyField, ClipboardBroker, type ClipboardStatus } from "../action/clipboard";
import {
  NavigationBroker,
  type OpenConfirmation,
} from "../action/navigation";
import {
  analyzeDecodeResult,
  type AnalysisReport,
  type DisplayField,
} from "../analyzer";
import { ReportStore, type ActiveReport } from "../app/reportState";
import { isRuntimeIdle } from "../app/runtimeIdle";
import {
  bufferShareIntake,
  canConsumeShare,
  shareRejectionProblem,
  type ShareIntakeEntry,
  type ShareRejectionReason,
} from "../app/shareIntake";
import {
  retainSelectionPreview,
  selectionPositionLabel,
  type OwnedSelectionPreview,
} from "../app/selectionPreview";
import type { ProblemCode } from "../app/problems";
import { WorkState } from "../app/workState";
import { CameraController, type CameraProblem } from "../camera/controller";
import { CameraDecoderAdapter } from "../camera/decoderAdapter";
import { COPY } from "../copy";
import {
  ENGLISH_EVIDENCE_LANG,
  translateFieldLabel,
  translateFieldValue,
  translateSignalTitle,
} from "../copy/evidence";
import type {
  DecoderOutcome,
  DetectionResult,
} from "../decoder";
import {
  filesFromDrop,
  ImageController,
  installDropNavigationGuard,
  type ImageIntakeProblem,
} from "../image/controller";
import type { OfflineState, ServiceWorkerClient } from "../sw/client";
import { AboutView } from "./AboutView";
import { detectBraveIos } from "./braveGuidance";
import { fieldLabelForSentence, presentFieldValue } from "./fieldPresentation";
import { ProblemView } from "./ProblemView";
import {
  joinUrlSummary,
  reportAsText,
  reviewedUrlParts,
  type UrlSummaryParts,
} from "./reportText";
import { SIGNAL_GLOSSARY, SIGNAL_GLOSSARY_CODES } from "./signalGlossary";
import type { ThemeController } from "./theme";
import {
  presentUpdateInstall,
  type UpdateActivationFeedback,
} from "./updateInstallPresentation";

export interface RuntimeBridge {
  isIdle: () => boolean;
  dropReport: () => void;
}

export interface AppStatusDetail {
  readonly offlineState?: OfflineState;
  readonly locked?: boolean;
  readonly keepScan?: boolean;
  readonly sharedImage?: File;
  readonly shareRejected?: ShareRejectionReason;
}

export interface AppProps {
  readonly workerFactory: () => Worker;
  readonly serviceWorker: ServiceWorkerClient | null;
  readonly initialOfflineState: OfflineState;
  readonly initialLocked: boolean;
  readonly releaseId: string;
  readonly signingPublicKey: string;
  readonly signingFingerprint: string;
  readonly dnsKeyOwner: string;
  readonly sourceRepository: string | null;
  readonly statusEvents: EventTarget;
  readonly bridge: RuntimeBridge;
  readonly themeController: ThemeController;
}

interface SelectionEntry {
  readonly detection: DetectionResult;
  readonly report: AnalysisReport | null;
}

type View =
  | { readonly kind: "home" }
  | { readonly kind: "camera" }
  | { readonly kind: "reading" }
  | {
      readonly kind: "selection";
      readonly entries: readonly SelectionEntry[];
      readonly preview: OwnedSelectionPreview;
    }
  | { readonly kind: "result"; readonly active: ActiveReport<AnalysisReport> }
  | { readonly kind: "error"; readonly problem: ProblemCode }
  | { readonly kind: "privacy" }
  | { readonly kind: "about" }
  | { readonly kind: "glossary" };

interface CameraUi {
  readonly devices: readonly MediaDeviceInfo[];
  readonly activeDeviceId: string | null;
  readonly zoom: { readonly min: number; readonly max: number; readonly step: number } | null;
  readonly zoomValue: number;
  readonly torchAvailable: boolean;
  readonly torchEnabled: boolean;
  readonly notice: CameraProblem | null;
  /** Forces a fresh live-region node for repeated, identical camera failures. */
  readonly noticeNonce: number;
  readonly starting: boolean;
}

const EMPTY_CAMERA_UI: CameraUi = Object.freeze({
  devices: Object.freeze([]),
  activeDeviceId: null,
  zoom: null,
  zoomValue: 1,
  torchAvailable: false,
  torchEnabled: false,
  notice: null,
  noticeNonce: 0,
  starting: false,
});

// Copy feedback names its target so the confirmation renders beside the
// button that was clicked; the field namespace keeps ids from colliding
// with the whole-report target.
const COPY_REPORT_TARGET = "report";
const COPY_FEEDBACK_CLEAR_MS = 4000;

interface CopyFeedback {
  readonly target: string;
  readonly status: ClipboardStatus;
  readonly nonce: number;
}

function copyFeedbackText(feedback: CopyFeedback): string {
  if (feedback.status !== "copied") return COPY.copyFailed;
  return feedback.target === COPY_REPORT_TARGET ? COPY.summaryCopied : COPY.copied;
}

function kindLabel(report: AnalysisReport): string {
  return COPY.kindLabels[report.kind];
}

function offlineCopy(state: OfflineState): { heading: string; body: string } {
  switch (state) {
    case "ready":
      return { heading: COPY.readyOfflineHeading, body: COPY.readyOfflineBody };
    case "incomplete":
      return {
        heading: COPY.offlineIncompleteHeading,
        body: COPY.offlineIncompleteBody,
      };
    case "update-ready":
      return { heading: COPY.updateReadyHeading, body: COPY.updateReadyBody };
    case "update-failed":
      return { heading: COPY.updateFailedHeading, body: COPY.updateFailedBody };
    case "preparing":
      return {
        heading: COPY.preparingOfflineHeading,
        body: COPY.preparingOfflineBody,
      };
  }
}

function statusForReport(report: AnalysisReport): {
  heading: string;
  body: string;
  tone: "neutral" | "review" | "unavailable";
} {
  if (report.kind === "binary") {
    return {
      heading: COPY.rawBytesHeading,
      body: COPY.rawBytesBody,
      tone: "unavailable",
    };
  }
  if (report.kind === "empty") {
    return {
      heading: COPY.emptyHeading,
      body: COPY.emptyBody,
      tone: "neutral",
    };
  }
  if (report.actionPolicy === "inspect-only") {
    if (report.kind === "web-url") {
      return {
        heading: COPY.openingDisabledHeading,
        body: report.signals.some((item) => item.code === "userinfo")
          ? COPY.userInfoBody
          : COPY.unavailableLinkBody,
        tone: "unavailable",
      };
    }
    return {
      heading: COPY.inspectOnlyHeading,
      body: COPY.inspectOnlyBody,
      tone: "unavailable",
    };
  }
  if (report.actionPolicy === "confirm-web") {
    return {
      heading: COPY.reviewHeading,
      body: COPY.reviewBody(
        report.signals.filter((signal) => signal.level === "review").length,
      ),
      tone: "review",
    };
  }
  return {
    heading: COPY.noReviewHeading,
    body: COPY.noReviewBody,
    tone: "neutral",
  };
}

// Use the analyzer's bounded ASCII spelling and private-suffix boundary.
// Never substitute a path, user info, or a guess based on the last two labels.
function siteForReview(report: AnalysisReport): { label: string; name: string } | null {
  if (report.kind !== "web-url") return null;
  const field = (id: string): string | undefined =>
    report.displayFields.find((item) => item.id === id && !item.sensitive &&
      !item.truncated && item.reportPolicy === "safe")?.value;
  const domain = field("registrable-domain");
  if (domain && domain !== "Not available") return { label: COPY.domainToCheck, name: domain };
  const host = field("ascii-hostname");
  return host ? { label: COPY.hostToCheck, name: host } : null;
}

interface ReviewedDestination {
  readonly summary: string;
  readonly parts: UrlSummaryParts;
  readonly href: string;
}

function reviewedDestination(report: AnalysisReport): ReviewedDestination | null {
  if (report.kind !== "web-url" || report.canonicalHref === undefined) return null;
  try {
    const parsed = new URL(report.canonicalHref);
    const parts = reviewedUrlParts(report);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parts === null
        ? null
        : { summary: joinUrlSummary(parts), parts, href: parsed.href }
      : null;
  } catch {
    return null;
  }
}

function documentTitleForView(kind: View["kind"]): string {
  const titles: Readonly<Record<View["kind"], string>> = {
    home: COPY.tagline,
    camera: COPY.titleCamera,
    reading: COPY.titleReading,
    selection: COPY.titleSelection,
    result: COPY.titleResult,
    error: COPY.titleError,
    privacy: COPY.titlePrivacy,
    about: COPY.titleAbout,
    glossary: COPY.titleGlossary,
  };
  return kind === "home" ? `${COPY.brand}: ${titles[kind]}` : `${titles[kind]} · ${COPY.brand}`;
}

function problemFromImage(problem: ImageIntakeProblem): ProblemCode | null {
  if (problem === "cancelled") return null;
  return problem === "image-too-large" ||
    problem === "unsupported-image-type" ||
    problem === "image-unreadable" ||
    problem === "took-too-long" ||
    problem === "reader-stopped" ||
    problem === "choose-one-image"
    ? problem
    : "reader-stopped";
}

function problemFromCamera(problem: CameraProblem): ProblemCode | null {
  return problem === "camera-unavailable" ||
    problem === "camera-access-needed" ||
    problem === "no-camera" ||
    problem === "camera-could-not-start" ||
    problem === "camera-stopped" ||
    problem === "camera-paused" ||
    problem === "reader-stopped"
    ? problem
    : null;
}

function SelectionCanvas({
  preview,
  onUnavailable,
}: {
  readonly preview: OwnedSelectionPreview;
  readonly onUnavailable: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) {
      preview.dispose();
      return;
    }
    canvas.width = preview.width;
    canvas.height = preview.height;
    const context = canvas.getContext("2d", { alpha: false });
    if (context === null) {
      canvas.width = 0;
      canvas.height = 0;
      preview.dispose();
      onUnavailable();
      return;
    }
    if (!preview.attachCanvas(canvas)) {
      if (!preview.disposed) onUnavailable();
      return;
    }
    try {
      if (preview.disposed) return;
      context.drawImage(preview.bitmap, 0, 0, preview.width, preview.height);
      context.lineWidth = Math.max(3, Math.min(preview.width, preview.height) / 150);
      context.font = `700 ${Math.max(18, Math.min(preview.width, preview.height) / 18)}px system-ui`;
      context.textAlign = "center";
      context.textBaseline = "middle";
      preview.positions.forEach((position, index) => {
        const points = [
          position.topLeft,
          position.topRight,
          position.bottomRight,
          position.bottomLeft,
        ];
        context.beginPath();
        context.moveTo(points[0]?.x ?? 0, points[0]?.y ?? 0);
        points.slice(1).forEach((point) => context.lineTo(point.x, point.y));
        context.closePath();
        context.strokeStyle = "#f59e0b";
        context.stroke();
        const x = points.reduce((sum, point) => sum + point.x, 0) / 4;
        const y = points.reduce((sum, point) => sum + point.y, 0) / 4;
        const radius = Math.max(14, Math.min(preview.width, preview.height) / 25);
        context.beginPath();
        context.arc(x, y, radius, 0, Math.PI * 2);
        context.fillStyle = "#1c1917";
        context.fill();
        context.fillStyle = "#fff7ed";
        context.fillText(String(index + 1), x, y);
      });
    } catch {
      preview.dispose();
      onUnavailable();
    } finally {
      preview.consumeBitmap();
    }
    return () => preview.dispose();
  }, [preview]);
  return <canvas class="selection-canvas" ref={canvasRef} aria-hidden="true" />;
}

function FieldValue({
  field,
  label,
  revealRequested,
  locked,
  valueId,
}: {
  field: DisplayField;
  label: string;
  revealRequested: boolean;
  locked: boolean;
  valueId: string;
}) {
  const presentation = presentFieldValue(field, revealRequested, locked);
  // Masked dots stay as-is; unmasked values translate the analyzer's
  // synthesized English descriptors and mark any retained English lang="en".
  const value = presentation.masked
    ? { text: presentation.value, lang: undefined }
    : translateFieldValue(field);
  if (field.collapsed && !presentation.masked && !field.sensitive) {
    if (locked) {
      return (
        <span id={valueId} class="field-value field-value-long" aria-disabled="true">
          {COPY.lockedFieldDetails}
        </span>
      );
    }
    return (
      <details>
        <summary>
          <span class="summary-closed-label">
            {COPY.showField(fieldLabelForSentence(label))}
          </span>
          <span class="summary-open-label">
            {COPY.hideField(fieldLabelForSentence(label))}
          </span>
        </summary>
        <bdi dir="auto" class="field-value field-value-long" lang={value.lang}>
          {value.text}
        </bdi>
      </details>
    );
  }
  return (
    <bdi id={valueId} dir="auto" class="field-value" lang={value.lang}>
      {value.text}
    </bdi>
  );
}

function ConfirmationDialog({
  destination,
  canonicalHref,
  locked,
  returnFocus,
  fallbackFocus,
  onOpen,
  onCancel,
}: {
  destination: string;
  canonicalHref: string;
  locked: boolean;
  returnFocus: HTMLElement | null;
  fallbackFocus: HTMLElement | null;
  onOpen: (event: MouseEvent) => void;
  onCancel: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const previous =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (dialog === null) return;
    dialog.showModal();
    cancelRef.current?.focus();

    return () => {
      if (dialog.open) dialog.close();
      // Locking disables the confirmation trigger in the same commit that
      // removes the dialog. Restore focus after that commit, falling back to
      // the current view heading when the trigger can no longer receive it.
      queueMicrotask(() => {
        const preferred = returnFocus ?? previous;
        const focusTarget =
          preferred?.isConnected === true && !preferred.matches(":disabled")
            ? preferred
            : fallbackFocus?.isConnected === true
              ? fallbackFocus
              : null;
        focusTarget?.focus({ preventScroll: true });
      });
    };
  }, [fallbackFocus, returnFocus]);

  return (
    <dialog
      class="confirm-dialog"
      ref={dialogRef}
      aria-labelledby="confirm-title"
      aria-describedby="confirm-description"
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <h2 id="confirm-title">{COPY.confirmHeading}</h2>
      <div id="confirm-description">
        <p>{COPY.confirmBody(destination)}</p>
        <p class="confirm-full-url">
          <span>{COPY.confirmFullUrlLabel}</span>
          <bdi dir="auto">{canonicalHref}</bdi>
        </p>
        <p>{COPY.launchNotice}</p>
      </div>
      <div class="dialog-actions">
        <button
          type="button"
          class="secondary-button"
          disabled={locked}
          onClick={onOpen}
        >
          {COPY.openLink}
        </button>
        <button
          ref={cancelRef}
          type="button"
          class="primary-button"
          onClick={onCancel}
        >
          {COPY.cancel}
        </button>
      </div>
    </dialog>
  );
}

export function App(props: AppProps) {
  const reports = useMemo(() => new ReportStore<AnalysisReport>(), []);
  const work = useMemo(() => new WorkState(), []);
  const [view, setView] = useState<View>({ kind: "home" });
  const viewRef = useRef<View>(view);
  const viewHeadingRef = useRef<HTMLHeadingElement>(null);
  const previousViewKindRef = useRef<View["kind"]>(view.kind);
  const [offlineState, setOfflineState] = useState(props.initialOfflineState);
  const [locked, setLocked] = useState(props.initialLocked);
  const lockedRef = useRef(props.initialLocked);
  // First control by the offline worker freezes actions, while the current
  // local decoder can finish. All other locks cancel that work as well.
  const scanSuspended = useRef(props.initialLocked);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback | null>(null);
  const copyTargetRef = useRef<string>(COPY_REPORT_TARGET);
  const copyNonceRef = useRef(0);
  const [confirmation, setConfirmation] =
    useState<OpenConfirmation<AnalysisReport> | null>(null);
  const [updateActivationFeedback, setUpdateActivationFeedback] =
    useState<UpdateActivationFeedback>(null);
  const [cameraUi, setCameraUi] = useState<CameraUi>(EMPTY_CAMERA_UI);
  const videoRef = useRef<HTMLVideoElement>(null);
  const confirmationTriggerRef = useRef<HTMLButtonElement>(null);
  const cameraRef = useRef<CameraController<DetectionResult> | null>(null);
  const cameraTaskCount = useRef(0);
  const cameraTaskGeneration = useRef(0);
  const [cameraTaskRevision, setCameraTaskRevision] = useState(0);
  const [theme, setTheme] = useState(props.themeController.theme);
  const [followsSystemTheme, setFollowsSystemTheme] = useState(
    props.themeController.followsSystem,
  );
  const [braveIos, setBraveIos] = useState(false);
  const pendingShareRef = useRef<readonly ShareIntakeEntry[]>([]);
  const [shareRevision, setShareRevision] = useState(0);
  const infoReturnViewRef = useRef<Extract<View, { kind: "result" }> | null>(
    null,
  );

  useEffect(
    () => props.themeController.subscribe(setTheme),
    [props.themeController],
  );

  useEffect(() => {
    let live = true;
    void detectBraveIos(navigator).then((detected) => {
      if (live && detected) setBraveIos(true);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (copyFeedback === null) return;
    const timer = window.setTimeout(
      () => setCopyFeedback(null),
      COPY_FEEDBACK_CLEAR_MS,
    );
    return () => window.clearTimeout(timer);
  }, [copyFeedback]);

  useLayoutEffect(() => {
    document.title = documentTitleForView(view.kind);
    const previousKind = previousViewKindRef.current;
    previousViewKindRef.current = view.kind;
    if (previousKind === view.kind) return;
    viewHeadingRef.current?.focus({ preventScroll: true });
  }, [view.kind]);

  const resetCameraTasks = (): void => {
    cameraTaskGeneration.current += 1;
    cameraTaskCount.current = 0;
    setCameraTaskRevision((current) => current + 1);
  };

  const trackCameraTask = (task: Promise<unknown>): void => {
    const generation = cameraTaskGeneration.current;
    cameraTaskCount.current += 1;
    setCameraTaskRevision((current) => current + 1);
    const settle = (): void => {
      if (generation !== cameraTaskGeneration.current) return;
      cameraTaskCount.current = Math.max(0, cameraTaskCount.current - 1);
      setCameraTaskRevision((current) => current + 1);
    };
    void task.then(settle, settle);
  };

  // A camera task must never disable the control that started it: removing a
  // focused element from the tab order blurs it, stranding keyboard and screen
  // reader users mid-adjustment with no way back. The controls stay enabled
  // and focusable, and overlapping camera work is rejected here instead. The
  // forced re-render snaps a controlled select or slider back to the value the
  // camera actually committed, so a rejected gesture cannot desync the DOM.
  const rejectWhileCameraTaskInFlight = (): boolean => {
    if (cameraTaskCount.current === 0) return false;
    setCameraTaskRevision((current) => current + 1);
    return true;
  };

  const transitionView = (next: View): void => {
    const previous = viewRef.current;
    if (previous.kind === "selection" && previous !== next) {
      previous.preview.dispose();
    }
    if (previous.kind !== next.kind) {
      window.scrollTo(0, 0);
      setCopyFeedback(null);
    }
    viewRef.current = next;
    setView(next);
  };

  const navigation = useMemo(
    () =>
      new NavigationBroker(reports, (failure) => {
        setConfirmation(null);
        if (failure === "link-changed") {
          transitionView({ kind: "error", problem: "link-changed" });
        }
      }, () => lockedRef.current),
    [reports],
  );
  const clipboard = useMemo(
    () =>
      new ClipboardBroker({
        reports,
        getWorkGeneration: () => work.generation,
        isLocked: () => lockedRef.current,
        onStatus: (status) => {
          // A fresh nonce per settlement forces a new DOM text node in the
          // live region, so repeat copies of the same value re-announce.
          copyNonceRef.current += 1;
          setCopyFeedback({
            target: copyTargetRef.current,
            status,
            nonce: copyNonceRef.current,
          });
        },
      }),
    [reports, work],
  );

  const clearReviewActions = (): void => {
    navigation.clearConfirmation();
    clipboard.invalidate();
    setConfirmation(null);
    setRevealed(new Set());
    setCopyFeedback(null);
  };

  const showReport = (report: AnalysisReport): void => {
    if (scanSuspended.current) return;
    clearReviewActions();
    transitionView({ kind: "result", active: reports.activate(report) });
  };

  const toggleReveal = (id: string): void => {
    if (lockedRef.current) return;
    setRevealed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const processOutcome = (outcome: DecoderOutcome): void => {
    if (scanSuspended.current) {
      if (outcome.kind === "multiple") outcome.preview.bitmap.close();
      return;
    }
    switch (outcome.kind) {
      case "no-result":
        transitionView({ kind: "error", problem: "no-result" });
        return;
      case "overflow":
        transitionView({ kind: "error", problem: "overflow" });
        return;
      case "unsupported":
        transitionView({ kind: "error", problem: "unsupported" });
        return;
      case "single":
        showReport(analyzeDecodeResult(outcome.result));
        return;
      case "multiple":
        transitionView({
          kind: "selection",
          entries: Object.freeze(
            outcome.detections.map((detection) => ({
              detection,
              report:
                detection.kind === "supported"
                  ? analyzeDecodeResult(detection.result)
                  : null,
            })),
          ),
          preview: retainSelectionPreview(work, outcome.preview),
        });
    }
  };

  const imageController = useMemo(
    () =>
      new ImageController({
        workerFactory: props.workerFactory,
        onResult: ({ outcome }) => {
          if (scanSuspended.current) {
            if (outcome.kind === "multiple") outcome.preview.bitmap.close();
            return;
          }
          processOutcome(outcome);
        },
        onProblem: (problem) => {
          if (scanSuspended.current) return;
          const mapped = problemFromImage(problem);
          if (mapped !== null) transitionView({ kind: "error", problem: mapped });
        },
      }),
    [props.workerFactory],
  );

  const chooseImages = (files: readonly File[]): void => {
    if (lockedRef.current) return;
    work.begin();
    transitionView({ kind: "reading" });
    imageController.choose(files);
  };

  const queueIntake = (entry: ShareIntakeEntry): void => {
    pendingShareRef.current = bufferShareIntake(pendingShareRef.current, entry);
    setShareRevision((current) => current + 1);
  };

  const receivePickerFiles = (files: readonly File[]): void => {
    if (files.length === 0) return;
    if (viewRef.current.kind !== "home" && viewRef.current.kind !== "error") return;
    if (!lockedRef.current && document.visibilityState === "visible") {
      chooseImages(files);
      return;
    }
    // Returning from the system picker can start a foreground release check
    // before change fires. Park the File handle, never its contents. The
    // bounded queue is drained only after unlock or cleared on a failed gate.
    if (viewRef.current.kind === "error") transitionView({ kind: "home" });
    const [file] = files;
    if (files.length === 1 && file !== undefined) queueIntake({ kind: "image", file });
    else queueIntake({ kind: "rejected", reason: "multiple-files" });
  };

  /** Cancels asynchronous capabilities without deciding whether a reviewed
   * report or buffered share must be discarded. Some browser APIs can still
   * resolve after cancellation, so their callbacks are lock-guarded below.
   */
  const cancelActiveWork = (): void => {
    work.suspend();
    imageController.cancel();
    const camera = cameraRef.current;
    cameraRef.current = null;
    camera?.cancel();
    resetCameraTasks();
    clearReviewActions();
    setCameraUi(EMPTY_CAMERA_UI);
  };

  /** One destructive teardown path for explicit navigation or a release gate
   * that has determined the current report can no longer remain authoritative.
   */
  const resetToHome = (clearPendingShare: boolean): void => {
    cancelActiveWork();
    reports.drop();
    if (clearPendingShare) {
      pendingShareRef.current = [];
      setShareRevision((current) => current + 1);
    }
    transitionView({ kind: "home" });
  };

  useLayoutEffect(() => {
    // A buffered share is pending work: an update must not reload this
    // document (discarding the in-memory file) while one waits to be consumed.
    const isIdle = (): boolean =>
      isRuntimeIdle({
        viewKind: viewRef.current.kind,
        hasActiveReport: reports.active !== null,
        hasOpenConfirmation: navigation.confirmation !== null,
        imageBusy: imageController.busy,
        cameraAttached: cameraRef.current !== null,
        cameraTaskBusy: cameraTaskCount.current > 0,
        clipboardBusy: clipboard.busy,
        hasPendingShare: pendingShareRef.current.length > 0,
        hasRetainedResources: work.hasRetainedResources,
      });
    const dropReport = (): void => resetToHome(true);
    props.bridge.isIdle = isIdle;
    props.bridge.dropReport = dropReport;

    return () => {
      // An unmounted App cannot authoritatively declare the document idle or
      // mutate its former report state. Do not overwrite a newer App's bridge.
      if (props.bridge.isIdle === isIdle) props.bridge.isIdle = () => false;
      if (props.bridge.dropReport === dropReport) {
        props.bridge.dropReport = () => undefined;
      }
    };
  }, [clipboard, imageController, navigation, props.bridge, reports, work]);

  useLayoutEffect(() => {
    const handler = (event: Event): void => {
      const detail = (event as CustomEvent<AppStatusDetail>).detail;
      if (detail.offlineState !== undefined) {
        setOfflineState(detail.offlineState);
        setUpdateActivationFeedback(null);
      }
      if (detail.locked !== undefined) {
        lockedRef.current = detail.locked;
        scanSuspended.current = detail.locked && detail.keepScan !== true;
        setLocked(detail.locked);
        if (detail.locked && detail.keepScan) {
          clearReviewActions();
        } else if (detail.locked) {
          // A lifecycle re-gate briefly locks controls even when the active
          // release has not changed. Cancel capabilities and any confirmation,
          // but preserve an already-reviewed report and parked share delivery.
          // If verification later fails, bridge.dropReport() takes the
          // destructive path. In-progress camera/image/selection views cannot
          // be resumed safely after cancellation, so return only those home.
          cancelActiveWork();
          const currentKind = viewRef.current.kind;
          if (
            currentKind === "reading" ||
            currentKind === "camera" ||
            currentKind === "selection"
          ) {
            transitionView({ kind: "home" });
          }
        }
      }
      if (detail.sharedImage !== undefined) {
        queueIntake({ kind: "image", file: detail.sharedImage });
      }
      if (detail.shareRejected !== undefined) {
        queueIntake({ kind: "rejected", reason: detail.shareRejected });
      }
    };
    props.statusEvents.addEventListener("status", handler);
    return () => props.statusEvents.removeEventListener("status", handler);
  }, [clipboard, navigation, props.statusEvents]);

  useEffect(() => {
    // A file drop must never navigate this document away from an active
    // review. Only the unlocked home view consumes the file as a new scan;
    // every other view prevents browser navigation without changing state.
    // Consult refs at event time: passive effect cleanup can lag one paint
    // behind navigation, leaving the previous render's handler briefly live.
    return installDropNavigationGuard((files) => {
      if (lockedRef.current || viewRef.current.kind !== "home") return;
      chooseImages(files);
    });
  }, [imageController, work]);

  useEffect(() => {
    // Lifecycle listeners can synchronously begin a release re-gate before
    // Preact has committed the matching `locked` state. Consult the
    // authoritative ref at effect time so a just-visible share cannot be
    // removed from the in-memory queue, handed to the decoder, and then lost
    // when that same re-gate cancels active work. The state dependency below
    // still re-runs this effect once verification unlocks the document.
    if (
      !canConsumeShare(
        lockedRef.current,
        view.kind,
        document.visibilityState,
      )
    ) {
      return;
    }
    const [entry, ...rest] = pendingShareRef.current;
    if (entry === undefined) return;
    pendingShareRef.current = rest;
    if (entry.kind === "image") {
      chooseImages([entry.file]);
      return;
    }
    transitionView({
      kind: "error",
      problem: shareRejectionProblem(entry.reason),
    });
  }, [locked, shareRevision, view.kind]);

  useEffect(() => {
    // A share buffered while hidden waits for the document to be shown; the
    // consumption gate above refuses hidden documents, so re-arm it here.
    const onVisible = (): void => {
      if (
        document.visibilityState === "visible" &&
        pendingShareRef.current.length > 0
      ) {
        setShareRevision((current) => current + 1);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  useEffect(() => {
    if (locked || view.kind !== "home") return;
    const onPaste = (event: ClipboardEvent): void => {
      const transfer = event.clipboardData;
      if (transfer === null) return;
      const files = filesFromDrop(transfer);
      if (files.length === 0) return;
      event.preventDefault();
      chooseImages(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [imageController, locked, view.kind, work]);

  useEffect(() => {
    if (
      props.serviceWorker === null ||
      offlineState !== "ready" ||
      locked ||
      view.kind !== "home"
    ) {
      return;
    }
    const check = (): void => {
      void props.serviceWorker?.checkForUpdateWhenIdle();
    };
    const timer = window.setTimeout(check, 0);
    window.addEventListener("online", check);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("online", check);
    };
  }, [cameraTaskRevision, locked, offlineState, props.serviceWorker, view.kind]);

  useEffect(() => {
    if (view.kind !== "camera" || videoRef.current === null) return;
    let adapter: CameraDecoderAdapter;
    try {
      adapter = new CameraDecoderAdapter(props.workerFactory);
    } catch {
      transitionView({ kind: "error", problem: "reader-stopped" });
      return;
    }
    const controller = new CameraController<DetectionResult>({
      video: videoRef.current,
      decoder: adapter,
      onAccepted: (accepted) => {
        if (scanSuspended.current) {
          accepted.preview?.close();
          return;
        }
        navigator.vibrate?.(30);
        if (accepted.kind === "single") {
          const detection = accepted.detections[0]?.result;
          if (detection?.kind === "supported") {
            showReport(analyzeDecodeResult(detection.result));
          } else {
            transitionView({ kind: "error", problem: "unsupported" });
          }
          return;
        }
        if (accepted.preview === null) {
          transitionView({ kind: "error", problem: "reader-stopped" });
          return;
        }
        const detections = accepted.detections.map((entry) => entry.result);
        transitionView({
          kind: "selection",
          entries: detections.map((detection) => ({
            detection,
            report:
              detection.kind === "supported"
                ? analyzeDecodeResult(detection.result)
                : null,
          })),
          preview: retainSelectionPreview(work, {
            bitmap: accepted.preview,
            width: accepted.preview.width,
            height: accepted.preview.height,
            positions: detections.map((detection) =>
              detection.kind === "supported"
                ? detection.result.position
                : detection.position,
            ),
          }),
        });
      },
      onOverflow: () => {
        if (!scanSuspended.current) transitionView({ kind: "error", problem: "overflow" });
      },
      onProblem: (problem) => {
        if (scanSuspended.current) return;
        const mapped = problemFromCamera(problem);
        if (mapped !== null) {
          transitionView({ kind: "error", problem: mapped });
        } else {
          setCameraUi((current) => ({
            ...current,
            notice: problem,
            noticeNonce: current.noticeNonce + 1,
          }));
        }
      },
      onDevices: (devices, activeDeviceId) => {
        if (scanSuspended.current) return;
        setCameraUi((current) => {
          // The controller blanks the device list while a new stream starts so
          // choices from the previous stream cannot be acted on. The picker
          // only renders above one device, so accepting that blank list
          // mid-switch would unmount the very control the user just operated
          // and drop keyboard focus to the document body. Hold the previous
          // choices until fresh enumeration replaces them; the active id below
          // still updates immediately, so the picker never shows a stale
          // selection.
          const switching = cameraTaskCount.current > 0;
          const retain = switching && devices.length === 0 && current.devices.length > 0;
          return {
            ...current,
            devices: retain ? current.devices : devices,
            activeDeviceId,
          };
        });
      },
      onCapabilities: (capabilities) => {
        if (scanSuspended.current) return;
        setCameraUi((current) => ({
          ...current,
          zoom: capabilities.zoom,
          zoomValue: capabilities.zoomValue ?? capabilities.zoom?.min ?? current.zoomValue,
          torchAvailable: capabilities.torch,
          torchEnabled: capabilities.torchEnabled,
        }));
      },
    });
    cameraRef.current = controller;
    const orientation = (): void => controller.orientationChanged();
    window.addEventListener("orientationchange", orientation);
    window.addEventListener("resize", orientation);
    screen.orientation?.addEventListener("change", orientation);
    setCameraUi((current) => ({ ...current, starting: true }));
    const start = controller.start();
    trackCameraTask(start);
    const finishStart = (): void => {
      if (cameraRef.current === controller) {
        setCameraUi((current) => ({ ...current, starting: false }));
      }
    };
    void start.then(finishStart, finishStart);
    return () => {
      window.removeEventListener("orientationchange", orientation);
      window.removeEventListener("resize", orientation);
      screen.orientation?.removeEventListener("change", orientation);
      controller.cancel();
      resetCameraTasks();
      if (cameraRef.current === controller) cameraRef.current = null;
    };
  }, [props.workerFactory, view.kind]);

  useLayoutEffect(() => {
    const suspendWork = (requireHidden: boolean): void => {
      if (requireHidden && document.visibilityState !== "hidden") return;
      work.suspend();
      imageController.cancel();
      cameraRef.current?.suspend(true);
      navigation.clearConfirmation();
      clipboard.invalidate();
      setConfirmation(null);
      setRevealed(new Set());
      const currentKind = viewRef.current.kind;
      if (currentKind === "reading") {
        transitionView({ kind: "error", problem: "image-stopped" });
      } else if (currentKind === "selection") {
        transitionView({ kind: "home" });
      }
    };
    const visibilitySuspend = (): void => suspendWork(true);
    const pageHide = (event: PageTransitionEvent): void => {
      suspendWork(false);
      if (!event.persisted) {
        props.bridge.dropReport();
      }
    };
    document.addEventListener("visibilitychange", visibilitySuspend);
    window.addEventListener("pagehide", pageHide);
    return () => {
      document.removeEventListener("visibilitychange", visibilitySuspend);
      window.removeEventListener("pagehide", pageHide);
    };
  }, [clipboard, imageController, navigation, props.bridge, work]);

  const goHome = (): void => {
    infoReturnViewRef.current = null;
    setUpdateActivationFeedback((current) =>
      current === "busy" ? null : current,
    );
    resetToHome(false);
  };

  const resumeCamera = (): void => {
    resetCameraTasks();
    setCameraUi(EMPTY_CAMERA_UI);
    work.begin();
    transitionView({ kind: "camera" });
  };

  const navigateInfo = (kind: "privacy" | "about" | "glossary"): void => {
    const current = viewRef.current;
    if (current.kind === "result" && reports.isLive(current.active)) {
      infoReturnViewRef.current = current;
    } else if (
      current.kind !== "privacy" &&
      current.kind !== "about" &&
      current.kind !== "glossary"
    ) {
      infoReturnViewRef.current = null;
      resetToHome(false);
    }
    transitionView({ kind });
  };

  const returnFromInfo = (): void => {
    const previous = infoReturnViewRef.current;
    infoReturnViewRef.current = null;
    if (previous !== null && reports.isLive(previous.active)) {
      transitionView(previous);
      return;
    }
    goHome();
  };

  const offline = offlineCopy(offlineState);
  const controlsDisabled = locked;
  const infoBackLabel =
    infoReturnViewRef.current === null
      ? COPY.backToScanner
      : COPY.backToReview;
  const cameraTaskBusy = cameraTaskCount.current > 0;
  // The visible workflow controls the affordance; the client rechecks the
  // full synchronous idle predicate before sending activation coordination.
  const updateInstall = presentUpdateInstall({
    offlineState,
    locked,
    home: view.kind === "home",
    serviceWorkerAvailable: props.serviceWorker !== null,
    feedback: updateActivationFeedback,
  });

  return (
    <div class={`app-shell view-${view.kind}`}>
      <a class="skip-link" href="#main-content">
        {COPY.skipToContent}
      </a>
      <header class="site-header">
        <button
          class="brand-button"
          type="button"
          aria-label={COPY.brandHomeLabel}
          onClick={goHome}
        >
          <span class="brand-mark" aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
          </span>
          <span>
            <strong>{COPY.brand}</strong>
            <small>{COPY.tagline}</small>
          </span>
        </button>
        <div class="header-actions">
          <nav aria-label={COPY.navInfoLabel}>
            <button
              type="button"
              aria-current={view.kind === "privacy" ? "page" : undefined}
              onClick={() => navigateInfo("privacy")}
            >
              {COPY.navPrivacy}
            </button>
            <button
              type="button"
              aria-current={view.kind === "about" ? "page" : undefined}
              onClick={() => navigateInfo("about")}
            >
              {COPY.navAbout}
            </button>
          </nav>
          <button
            type="button"
            class="theme-toggle"
            aria-label={COPY.themeToggleName}
            aria-pressed={theme === "dark"}
            title={theme === "dark" ? COPY.themeToLight : COPY.themeToDark}
            onClick={() => {
              props.themeController.toggle();
              setFollowsSystemTheme(false);
            }}
          >
            <span class="theme-toggle-label" aria-hidden="true">{COPY.themeToggleLabel}</span>
            <span class="theme-toggle-icon" aria-hidden="true">
              {theme === "dark" ? "☾" : "☀"}
            </span>
            <span class="theme-toggle-track" aria-hidden="true">
              <span />
            </span>
          </button>
        </div>
      </header>

      <main id="main-content" class="main-content" tabIndex={-1}>
        <div class={`offline-strip offline-${offlineState}`} role="status" aria-live="polite">
          <span class="status-dot" aria-hidden="true" />
          <span>
            <strong>{offline.heading}</strong> {offline.body}
          </span>
          {updateInstall.visible ? (
            <button
              type="button"
              class="compact-button"
              disabled={updateInstall.disabled}
              aria-describedby={updateInstall.message === null ? undefined : "update-feedback"}
              onClick={() => {
                const result = props.serviceWorker?.activateWaitingUpdate();
                setUpdateActivationFeedback(result?.status ?? "unavailable");
              }}
            >
              {COPY.installUpdate}
            </button>
          ) : null}
        </div>
        <div class="update-feedback-region" role="status" aria-live="polite">
          {updateInstall.message !== null ? (
            <p id="update-feedback" class="strip-feedback">
              {updateInstall.message}
            </p>
          ) : null}
        </div>
        <div
          class="version-lock-region"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {locked ? (
            <div class="version-lock-banner">
              <span class="lock-glyph" aria-hidden="true" />
              <div>
                <strong>{COPY.checkingVersionHeading}</strong>
                <p>{COPY.checkingVersionBody}</p>
              </div>
              {offlineState === "update-failed" ? (
                <button
                  type="button"
                  class="compact-button"
                  onClick={() => location.reload()}
                >
                  {COPY.reloadApp}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        {view.kind === "home" ? (
          <section class="hero" aria-labelledby="hero-title">
            <div class="eyebrow">{COPY.heroEyebrow}</div>
            <h1 id="hero-title" ref={viewHeadingRef} tabIndex={-1}>
              {COPY.primaryMessage}
            </h1>
            <p class="hero-copy">{COPY.heroCopy}</p>
            <div class="source-grid">
              <button
                type="button"
                class="source-card source-camera"
                disabled={controlsDisabled}
                onClick={() => {
                  work.begin();
                  transitionView({ kind: "camera" });
                }}
              >
                <span class="source-icon camera-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" focusable="false">
                    <path d="M4 8.5h3l1.4-2h7.2l1.4 2h3v10H4z" />
                    <circle cx="12" cy="13.5" r="3.25" />
                  </svg>
                </span>
                <strong>{COPY.sourceCameraTitle}</strong>
                <span>{COPY.sourceCameraBody}</span>
              </button>
              <label class={`source-card source-image${controlsDisabled ? " source-disabled" : ""}`}>
                <span class="source-icon image-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" focusable="false">
                    <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
                    <circle cx="8.25" cy="9" r="1.5" />
                    <path d="m5.5 17 4.5-4.5 3 3 2-2 3.5 3.5" />
                  </svg>
                </span>
                <strong>{COPY.sourceImageTitle}</strong>
                <span>{COPY.sourceImageBody}</span>
                <input
                  class="visually-hidden"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  disabled={controlsDisabled}
                  onChange={(event) => {
                    const files = Array.from(event.currentTarget.files ?? []);
                    event.currentTarget.value = "";
                    receivePickerFiles(files);
                  }}
                />
              </label>
            </div>
            <p class="microcopy intake-hint">{COPY.pasteHint}</p>
            <div class="privacy-promise">
              <span class="lock-glyph" aria-hidden="true" />
              <div>
                <strong>{COPY.privacyPromiseTitle}</strong>
                <p>{COPY.privacyStatement}</p>
              </div>
            </div>
            {/* A bare div maps to the generic role, which prohibits naming, so
                assistive technology discarded this group's aria-label entirely.
                The list roles restore the name and convey the step count; they
                are applied as roles rather than ol/li because the layout styles
                select on .steps div. */}
            <div class="steps" role="list" aria-label={COPY.stepsLabel}>
              <div role="listitem"><span>1</span><strong>{COPY.stepScan}</strong><small>{COPY.stepScanDetail}</small></div>
              <div role="listitem"><span>2</span><strong>{COPY.stepInspect}</strong><small>{COPY.stepInspectDetail}</small></div>
              <div role="listitem"><span>3</span><strong>{COPY.stepDecide}</strong><small>{COPY.stepDecideDetail}</small></div>
            </div>
          </section>
        ) : null}

        {view.kind === "reading" ? (
          <section class="center-card" aria-live="polite" aria-busy="true">
            <span class="reader-pulse" aria-hidden="true" />
            <h1 ref={viewHeadingRef} tabIndex={-1}>{COPY.readingHeading}</h1>
            <p>{COPY.readingBody}</p>
            <button type="button" class="secondary-button" onClick={goHome}>{COPY.cancel}</button>
          </section>
        ) : null}

        {view.kind === "camera" ? (
          <section
            class="scanner-panel"
            aria-labelledby="camera-title"
            aria-busy={cameraUi.starting || cameraTaskBusy}
          >
            <div class="section-heading">
              <div>
                <p class="eyebrow">{COPY.cameraEyebrow}</p>
                <h1 id="camera-title" ref={viewHeadingRef} tabIndex={-1}>
                  {COPY.cameraHeading}
                </h1>
              </div>
              <button type="button" class="secondary-button" onClick={goHome}>{COPY.cancel}</button>
            </div>
            <div class="video-frame">
              <video
                ref={videoRef}
                aria-label={COPY.videoPreviewLabel}
                autoPlay
                muted
                playsInline
              />
              <span class="corner corner-a" aria-hidden="true" />
              <span class="corner corner-b" aria-hidden="true" />
              <span class="corner corner-c" aria-hidden="true" />
              <span class="corner corner-d" aria-hidden="true" />
            </div>
            <p class="camera-search-status" role="status">
              {cameraUi.starting ? COPY.startingCamera : COPY.lookingForCode}
            </p>
            <div
              class="camera-notice-region"
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              {cameraUi.notice !== null ? (
                <p class="camera-notice">
                  <span key={cameraUi.noticeNonce}>
                    {cameraUi.notice === "torch-unavailable"
                      ? COPY.torchUnavailableBody
                      : cameraUi.notice === "zoom-unavailable"
                        ? COPY.zoomUnavailableBody
                        : COPY.switchUnavailableBody}
                  </span>
                </p>
              ) : null}
            </div>
            <div class="camera-controls" aria-busy={cameraTaskBusy}>
              {cameraUi.devices.length > 1 ? (
                <label>
                  {COPY.cameraSelectLabel}
                  <select
                    value={cameraUi.activeDeviceId ?? ""}
                    disabled={locked}
                    onChange={(event) => {
                      if (rejectWhileCameraTaskInFlight()) return;
                      const task = cameraRef.current?.switchDevice(event.currentTarget.value);
                      if (task !== undefined) trackCameraTask(task);
                    }}
                  >
                    {!cameraUi.devices.some(
                      (device) => device.deviceId === cameraUi.activeDeviceId,
                    ) ? (
                      <option value={cameraUi.activeDeviceId ?? ""} disabled>
                        {COPY.cameraSelectedAutomatically}
                      </option>
                    ) : null}
                    {cameraUi.devices.map((device, index) => (
                      <option value={device.deviceId} key={device.deviceId}>
                        {device.label || `${COPY.cameraSelectLabel} ${index + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {cameraUi.zoom !== null ? (
                <label>
                  <span class="camera-control-label">
                    {COPY.zoomLabel}{" "}
                    <output aria-hidden="true">
                      {Math.round(cameraUi.zoomValue * 10) / 10}×
                    </output>
                  </span>
                  <input
                    type="range"
                    aria-label={COPY.zoomLabel}
                    disabled={locked}
                    min={cameraUi.zoom.min}
                    max={cameraUi.zoom.max}
                    step={cameraUi.zoom.step}
                    value={cameraUi.zoomValue}
                    onInput={(event) => {
                      if (rejectWhileCameraTaskInFlight()) return;
                      const value = event.currentTarget.valueAsNumber;
                      const task = cameraRef.current?.setZoom(value);
                      if (task === undefined) return;
                      trackCameraTask(task);
                      void task.then((applied) => {
                        if (applied !== null) {
                          setCameraUi((current) => ({ ...current, zoomValue: applied }));
                        }
                      });
                    }}
                  />
                </label>
              ) : null}
              {cameraUi.torchAvailable ? (
                <button
                  type="button"
                  class="secondary-button"
                  disabled={locked}
                  aria-pressed={cameraUi.torchEnabled}
                  onClick={() => {
                    if (rejectWhileCameraTaskInFlight()) return;
                    const enabled = !cameraUi.torchEnabled;
                    const task = cameraRef.current?.setTorch(enabled);
                    if (task === undefined) return;
                    trackCameraTask(task);
                    void task.then((applied) => {
                      setCameraUi((current) => ({ ...current, torchEnabled: applied }));
                    });
                  }}
                >
                  {cameraUi.torchEnabled ? COPY.torchOff : COPY.torchOn}
                </button>
              ) : null}
            </div>
          </section>
        ) : null}

        {view.kind === "selection" ? (
          <section class="result-layout" aria-labelledby="selection-title">
            <div class="section-heading">
              <div>
                <p class="eyebrow">{COPY.selectionEyebrow}</p>
                <h1 id="selection-title" ref={viewHeadingRef} tabIndex={-1}>
                  {COPY.chooseQrHeading}
                </h1>
                <p>{COPY.chooseQrBody}</p>
              </div>
              <button type="button" class="secondary-button" onClick={goHome}>{COPY.cancel}</button>
            </div>
            <SelectionCanvas
              preview={view.preview}
              onUnavailable={() =>
                transitionView({ kind: "error", problem: "reader-stopped" })
              }
            />
            <ol class="selection-list">
              {view.entries.map((entry, index) => {
                const entryReport = entry.report;
                const payloadKind =
                  entryReport === null ? COPY.unsupportedCodeChip : kindLabel(entryReport);
                const position = view.preview.positions[index];
                const positionLabel =
                  position === undefined
                    ? COPY.positionUnavailable
                    : COPY.positionLabels[
                        selectionPositionLabel(
                          position,
                          view.preview.width,
                          view.preview.height,
                        )
                      ];
                const site = entryReport === null ? null : siteForReview(entryReport);
                const label = COPY.selectionOptionLabel(index + 1, positionLabel, payloadKind);
                if (entryReport === null) {
                  return (
                    <li key={entry.detection.originalIndex}>
                      <div
                        class="selection-option selection-option-unavailable"
                        role="group"
                        aria-disabled="true"
                        aria-label={`${label}, ${COPY.selectionUnavailable}`}
                      >
                        <span class="number-badge">{index + 1}</span>
                        <span class="selection-position">{positionLabel}</span>
                        <span class="kind-chip">{payloadKind}</span>
                        <span class="selection-unavailable">{COPY.selectionUnavailable}</span>
                      </div>
                    </li>
                  );
                }
                return (
                  <li key={entry.detection.originalIndex}>
                    <button
                      type="button"
                      class="selection-option"
                      disabled={locked}
                      aria-label={site === null ? label : `${label}, ${site.name}`}
                      onClick={() => {
                        if (!lockedRef.current) showReport(entryReport);
                      }}
                    >
                      <span class="number-badge">{index + 1}</span>
                      <span class="selection-location">
                        <span class="selection-position">{positionLabel}</span>
                        {site && <bdi dir="ltr" class="selection-site">{site.name}</bdi>}
                      </span>
                      <span class="kind-chip">{payloadKind}</span>
                      <span aria-hidden="true">→</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>
        ) : null}

        {view.kind === "error" ? (
          <ProblemView
            problemCode={view.problem}
            offlineIncomplete={offlineState === "incomplete"}
            braveIos={braveIos}
            locked={locked}
            headingRef={viewHeadingRef}
            onResumeCamera={resumeCamera}
            onChooseImages={receivePickerFiles}
            onDismiss={goHome}
          />
        ) : null}

        {view.kind === "result" ? (() => {
          const report = view.active.report;
          const status = statusForReport(report);
          const destination = reviewedDestination(report);
          const site = siteForReview(report);
          // Review-level signals first so the reasons the status card is
          // counting lead the list. Sorted here rather than in the analyzer:
          // tests/unit/analyzer.test.ts pins report.signals against the URL
          // corpus, and reportAsText keeps the analyzer's own order.
          const orderedSignals = [
            ...report.signals.filter((signal) => signal.level === "review"),
            ...report.signals.filter((signal) => signal.level !== "review"),
          ];
          return (
            <section class={site ? "result-layout web-result" : "result-layout"} aria-labelledby="result-title">
              <div class="result-topline">
                <span class="kind-chip">{kindLabel(report)}</span>
              </div>
              <div class="result-rail">
                <div class={`result-status status-${status.tone}`}>
                  <span class="status-symbol" aria-hidden="true">{status.tone === "review" ? "!" : "i"}</span>
                  <div>
                    <h1 id="result-title" ref={viewHeadingRef} tabIndex={-1}>
                      {status.heading}
                    </h1>
                    <p>{status.body}</p>
                  </div>
                </div>
                {site !== null ? (
                  <div class="destination-card">
                    <span>{site.label}</span>
                    <strong dir="ltr" class="site-name">{site.name}</strong>
                    {destination !== null && (
                      <>
                        <span>{COPY.actualDestination}</span>
                        <bdi dir="ltr">
                          <span class="destination-origin">{destination.parts.origin}</span>
                          <span class="destination-path">{destination.parts.path}</span>
                          <span class="destination-elided">{destination.parts.query}</span>
                          <span class="destination-elided">{destination.parts.fragment}</span>
                        </bdi>
                      </>
                    )}
                  </div>
                ) : null}
              </div>
              <div class="result-evidence">
              <div class="result-checks">
              {orderedSignals.length > 0 ? (
                <section aria-labelledby="signals-title">
                  <h2 id="signals-title">{COPY.signalsHeading}</h2>
                  <ul class="signal-list">
                    {orderedSignals.map((signal) => {
                      const title = translateSignalTitle(signal.title);
                      const showHosts = !locked && revealed.has("embedded-hosts");
                      return (
                        <li class={`signal-${signal.level}`} key={signal.code}>
                          <div>
                            {/* The level stays in the accessibility tree and
                                in the copied report; on screen the rule down
                                the left edge carries it, so four review rows
                                no longer read as four separate alarms. */}
                            <small class="signal-level">
                              {signal.level === "review"
                                ? COPY.signalNeedsReview
                                : COPY.signalContext}
                            </small>
                            <strong lang={title.lang}>{title.text}</strong>
                            <p lang={ENGLISH_EVIDENCE_LANG}>{signal.detail}</p>
                            {signal.privateHosts && (
                              <>
                                <button
                                  type="button"
                                  class="text-button"
                                  disabled={locked}
                                  aria-controls="embedded-hosts"
                                  aria-expanded={showHosts}
                                  onClick={() => toggleReveal("embedded-hosts")}
                                >
                                  {showHosts ? COPY.maskEmbedded : COPY.revealEmbedded}
                                </button>
                                <div id="embedded-hosts" hidden={!showHosts}>
                                  {showHosts && signal.privateHosts.map((host) => (
                                    <bdi dir="ltr" class="field-value">{host}</bdi>
                                  ))}
                                  <p class="microcopy">{COPY.embeddedPrivacy}</p>
                                </div>
                              </>
                            )}
                            <details class="signal-explainer">
                              <summary>{COPY.signalExplainerSummary}</summary>
                              <p>{SIGNAL_GLOSSARY[signal.code].explanation}</p>
                            </details>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ) : null}
              {/* The decision sits directly under the reasons for it. Before,
                  the whole decoded-contents table and the offline-limits note
                  came first, which put the primary action about 950px below
                  the last signal on a desktop viewport. */}
              <div class="result-actions">
              {report.actionPolicy === "open-web" && site !== null && destination !== null ? (
                <button
                  type="button"
                  class="primary-button action-button"
                  disabled={locked}
                  onClick={(event) =>
                    navigation.openReviewedLink(event, view.active, null)
                  }
                >
                  {COPY.openLink}
                </button>
              ) : null}
              {/* Gated on destination as well as the policy, so this button
                  and the confirmation dialog below share one condition. With
                  only the policy check, a report whose reviewed summary is
                  unavailable rendered an enabled button that could open no
                  dialog, and the confirmation it created held the runtime
                  non-idle. There is nothing to confirm without a destination
                  to show, so the button must not appear either. */}
              {report.actionPolicy === "confirm-web" && site !== null && destination !== null ? (
                <button
                  ref={confirmationTriggerRef}
                  type="button"
                  class="review-button action-button"
                  disabled={locked}
                  onClick={(event) => {
                    const next = navigation.beginConfirmation(event, view.active);
                    setConfirmation(next);
                  }}
                >
                  {COPY.continueToLink}
                </button>
              ) : null}
              <button
                type="button"
                class="secondary-button action-button"
                disabled={locked}
                onClick={(event) => {
                  copyTargetRef.current = COPY_REPORT_TARGET;
                  clipboard.copyReport(event, view.active, (live) =>
                    reportAsText({
                      report: live,
                      kindLabel: kindLabel(live),
                      statusHeading: statusForReport(live).heading,
                    }),
                  );
                }}
              >
                {COPY.copyReportButton}
              </button>
              {copyFeedback !== null &&
              copyFeedback.target === COPY_REPORT_TARGET ? (
                <p class="copy-status" aria-hidden="true">
                  {copyFeedbackText(copyFeedback)}
                </p>
              ) : null}
              {confirmation !== null &&
              destination !== null ? (
                <ConfirmationDialog
                  destination={destination.summary}
                  canonicalHref={destination.href}
                  locked={locked}
                  returnFocus={confirmationTriggerRef.current}
                  fallbackFocus={viewHeadingRef.current}
                  onOpen={(event) => {
                    navigation.openReviewedLink(event, view.active, confirmation);
                    setConfirmation(null);
                  }}
                  onCancel={() => {
                    navigation.clearConfirmation();
                    setConfirmation(null);
                  }}
                />
              ) : null}
              <button
                type="button"
                class="secondary-button action-button"
                onClick={goHome}
              >
                {COPY.scanAnother}
              </button>
              </div>
              </div>
              <div class="result-details">
              <section aria-labelledby="contents-title">
                <h2 id="contents-title">{COPY.contentsHeading}</h2>
                <div class="field-list">
                  {report.displayFields.map((field) => {
                    const revealRequested = revealed.has(field.id);
                    const isRevealed = revealRequested && !locked;
                    const valueId = `field-value-${field.id}`;
                    const fieldLabel = translateFieldLabel(field.label);
                    const sentenceLabel = fieldLabelForSentence(fieldLabel.text);
                    const copyTarget = `field:${field.id}`;
                    const visible = !field.sensitive || isRevealed;
                    return (
                      <div class="field-row" key={field.id}>
                        <div class="field-heading">
                          <span lang={fieldLabel.lang}>{fieldLabel.text}</span>
                          {field.sensitive ? <span class="sensitive-chip">{COPY.sensitiveChip}</span> : null}
                        </div>
                        <FieldValue
                          field={field}
                          label={fieldLabel.text}
                          revealRequested={revealRequested}
                          locked={locked}
                          valueId={valueId}
                        />
                        <div class="field-actions">
                          {field.sensitive ? (
                            <button
                              type="button"
                              class="text-button"
                              disabled={locked}
                              aria-controls={valueId}
                              aria-expanded={isRevealed}
                              aria-label={`${isRevealed ? COPY.mask : COPY.reveal} ${sentenceLabel}`}
                              onClick={() => toggleReveal(field.id)}
                            >
                              {isRevealed ? COPY.mask : COPY.reveal}
                            </button>
                          ) : null}
                          {visible && canCopyField(field) ? (
                            <button
                              type="button"
                              class="icon-button"
                              disabled={locked}
                              aria-label={COPY.copyField(sentenceLabel)}
                              title={COPY.copyField(sentenceLabel)}
                              onClick={(event) => {
                                copyTargetRef.current = copyTarget;
                                clipboard.copy(event, view.active, field);
                              }}
                            >
                              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                                <rect x="9" y="9" width="11" height="11" rx="2" />
                                <path d="M5 15V5a2 2 0 0 1 2-2h8" />
                              </svg>
                            </button>
                          ) : null}
                          {copyFeedback !== null && copyFeedback.target === copyTarget ? (
                            <span class="copy-feedback" aria-hidden="true">
                              {copyFeedbackText(copyFeedback)}
                            </span>
                          ) : null}
                        </div>
                        {visible && field.omittedCount !== undefined && field.omittedCount > 0 ? (
                          <p class="microcopy">
                            {COPY.omittedFromDisplay(field.omittedCount, field.count)}
                          </p>
                        ) : null}
                        {visible && !canCopyField(field) ? (
                          <p class="microcopy">{COPY.partialField(field.omittedDisplayScalars)}</p>
                        ) : null}
                        {visible && field.escapedForDisplay && canCopyField(field) ? (
                          <p class="microcopy">{COPY.escapedField}</p>
                        ) : null}
                        {field.sensitive ? <p class="microcopy">{COPY.revealWarning}</p> : null}
                      </div>
                    );
                  })}
                </div>
                <p class="clipboard-warning">{COPY.clipboardWarning}</p>
              </section>
              {report.kind === "web-url" ? (
                <section class="limitations" aria-labelledby="limits-title">
                  <h2 id="limits-title">{COPY.limitsHeading}</h2>
                  <p>{COPY.offlineLimitations}</p>
                  <p>{COPY.launchNotice}</p>
                </section>
              ) : null}
              </div>
              </div>
            </section>
          );
        })() : null}

        {view.kind === "privacy" ? (
          <article class="prose-card">
            <p class="eyebrow">{COPY.privacyEyebrow}</p>
            <h1 ref={viewHeadingRef} tabIndex={-1}>{COPY.privacyTitle}</h1>
            <p class="lead">{COPY.privacyStatement}</p>
            <h2>{COPY.privacyNoLookupHeading}</h2>
            <p>{COPY.privacyNoLookupBody}</p>
            <h2>{COPY.privacyNoHistoryHeading}</h2>
            <p>{COPY.privacyNoHistoryBody}</p>
            <h2>{COPY.privacyHostingHeading}</h2>
            <p>{COPY.privacyHostingBody}</p>
            <h2>{COPY.privacyActionsHeading}</h2>
            <p>{COPY.privacyActionsBody}</p>
            <button type="button" class="primary-button" onClick={returnFromInfo}>{infoBackLabel}</button>
          </article>
        ) : null}

        {view.kind === "about" ? (
          <AboutView
            headingRef={viewHeadingRef}
            theme={theme}
            followsSystemTheme={followsSystemTheme}
            release={{
              releaseId: props.releaseId,
              signingPublicKey: props.signingPublicKey,
              signingFingerprint: props.signingFingerprint,
              dnsKeyOwner: props.dnsKeyOwner,
              sourceRepository: props.sourceRepository,
            }}
            backLabel={infoBackLabel}
            onOpenGlossary={() => navigateInfo("glossary")}
            onUseSystemTheme={() => {
              props.themeController.useSystemTheme();
              setFollowsSystemTheme(true);
            }}
            onBack={returnFromInfo}
          />
        ) : null}

        {view.kind === "glossary" ? (
          <article class="prose-card">
            <p class="eyebrow">{COPY.glossaryEyebrow}</p>
            <h1 ref={viewHeadingRef} tabIndex={-1}>{COPY.glossaryTitle}</h1>
            <p class="lead">{COPY.glossaryLead}</p>
            <dl class="glossary-list">
              {SIGNAL_GLOSSARY_CODES.map((code) => (
                <div key={code}>
                  <dt>{SIGNAL_GLOSSARY[code].title}</dt>
                  <dd>{SIGNAL_GLOSSARY[code].explanation}</dd>
                </div>
              ))}
            </dl>
            <div class="prose-actions">
              <button
                type="button"
                class="secondary-button"
                onClick={() => navigateInfo("about")}
              >
                {COPY.backToAbout}
              </button>
              <button type="button" class="primary-button" onClick={returnFromInfo}>{infoBackLabel}</button>
            </div>
          </article>
        ) : null}

        {/*
          Always-mounted announcement region for copy results. The visible
          confirmations render beside the button that was clicked and stay
          out of the accessibility tree; the keyed span replaces its text
          node on every copy so repeat copies re-announce reliably.
        */}
        <p class="visually-hidden" role="status">
          {copyFeedback === null ? null : (
            <span key={copyFeedback.nonce}>
              {copyFeedbackText(copyFeedback)}
            </span>
          )}
        </p>
      </main>

      <footer>
        <p>{COPY.footerFacts}</p>
        <p>{COPY.footerLicense}</p>
      </footer>
    </div>
  );
}
