import { useRef } from "preact/hooks";
import type { RefObject } from "preact";

import { PROBLEM_COPY, type ProblemCode } from "../app/problems";
import { COPY } from "../copy";
import { ImagePicker, type PickerHandlers } from "./ImagePicker";

interface ProblemViewProps {
  readonly problemCode: ProblemCode;
  readonly offlineIncomplete: boolean;
  readonly braveIos: boolean;
  readonly locked: boolean;
  readonly dragging: boolean;
  readonly headingRef: RefObject<HTMLHeadingElement>;
  readonly onResumeCamera: () => void;
  readonly picker: PickerHandlers;
  readonly onDismiss: () => void;
}

export function ProblemView({
  problemCode,
  offlineIncomplete,
  braveIos,
  locked,
  dragging,
  headingRef,
  onResumeCamera,
  picker,
  onDismiss,
}: ProblemViewProps) {
  const imageInputRef = useRef<HTMLInputElement>(null);
  const problem = PROBLEM_COPY[problemCode];
  const offerReload = offlineIncomplete && problemCode === "reader-stopped";
  const canResumeCamera = problem.primaryAction === "resume-camera";
  const canRetryCamera = problem.primaryAction === "retry-camera";
  const hasCameraAction = canResumeCamera || canRetryCamera;
  const canChooseImage = problem.imageFallback === true;
  const isRecovery = problem.tone === "recovery";
  const dismissLabel = problem.dismissLabel ?? COPY.tryAnotherCode;

  const imagePicker = canChooseImage ? (
    <>
      <button
        type="button"
        aria-describedby="retry-image-types"
        class={`${hasCameraAction ? "secondary-button" : "primary-button"}${dragging ? " drag-target" : ""}`}
        disabled={locked}
        onClick={() => imageInputRef.current?.click()}
      >
        {COPY.chooseImage}
      </button>
      <ImagePicker trigger={imageInputRef} disabled={locked} handlers={picker} />
    </>
  ) : null;

  const dismissButton = (
    <button
      type="button"
      class={hasCameraAction || canChooseImage ? "secondary-button" : "primary-button"}
      disabled={locked}
      data-dismiss=""
      onClick={onDismiss}
    >
      {dismissLabel}
    </button>
  );

  return (
    <section
      class={`center-card ${isRecovery ? "recovery-card" : "error-card"}`}
      role="alert"
    >
      <span class={isRecovery ? "recovery-glyph" : "error-glyph"} aria-hidden="true">
        {canResumeCamera ? "↻" : isRecovery ? "i" : "!"}
      </span>
      <h1 ref={headingRef} tabIndex={-1}>{problem.heading}</h1>
      <p id={problemCode === "image-too-large" ? "retry-image-types" : undefined}>
        {offerReload ? COPY.offlineIncompleteBody : problem.body}
      </p>
      {canChooseImage && problemCode !== "image-too-large" && (
        <p id="retry-image-types" class="microcopy">{COPY.imageTypes}. {COPY.imageDimensions}</p>
      )}
      {problemCode === "camera-access-needed" && braveIos ? (
        <p>{COPY.braveIosCameraBody}</p>
      ) : null}
      {offerReload ? (
        <div class="recovery-actions">
          <button type="button" class="primary-button" disabled={locked} onClick={() => location.reload()}>
            {COPY.reloadApp}
          </button>
          {dismissButton}
        </div>
      ) : hasCameraAction ? (
        <div class="recovery-actions">
          <button
            type="button"
            class="primary-button"
            disabled={locked}
            onClick={onResumeCamera}
          >
            {canResumeCamera ? COPY.resumeScanning : COPY.retryCamera}
          </button>
          {canChooseImage ? imagePicker : dismissButton}
        </div>
      ) : canChooseImage ? (
        <div class="recovery-actions">
          {imagePicker}
          {dismissButton}
        </div>
      ) : (
        dismissButton
      )}
      {canChooseImage && !offerReload && <p class="microcopy intake-hint">{COPY.pasteHint}</p>}
      {hasCameraAction && canChooseImage && !offerReload && (
        <button type="button" class="text-button" data-dismiss="" onClick={onDismiss}>{COPY.backToScanner}</button>
      )}
    </section>
  );
}
