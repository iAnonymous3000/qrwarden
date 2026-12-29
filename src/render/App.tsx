import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";

import { ClipboardBroker } from "../action/clipboard";
import { PointerSequence } from "../action/pointerSequence";
import {
  NavigationBroker,
  type OpenConfirmation,
} from "../action/navigation";
import { analyzeDecodeResult } from "../analyzer";
import { ReportStore, selectedReport, type ActiveReport, type ReviewReport, type Selection } from "../app/reportState";
import { isRuntimeIdle } from "../app/runtimeIdle";
import {
  bufferShareIntake,
  canResumeIntake,
  shareRejectionProblem,
  type ShareIntakeEntry,
  type ShareRejectionReason,
} from "../app/shareIntake";
import { orderDetections, selectionPositionLabel } from "../app/selection";
import { SelectionView } from "./SelectionView";
import { redactedSummary } from "./review";
import { PROBLEM_COPY, type ProblemCode } from "../app/problems";
import { WorkState } from "../app/workState";
import { CameraController, type CameraProblem } from "../camera/controller";
import { CameraDecoderAdapter, acceptedCameraOutcome } from "../camera/decoderAdapter";
import { COPY } from "../copy";
import type {
  DecodeResult,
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
import { isInstalledWindow } from "./installGuidance";
import { detectBraveIos } from "./braveGuidance";
import { ResultView, COPY_REPORT_TARGET, copyFeedbackText, type CopyFeedback } from "./ResultView";
import { ImagePicker, type PickerHandlers } from "./ImagePicker";
import { ProblemView } from "./ProblemView";
import { SIGNAL_GLOSSARY, SIGNAL_GLOSSARY_CODES } from "./signalGlossary";
import type { ThemeController } from "./theme";
import {
  presentUpdateInstall,
  type UpdateActivationFeedback,
} from "./updateInstallPresentation";

// For a single camera result, keep only the coarse region on the final
// matched frame. Never retain the frame, its dimensions or the corners.
function reviewReport(result: DecodeResult, frame?: { width: number; height: number }): ReviewReport {
  return Object.freeze({
    ...analyzeDecodeResult(result),
    source: result.source,
    ...(frame && result.source === "camera"
      ? { cameraRegion: selectionPositionLabel(result.position, frame.width, frame.height) }
      : {}),
  });
}

export interface RuntimeBridge {
  isIdle: () => boolean;
  hasReport: () => boolean;
  dropReport: () => void;
}

export interface AppStatusDetail {
  readonly offlineState?: OfflineState;
  readonly updateAvailable?: boolean;
  readonly canInstallWhileLocked?: boolean;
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
  readonly development: boolean;
  readonly releaseId: string;
  readonly signingPublicKey: string;
  readonly signingFingerprint: string;
  readonly dnsKeyOwner: string;
  readonly sourceRepository: string | null;
  readonly statusEvents: EventTarget;
  readonly bridge: RuntimeBridge;
  readonly themeController: ThemeController;
}

type PickerState =
  | { readonly kind: "choosing"; readonly input: HTMLInputElement }
  | { readonly kind: "returned"; readonly selection: readonly [File] | "multiple" };

type View =
  | { readonly kind: "home"; readonly choiceCleared?: boolean }
  | { readonly kind: "camera" }
  | { readonly kind: "reading" }
  | { readonly kind: "share"; readonly file: File }
  | ({ readonly kind: "selection" } & Selection)
  | { readonly kind: "result"; readonly active: ActiveReport<ReviewReport> }
  | { readonly kind: "error"; readonly problem: ProblemCode }
  | { readonly kind: "privacy" }
  | { readonly kind: "about" }
  | { readonly kind: "glossary" };

function offersImage(view: View): boolean {
  return view.kind === "home" ||
    (view.kind === "error" && PROBLEM_COPY[view.problem].imageFallback === true);
}

interface CameraUi {
  readonly devices: readonly Pick<MediaDeviceInfo, "deviceId" | "label">[];
  readonly awaitingDevices: boolean;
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
  awaitingDevices: false,
  activeDeviceId: null,
  zoom: null,
  zoomValue: 1,
  torchAvailable: false,
  torchEnabled: false,
  notice: null,
  noticeNonce: 0,
  starting: false,
});

const COPY_FEEDBACK_CLEAR_MS = 4000;

function offlineCopy(state: OfflineState): { heading: string; body?: string } {
  switch (state) {
    case "ready":
      return { heading: isInstalledWindow() ? COPY.readyOfflineInstalled : COPY.readyOfflineHeading };
    case "incomplete":
      return {
        heading: COPY.offlineIncompleteHeading,
        body: COPY.offlineIncompleteBody,
      };
    case "update-failed":
      return { heading: COPY.updateFailedHeading, body: COPY.updateFailedBody };
    case "preparing":
      return {
        heading: COPY.preparingOfflineHeading,
        body: COPY.preparingOfflineBody,
      };
  }
}

function documentTitleForView(kind: View["kind"]): string {
  const titles: Readonly<Record<View["kind"], string>> = {
    home: COPY.tagline,
    camera: COPY.titleCamera,
    reading: COPY.titleReading,
    share: COPY.sharePromptHeading,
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
    problem === "image-unconfirmed" ||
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

export function App(props: AppProps) {
  const reports = useMemo(() => new ReportStore<ReviewReport>(), []);
  const work = useMemo(() => new WorkState(), []);
  const [view, setView] = useState<View>({ kind: "home" });
  const viewRef = useRef<View>(view);
  const viewHeadingRef = useRef<HTMLHeadingElement>(null);
  const [pendingInfo, setPendingInfo] = useState<{
    kind: "privacy" | "about";
    trigger: HTMLButtonElement;
  } | null>(null);
  const leaveDialog = useRef<HTMLDialogElement>(null);
  const firstView = useRef(true);
  const [offlineState, setOfflineState] = useState(props.initialOfflineState);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [canInstallWhileLocked, setCanInstallWhileLocked] = useState(false);
  const [locked, setLocked] = useState(props.initialLocked);
  const lockedRef = useRef(props.initialLocked);
  // First control and same-release rechecks can freeze actions while the
  // current local decoder finishes. Other locks cancel that work as well.
  const scanSuspended = useRef(props.initialLocked);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const [copyFeedback, setCopyFeedback] = useState<CopyFeedback | null>(null);
  const copyNonceRef = useRef(0);
  const [confirmation, setConfirmation] =
    useState<OpenConfirmation<ReviewReport> | null>(null);
  const [updateActivationFeedback, setUpdateActivationFeedback] =
    useState<UpdateActivationFeedback>(null);
  const pointer = useMemo(() => new PointerSequence(), []);
  useLayoutEffect(() => pointer.retire(), [pointer, view, confirmation, pendingInfo]);
  const installRef = useRef<HTMLButtonElement>(null);
  const retryReportRef = useRef<HTMLButtonElement>(null);
  const retryingReport = useRef(false);
  const reportPaused = locked && offlineState === "update-failed" &&
    reports.active !== null && props.serviceWorker !== null;
  const [cameraUi, setCameraUi] = useState<CameraUi>(EMPTY_CAMERA_UI);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cameraPickerRef = useRef<HTMLSelectElement>(null);
  const cameraRef = useRef<CameraController<DetectionResult> | null>(null);
  const cameraTaskCount = useRef(0);
  const cameraTaskGeneration = useRef(0);
  const [cameraTaskRevision, setCameraTaskRevision] = useState(0);
  const [theme, setTheme] = useState(props.themeController.theme);
  const [followsSystemTheme, setFollowsSystemTheme] = useState(
    props.themeController.followsSystem,
  );
  const [braveIos, setBraveIos] = useState(false);
  // The native picker can outlive a foreground check or its originating
  // view. A synchronous lease also keeps sibling updates and paste out.
  const pickerRef = useRef<PickerState | null>(null);
  const [dragging, setDragging] = useState(false);
  const pendingShareRef = useRef<readonly ShareIntakeEntry[]>([]);
  const [intakeRevision, setIntakeRevision] = useState(0);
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
    // Recovery instructions should stay until another action.
    if (copyFeedback?.status !== "copied") return;
    const timer = window.setTimeout(
      () => setCopyFeedback(null),
      COPY_FEEDBACK_CLEAR_MS,
    );
    return () => window.clearTimeout(timer);
  }, [copyFeedback]);

  useLayoutEffect(() => {
    document.title = documentTitleForView(view.kind);
    // A rejected retry can render error → reading → error in one batch.
    // Announce the new problem even though the screen kind did not change.
    if (!firstView.current) viewHeadingRef.current?.focus({ preventScroll: true });
    firstView.current = false;
  }, [view]);

  useLayoutEffect(() => {
    // Disabling Install while the worker votes removes keyboard focus. Give
    // it back on deferral unless the user has already moved elsewhere.
    if (updateActivationFeedback === "deferred" && (!locked || canInstallWhileLocked) &&
        view.kind === "home" && document.activeElement === document.body) {
      installRef.current?.focus({ preventScroll: true });
    }
  }, [locked, canInstallWhileLocked, updateActivationFeedback, view.kind]);

  useLayoutEffect(() => {
    // Disabled controls and a disappearing retry button can leave keyboard
    // focus on the document. Avoid moving it if the user has moved on.
    if (reportPaused && document.activeElement === document.body) {
      retryReportRef.current?.focus();
    }
    if (retryingReport.current && (!locked || reports.active === null)) {
      retryingReport.current = false;
      if (!locked && document.activeElement === document.body) viewHeadingRef.current?.focus();
    }
  }, [reportPaused, locked, reports, view]);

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
  // and focusable. The slider can update its own pending target, while
  // overlapping operations on other controls are rejected. The
  // forced re-render snaps a controlled select or slider back to the value the
  // camera actually committed, so a rejected gesture cannot desync the DOM.
  const rejectWhileCameraTaskInFlight = (): boolean => {
    if (cameraTaskCount.current === 0) return false;
    setCameraTaskRevision((current) => current + 1);
    return true;
  };

  useLayoutEffect(() => {
    const dialog = leaveDialog.current;
    if (!dialog || !pendingInfo) return;
    dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, [pendingInfo]);

  const transitionView = (next: View): void => {
    // The leave question belongs to this view and its pending intake. A
    // repeated version check can revoke review actions without replacing
    // either, so only a transition or an explicit answer retires it.
    setPendingInfo(null);
    const previous = viewRef.current;
    if (previous !== next) {
      pickerRef.current = null;
      setDragging(false);
    }
    if (previous.kind !== next.kind) {
      window.scrollTo(0, 0);
      setCopyFeedback(null);
    }
    viewRef.current = next;
    setView(next);
  };

  // An old event may arrive after a new scan or even after returning to
  // the same report. View identity retires those handlers immediately.
  const canInteract = (): boolean =>
    viewRef.current === view && !lockedRef.current && document.visibilityState === "visible";

  const navigation = useMemo(
    () =>
      new NavigationBroker(reports, (failure) => {
        setConfirmation(null);
        if (failure === "link-changed") {
          reports.drop();
          transitionView({ kind: "error", problem: "link-changed" });
        }
      }, () => lockedRef.current || viewRef.current.kind !== "result"),
    [reports],
  );
  const clipboard = useMemo(
    () =>
      new ClipboardBroker({
        reports,
        getWorkGeneration: () => work.generation,
        isLocked: () => lockedRef.current || viewRef.current.kind !== "result",
        onStatus: (status, fieldId) => {
          // A fresh nonce per settlement forces a new DOM text node in the
          // live region, so repeat copies of the same value re-announce.
          copyNonceRef.current += 1;
          setCopyFeedback({
            target: fieldId === null ? COPY_REPORT_TARGET : `field:${fieldId}`,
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

  const showReport = (report: ReviewReport): void => {
    if (scanSuspended.current) return;
    clearReviewActions();
    transitionView({ kind: "result", active: reports.activate(report) });
  };

  const ownsReview = (): boolean =>
    canInteract() && view.kind === "result" && reports.isLive(view.active) &&
    navigation.confirmation === confirmation;

  const toggleReveal = (id: string): void => {
    if (!ownsReview() || confirmation !== null) return;
    setRevealed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const processOutcome = (outcome: DecoderOutcome, frame?: { width: number; height: number }): void => {
    if (scanSuspended.current) return;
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
        showReport(reviewReport(outcome.result, frame));
        return;
      case "multiple":
        // Preserve unreadable positions when there is at least one real choice.
        if (!outcome.detections.some(({ kind }) => kind === "supported")) {
          transitionView({ kind: "error", problem: "unsupported" });
          return;
        }
        transitionView({
          kind: "selection",
          entries: orderDetections(
            outcome.detections.map((detection) => ({
              originalIndex: detection.originalIndex,
              position: detection.kind === "supported" ? detection.result.position : detection.position,
              report:
                detection.kind === "supported"
                  ? reviewReport(detection.result)
                  : null,
            })),
          ),
          width: outcome.width,
          height: outcome.height,
        });
    }
  };

  const imageController = useMemo(
    () =>
      new ImageController({
        workerFactory: props.workerFactory,
        onResult: ({ outcome }) => {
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

  const startReading = (files: readonly File[]): void => {
    work.begin();
    transitionView({ kind: "reading" });
    imageController.choose(files);
  };

  const chooseImages = (files: readonly File[]): void => {
    if (!lockedRef.current && offersImage(viewRef.current)) startReading(files);
  };

  const queueIntake = (entry: ShareIntakeEntry): void => {
    pendingShareRef.current = bufferShareIntake(pendingShareRef.current, entry);
    setIntakeRevision((current) => current + 1);
  };

  const receivePickerFiles = (files: readonly File[]): void => {
    if (files.length === 0) return;
    if (!offersImage(viewRef.current)) return;
    if (!lockedRef.current && document.visibilityState === "visible") {
      chooseImages(files);
      return;
    }
    // Returning from the system picker can start a foreground release check
    // before change fires. The picker still owns this turn, even if an
    // older installation delivered a share in the meantime. Retain at most
    // one file handle until unlock. Leaving the view cancels it.
    if (viewRef.current.kind === "error") transitionView({ kind: "home" });
    const [file] = files;
    pickerRef.current = {
      kind: "returned",
      selection: files.length === 1 && file !== undefined ? [file] : "multiple",
    };
    setIntakeRevision((current) => current + 1);
  };

  const picker: PickerHandlers = {
    begin(input) {
      // If the browser omitted cancel, clicking this same input again
      // may reopen it. A returned selection already owns the next scan.
      if (!canInteract() || !input.isConnected || pickerRef.current?.kind === "returned") return false;
      pickerRef.current = { kind: "choosing", input };
      setDragging(false);
      return true;
    },
    finish(input, files) {
      // A native change can arrive without a preceding click (e.g. a
      // browser-supplied selection). An old or detached input never wins.
      const owner = pickerRef.current;
      if (!input.isConnected || viewRef.current !== view || owner?.kind === "returned" ||
          (owner?.kind === "choosing" && owner.input !== input)) return;
      pickerRef.current = null;
      // Choosing or canceling a file is a distinct native interaction.
      pointer.reset();
      if (files.length === 0) {
        setIntakeRevision((current) => current + 1);
        return;
      }
      receivePickerFiles(files);
    },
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
      setIntakeRevision((current) => current + 1);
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
        imageBusy: pickerRef.current !== null || imageController.busy,
        cameraAttached: cameraRef.current !== null,
        cameraTaskBusy: cameraTaskCount.current > 0,
        clipboardBusy: clipboard.busy,
        hasPendingShare: pendingShareRef.current.length > 0,
      });
    const dropReport = (): void => resetToHome(true);
    const hasReport = (): boolean => reports.active !== null;
    props.bridge.isIdle = isIdle;
    props.bridge.hasReport = hasReport;
    props.bridge.dropReport = dropReport;

    return () => {
      // An unmounted App cannot authoritatively declare the document idle or
      // mutate its former report state. Do not overwrite a newer App's bridge.
      if (props.bridge.isIdle === isIdle) props.bridge.isIdle = () => false;
      if (props.bridge.hasReport === hasReport) props.bridge.hasReport = () => false;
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
      }
      if (detail.updateAvailable !== undefined) {
        setUpdateAvailable(detail.updateAvailable);
        // A waiting worker can release its prepare lease when another
        // tab is busy. Keep a visible outcome for the person who tried.
        setUpdateActivationFeedback((current) => {
          if (!detail.updateAvailable || (current !== "started" && current !== "deferred")) return null;
          return lockedRef.current && !detail.canInstallWhileLocked ? current : "deferred";
        });
      }
      if (detail.locked !== undefined) {
        lockedRef.current = detail.locked;
        setCanInstallWhileLocked(detail.canInstallWhileLocked === true);
        scanSuspended.current = detail.locked && detail.keepScan !== true;
        setLocked(detail.locked);
        if (detail.locked && detail.keepScan) {
          clearReviewActions();
        } else if (detail.locked) {
          // A lifecycle re-gate briefly locks controls even when the active
          // release has not changed. Cancel capabilities and any confirmation,
          // but preserve an already-reviewed report and parked share delivery.
          // If releases disagree, bridge.dropReport() takes the destructive
          // path. In-progress camera/image/selection views cannot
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

  useLayoutEffect(() => {
    // A transition claims its input synchronously. Passive listener cleanup
    // can lag a render, so paste and drop consult the same live view as the
    // share queue and picker. Never let a drop navigate away from a review.
    const canReceive = (): boolean =>
      canInteract() && pickerRef.current === null && offersImage(view);
    const removeDropGuard = installDropNavigationGuard((files) => {
      if (canReceive()) chooseImages(files);
    }, (active) => setDragging(active && canReceive()));
    const onPaste = (event: ClipboardEvent): void => {
      if (!canReceive() || event.clipboardData === null) return;
      const files = filesFromDrop(event.clipboardData);
      if (files.length === 0) return;
      event.preventDefault();
      chooseImages(files);
    };
    window.addEventListener("paste", onPaste);
    return () => {
      removeDropGuard();
      window.removeEventListener("paste", onPaste);
    };
  }, [imageController, view, work]);

  useEffect(() => {
    // Lifecycle listeners can synchronously begin a release re-gate before
    // Preact has committed the matching `locked` state. Consult the
    // authoritative ref at effect time so a just-visible share cannot be
    // removed from the in-memory queue, handed to the decoder, and then lost
    // when that same re-gate cancels active work. The state dependency below
    // still re-runs this effect once verification unlocks the document.
    if (
      pendingInfo !== null || pickerRef.current?.kind === "choosing" ||
      !canResumeIntake(
        lockedRef.current,
        viewRef.current.kind,
        document.visibilityState,
      )
    ) {
      return;
    }
    if (pickerRef.current?.kind === "returned") {
      const { selection } = pickerRef.current;
      pickerRef.current = null;
      if (selection === "multiple") transitionView({ kind: "error", problem: "choose-one-image" });
      else chooseImages(selection);
      return;
    }
    const [entry, ...rest] = pendingShareRef.current;
    if (entry === undefined) return;
    pendingShareRef.current = rest;
    if (entry.kind === "image") {
      transitionView({ kind: "share", file: entry.file });
      return;
    }
    transitionView({
      kind: "error",
      problem: shareRejectionProblem(entry.reason),
    });
  }, [locked, intakeRevision, view.kind, pendingInfo]);

  useEffect(() => {
    // An image returned while hidden waits for the document to be shown. The
    // consumption gate above refuses hidden documents, so re-arm it here.
    const onVisible = (): void => {
      if (
        document.visibilityState === "visible" &&
        (pickerRef.current?.kind === "returned" || pendingShareRef.current.length > 0)
      ) {
        setIntakeRevision((current) => current + 1);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  useEffect(() => {
    if (
      props.serviceWorker === null ||
      offlineState !== "ready" ||
      updateAvailable ||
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
  }, [cameraTaskRevision, locked, offlineState, updateAvailable, props.serviceWorker, intakeRevision, view.kind]);

  useEffect(() => {
    if (view.kind !== "camera" || viewRef.current !== view || work.suspended ||
        videoRef.current === null) return;
    const ownsView = (): boolean => viewRef.current === view && !scanSuspended.current;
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
        if (!ownsView()) return;
        const outcome = acceptedCameraOutcome(accepted);
        if (outcome === null) {
          transitionView({ kind: "error", problem: "reader-stopped" });
          return;
        }
        processOutcome(outcome, accepted);
        try {
          navigator.vibrate?.(30);
        } catch {
          // Haptic feedback is optional, including when the browser denies it.
        }
      },
      onOverflow: () => {
        if (ownsView()) transitionView({ kind: "error", problem: "overflow" });
      },
      onProblem: (problem) => {
        if (!ownsView()) return;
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
      onDevices: (devices, activeDeviceId, enumerating = false) => {
        if (!ownsView()) return;
        // Losing the last alternative removes the picker. Move focus before
        // it disappears, unless the user has already moved to another control.
        if (!enumerating && devices.length <= 1 && cameraPickerRef.current !== null &&
            cameraPickerRef.current === document.activeElement) {
          viewHeadingRef.current?.focus();
        }
        // Assign fallback numbers from the full list. Filtering to the active
        // camera during a switch must not rename it while the picker has focus.
        setCameraUi((current) => ({
          ...current,
          awaitingDevices: enumerating && (current.awaitingDevices || current.devices.length > 1),
          devices: enumerating
            ? current.devices.filter((device) => device.deviceId === activeDeviceId)
            : devices.map(({ deviceId, label }, index) => ({
                deviceId,
                label: label.trim() || `${COPY.cameraSelectLabel} ${index + 1}`,
              })),
          activeDeviceId,
        }));
      },
      onCapabilities: (capabilities) => {
        if (!ownsView()) return;
        setCameraUi((current) => ({
          ...current,
          notice: null,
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
      if (ownsView() && cameraRef.current === controller) {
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
      if (viewRef.current.kind === "camera" && cameraRef.current === null) {
        transitionView({ kind: "error", problem: "camera-paused" });
      }
      cameraRef.current?.suspend(true);
      clearReviewActions();
      const currentKind = viewRef.current.kind;
      if (currentKind === "reading") {
        transitionView({ kind: "error", problem: "image-stopped" });
      } else if (currentKind === "selection") {
        // Leave only a notice, never a second copy of candidate reports.
        transitionView({ kind: "home", choiceCleared: true });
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
    if (viewRef.current !== view) return;
    setUpdateActivationFeedback((current) =>
      current === "busy" ? null : current,
    );
    resetToHome(false);
  };

  const resumeCamera = (): void => {
    if (!canInteract() || pickerRef.current !== null) return;
    resetCameraTasks();
    setCameraUi(EMPTY_CAMERA_UI);
    work.begin();
    transitionView({ kind: "camera" });
  };

  const navigateInfo = (kind: "privacy" | "about" | "glossary"): void => {
    if (viewRef.current !== view) return;
    // ReportStore owns the only retained report. Leaving the result retires
    // every reveal and pending action, even when the report can be revisited.
    if (reports.active !== null) {
      clearReviewActions();
    } else {
      resetToHome(false);
    }
    transitionView({ kind });
  };

  const requestInfo = (kind: "privacy" | "about", trigger: HTMLButtonElement): void => {
    if (viewRef.current !== view) return;
    if (view.kind === "camera" || view.kind === "reading" || view.kind === "selection" || view.kind === "share" ||
        pickerRef.current?.kind === "returned") {
      setPendingInfo({ kind, trigger });
    } else {
      navigateInfo(kind);
    }
  };

  const finishInfoRequest = (control: HTMLElement, leave: boolean): void => {
    // Dismissing the dialog keeps the same scan. View identity alone
    // cannot tell a late click on a retired button from the current one.
    const dialog = leaveDialog.current;
    if (!pendingInfo || !dialog?.open || !dialog.isConnected || !dialog.contains(control) ||
        viewRef.current !== view || (leave && !canInteract())) return;
    dialog.close();
    if (leave) navigateInfo(pendingInfo.kind);
    else {
      setPendingInfo(null);
      pendingInfo.trigger.focus({ preventScroll: true });
    }
  };

  const returnFromInfo = (): void => {
    if (viewRef.current !== view) return;
    const active = reports.active;
    if (active === null) goHome();
    else transitionView({ kind: "result", active });
  };

  const offline = offlineCopy(offlineState);
  const controlsDisabled = locked;
  const preparingSources = locked && offlineState !== "update-failed";
  const infoBackLabel =
    reports.active === null
      ? COPY.backToScanner
      : COPY.backToReview;
  const cameraTaskBusy = cameraTaskCount.current > 0;
  const zoomValue = cameraRef.current?.pendingZoom ?? cameraUi.zoomValue;
  // The visible workflow controls the affordance; the client rechecks the
  // full synchronous idle predicate before sending activation coordination.
  const updateInstall = presentUpdateInstall({
    updateAvailable,
    canInstallWhileLocked,
    locked,
    home: view.kind === "home",
    serviceWorkerAvailable: props.serviceWorker !== null,
    feedback: updateActivationFeedback,
  });

  return (
    <div
      class={`app-shell view-${view.kind}`}
      onClickCapture={(event) => {
        // A quick exit must always work, even where a previous dialog
        // button used to be. Record the exit to protect what comes next.
        if (event.target instanceof Element && event.target.closest("[data-dismiss]")) {
          pointer.reset();
        }
        if (!pointer.repeated(event)) return;
        // Stop both Preact actions and native label/input activation.
        event.stopPropagation();
        event.preventDefault();
      }}
      onKeyDownCapture={(event) => {
        // Escape then an immediate click on the trigger is a fresh choice.
        if (event.isTrusted) pointer.reset();
        if (event.repeat && event.key === "Enter" && event.target instanceof HTMLButtonElement) {
          event.preventDefault();
        }
      }}
    >
      <a class="skip-link" href="#main-content">
        {COPY.skipToContent}
      </a>
      <header class="site-header">
        <div class="brand-group">
          <button
            class="brand-button"
            type="button"
            aria-label={COPY.brandHomeLabel}
            aria-describedby={props.development ? "build-notice" : undefined}
            data-dismiss=""
            onClick={goHome}
          >
            <span class="brand-mark" aria-hidden="true">
              <span />
              <span />
              <span />
              <span />
            </span>
            <strong>{COPY.brand}</strong>
          </button>
          {props.development && <span class="build-compact" aria-hidden="true">{COPY.testBuild}</span>}
        </div>
        {props.development && <p class="build-notice" id="build-notice">{COPY.developmentBuild}</p>}
        <div class="header-actions">
          <nav aria-label={COPY.navInfoLabel}>
            <button
              type="button"
              aria-current={view.kind === "privacy" ? "page" : undefined}
              onClick={(event) => requestInfo("privacy", event.currentTarget)}
            >
              {COPY.navPrivacy}
            </button>
            <button
              type="button"
              aria-current={view.kind === "about" ? "page" : undefined}
              onClick={(event) => requestInfo("about", event.currentTarget)}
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
              <svg viewBox="0 0 24 24" focusable="false">
                {theme === "dark" ? (
                  <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0" />
                ) : (
                  <path d="M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z" />
                )}
              </svg>
            </span>
          </button>
        </div>
      </header>

      <main id="main-content" class="main-content" tabIndex={-1}>
        {pendingInfo && (
          <dialog class="confirm-dialog" ref={leaveDialog} aria-labelledby="leave-title"
            aria-describedby="leave-body" onCancel={(event) => {
              event.preventDefault();
              finishInfoRequest(event.currentTarget, false);
            }}>
            <h2 id="leave-title">{COPY.leaveScanHeading}</h2>
            <p id="leave-body">{view.kind === "share" ? COPY.leaveShareBody : COPY.leaveScanBody}</p>
            <div class="dialog-actions">
              <button type="button" class="secondary-button" data-dismiss=""
                onClick={(event) => finishInfoRequest(event.currentTarget, false)}>
                {COPY.stayHere}
              </button>
              <button type="button" class="primary-button" disabled={locked}
                onClick={(event) => finishInfoRequest(event.currentTarget, true)}>
                {pendingInfo.kind === "privacy" ? COPY.goToPrivacy : COPY.goToAbout}
              </button>
            </div>
          </dialog>
        )}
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
                <strong>
                  {offlineState === "update-failed" ? COPY.updateFailedHeading : COPY.checkingVersionHeading}
                </strong>
                <p id="version-lock-body">
                  {offlineState === "preparing" && <span>{COPY.preparingOfflineHeading} </span>}
                  {reportPaused ? COPY.reviewPausedBody :
                    offlineState === "update-failed" ? COPY.versionFailed : COPY.checkingVersionBody}
                </p>
                {reportPaused && (
                  <div class="report-recovery">
                    <button type="button" class="primary-button" ref={retryReportRef}
                      aria-describedby="version-lock-body" onClick={(event) => {
                        if (viewRef.current !== view || !lockedRef.current ||
                            !event.currentTarget.isConnected || document.visibilityState !== "visible") return;
                        retryingReport.current = true;
                        props.serviceWorker?.retryReportVerification();
                      }}>
                      {COPY.retryVerification}
                    </button>
                    <button type="button" class="secondary-button" data-dismiss="" onClick={goHome}>
                      {COPY.clearResult}
                    </button>
                  </div>
                )}
              </div>
              {offlineState === "update-failed" && !reportPaused ? (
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

        {view.kind === "home" && view.choiceCleared && (
          <p class="strip-feedback" id="choice-cleared" role="status">{COPY.choiceClearedBody}</p>
        )}
        {view.kind === "home" ? (
          <section class="hero" aria-labelledby="hero-title">
            <div class="hero-intro">
              <svg class="scan-mark" viewBox="0 0 120 90" aria-hidden="true" focusable="false">
                <path class="scan-corners" d="M22 25V13q0-5 5-5h12m42 0h12q5 0 5 5v12M22 65v12q0 5 5 5h12m42 0h12q5 0 5-5V65" />
                <path fillRule="evenodd" d="M35 20h20v20H35zm5 5v10h10V25zm25-5h20v20H65zm5 5v10h10V25zM35 50h20v20H35zm5 5v10h10V55z"/>
                <path d="M43 28h4v4h-4zm30 0h4v4h-4zM43 58h4v4h-4zM60 50h10v5h-5v10h-5zm15 0h10v10h-5v-5h-5zm-5 10h5v10H65v-5h5zm10 5h5v5h-5z"/>
                <path class="scan-line" d="M12 45h96" />
              </svg>
              <h1 id="hero-title" ref={viewHeadingRef} tabIndex={-1}
                aria-describedby={view.choiceCleared ? "choice-cleared" : undefined}>
                {COPY.primaryMessage}
              </h1>
              <p class="hero-copy">{COPY.heroCopy}</p>
            </div>
            <div class={dragging && !locked ? "sources drag-active" : "sources"}>
              <div class="source-grid" aria-busy={preparingSources || undefined}>
                <button
                  type="button"
                  class="source-card source-camera"
                  disabled={controlsDisabled}
                  onClick={resumeCamera}
                >
                  <span class="source-icon camera-icon" aria-hidden="true">
                    <svg viewBox="0 0 24 24" focusable="false">
                      <path d="M4 8.5h3l1.4-2h7.2l1.4 2h3v10H4z" />
                      <circle cx="12" cy="13.5" r="3.25" />
                    </svg>
                  </span>
                  <strong>{COPY.sourceCameraTitle}</strong>
                  <span>{preparingSources ? COPY.sourcePreparing : COPY.sourceCameraBody}</span>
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
                  <span id="image-source-hint">{preparingSources ? COPY.sourcePreparing : COPY.sourceImageBody}</span>
                  <ImagePicker disabled={controlsDisabled} handlers={picker} />
                </label>
              </div>
              <p class="microcopy intake-hint">{COPY.pasteHint}</p>
              <p id="image-types" class="microcopy image-types">
                <span>{COPY.imageTypes}</span>
                <span>{COPY.imageDimensions}</span>
                <span>{COPY.imageSizeHelp}</span>
              </p>
            </div>
            <div class="privacy-promise">
              <span class="lock-glyph" aria-hidden="true" />
              <p>{COPY.privacyStatement}</p>
            </div>
          </section>
        ) : null}

        <div
          class={`offline-strip offline-${updateAvailable ? "update-ready" : offlineState}`}
          data-recovery={canInstallWhileLocked ? "" : undefined}
          role="status"
          aria-live="polite"
        >
          {(!locked || canInstallWhileLocked) && (
            <>
              <span class="status-dot" aria-hidden="true" />
              <span>
                {!locked && (
                  <span><strong>{offline.heading}</strong>{offline.body && ` ${offline.body}`}</span>
                )}
                {updateInstall.visible && (
                  <span class="offline-update-copy">
                    <strong>{COPY.updateReadyHeading}</strong> {COPY.updateReadyBody}
                  </span>
                )}
              </span>
            </>
          )}
          {!locked && view.kind === "home" && offlineState === "incomplete" && (
            <button type="button" class="compact-button" onClick={() => location.reload()}>
              {COPY.reloadApp}
            </button>
          )}
          {updateInstall.visible ? (
            <button
              type="button"
              class="compact-button"
              ref={installRef}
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

        {view.kind === "share" ? (
          <section class="center-card" aria-labelledby="share-title">
            <h1 id="share-title" ref={viewHeadingRef} tabIndex={-1} aria-describedby="share-prompt">
              {COPY.sharePromptHeading}
            </h1>
            <p id="share-prompt">{COPY.sharePromptBody}</p>
            <div class="recovery-actions">
              <button type="button" class="secondary-button" data-dismiss="" onClick={goHome}>
                {COPY.shareDiscard}
              </button>
              <button type="button" class="primary-button" disabled={locked} onClick={(event) => {
                if (event.isTrusted && canInteract()) startReading([view.file]);
              }}>
                {COPY.shareAccept}
              </button>
            </div>
          </section>
        ) : null}

        {view.kind === "reading" ? (
          <section class="center-card" aria-live="polite" aria-busy="true">
            <span class="reader-pulse" aria-hidden="true" />
            <h1 ref={viewHeadingRef} tabIndex={-1}>{COPY.readingHeading}</h1>
            <p>{COPY.readingBody}</p>
            <button type="button" class="secondary-button" data-dismiss="" onClick={goHome}>{COPY.cancel}</button>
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
              <button type="button" class="secondary-button" data-dismiss="" onClick={goHome}>{COPY.cancel}</button>
            </div>
            <div class="video-frame">
              {cameraUi.starting && <span class="camera-prompt">{COPY.awaitingCamera}</span>}
              <video
                ref={videoRef}
                aria-label={COPY.videoPreviewLabel}
                autoPlay
                muted
                playsInline
              />
              <div class="guide-area" aria-hidden="true">
                <div class="guide-square">
                  <span class="corner corner-a" />
                  <span class="corner corner-b" />
                  <span class="corner corner-c" />
                  <span class="corner corner-d" />
                </div>
              </div>
            </div>
            <p class="camera-search-status" role="status" aria-atomic="true">
              {cameraUi.notice === null && (cameraUi.starting ? COPY.startingCamera : COPY.lookingForCode)}
              <span class="camera-notice-region">
                {cameraUi.notice !== null && (
                  <span class="camera-notice" key={cameraUi.noticeNonce}>
                    {cameraUi.notice === "torch-unavailable"
                      ? COPY.torchUnavailableBody
                      : cameraUi.notice === "zoom-unavailable"
                        ? COPY.zoomUnavailableBody
                        : COPY.switchUnavailableBody}
                  </span>
                )}
              </span>
            </p>
            <div class="camera-controls" aria-busy={cameraTaskBusy}>
              {cameraUi.devices.length > 1 || cameraUi.awaitingDevices ? (
                <label>
                  {COPY.cameraSelectLabel}
                  <select
                    ref={cameraPickerRef}
                    value={cameraUi.activeDeviceId ?? ""}
                    disabled={locked}
                    aria-busy={cameraUi.awaitingDevices}
                    onChange={(event) => {
                      if (!canInteract() || cameraUi.awaitingDevices || rejectWhileCameraTaskInFlight()) return;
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
                    {cameraUi.devices.map((device) => (
                      <option value={device.deviceId} key={device.deviceId}>
                        {device.label}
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
                      {Math.round(zoomValue * 10) / 10}×
                    </output>
                  </span>
                  <input
                    type="range"
                    aria-label={COPY.zoomLabel}
                    disabled={locked}
                    min={cameraUi.zoom.min}
                    max={cameraUi.zoom.max}
                    step={cameraUi.zoom.step}
                    value={zoomValue}
                    onInput={(event) => {
                      const camera = cameraRef.current;
                      if (!canInteract() || camera === null) return;
                      const updating = camera.pendingZoom !== null;
                      if (!updating && rejectWhileCameraTaskInFlight()) return;
                      const task = camera.setZoom(event.currentTarget.valueAsNumber);
                      if (updating) setCameraTaskRevision((current) => current + 1);
                      else trackCameraTask(task);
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
                    if (!canInteract() || rejectWhileCameraTaskInFlight()) return;
                    const enabled = !cameraUi.torchEnabled;
                    const task = cameraRef.current?.setTorch(enabled);
                    if (task !== undefined) trackCameraTask(task);
                  }}
                >
                  {COPY.flashlight}{" "}
                  <span aria-hidden="true">{cameraUi.torchEnabled ? COPY.torchOn : COPY.torchOff}</span>
                </button>
              ) : null}
            </div>
          </section>
        ) : null}

        {view.kind === "selection" ? (
          <SelectionView
            view={view}
            locked={locked}
            headingRef={viewHeadingRef}
            onCancel={goHome}
            onChoose={(index) => {
              if (!canInteract()) return;
              const report = selectedReport(view, index);
              if (report) showReport(report);
            }}
          />
        ) : null}

        {view.kind === "error" ? (
          <ProblemView
            problemCode={view.problem}
            dragging={dragging && !locked}
            offlineIncomplete={offlineState === "incomplete"}
            braveIos={braveIos}
            locked={locked}
            headingRef={viewHeadingRef}
            onResumeCamera={resumeCamera}
            picker={picker}
            onDismiss={goHome}
          />
        ) : null}

        {view.kind === "result" ? (
          <ResultView
            report={view.active.report}
            headingRef={viewHeadingRef}
            locked={locked}
            revealed={revealed}
            feedback={copyFeedback}
            confirming={confirmation !== null}
            onDismiss={goHome}
            onToggle={toggleReveal}
            onReview={(event) => {
              if (ownsReview()) setConfirmation(navigation.beginConfirmation(event, view.active));
            }}
            onOpen={(event) => {
              if (!ownsReview()) return;
              // Retire this click before closing the dialog.
              pointer.retire();
              navigation.openReviewedLink(event, view.active, confirmation);
              setConfirmation(null);
            }}
            onCancel={() => {
              if (!ownsReview()) return;
              navigation.clearConfirmation();
              setConfirmation(null);
            }}
            onCopy={(event, field) => {
              if (!ownsReview() || confirmation !== null) return;
              setCopyFeedback(null);
              if (field !== null) {
                clipboard.copy(event, view.active, field);
              } else {
                clipboard.copyReport(event, view.active, redactedSummary);
              }
            }}
          />
        ) : null}

        {view.kind === "privacy" ? (
          <article class="prose-card">
            <div class="article-header">
              <p class="eyebrow">{COPY.privacyEyebrow}</p>
              <button type="button" class="text-button" onClick={returnFromInfo}>{infoBackLabel}</button>
            </div>
            <h1 ref={viewHeadingRef} tabIndex={-1}>{COPY.privacyTitle}</h1>
            <p class="lead">{COPY.privacyStatement}</p>
            <h2>{COPY.privacyNoLookupHeading}</h2>
            <p>{COPY.privacyNoLookupBody}</p>
            <h2>{COPY.privacyActionsHeading}</h2>
            <p>{COPY.privacyActionsBody}</p>
            <h2>{COPY.privacyShareHeading}</h2>
            <p>{COPY.privacyShareBody}</p>
            <h2>{COPY.privacyNoHistoryHeading}</h2>
            <p>{COPY.privacyNoHistoryBody}</p>
            <h2>{COPY.privacyHostingHeading}</h2>
            <p>{COPY.privacyHostingBody}</p>
            <p>{COPY.privacyNetworkReports}</p>
            <button type="button" class="primary-button" onClick={returnFromInfo}>{infoBackLabel}</button>
          </article>
        ) : null}

        {view.kind === "about" ? (
          <AboutView
            development={props.development}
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
            <div class="article-header">
              <p class="eyebrow">{COPY.glossaryEyebrow}</p>
              <button type="button" class="text-button" onClick={() => navigateInfo("about")}>
                {COPY.backToAbout}
              </button>
            </div>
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
