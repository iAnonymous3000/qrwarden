import { COPY } from "../copy";

export type ProblemCode =
  | "no-result"
  | "unsupported"
  | "overflow"
  | "image-too-large"
  | "unsupported-image-type"
  | "image-unreadable"
  | "image-unconfirmed"
  | "took-too-long"
  | "choose-one-image"
  | "share-busy"
  | "share-multiple-files"
  | "share-too-large"
  | "share-unsupported-type"
  | "share-unreadable"
  | "image-stopped"
  | "reader-stopped"
  | "link-changed"
  | "camera-unavailable"
  | "camera-access-needed"
  | "no-camera"
  | "camera-could-not-start"
  | "camera-stopped"
  | "camera-paused";

export interface ProblemCopy {
  readonly heading: string;
  readonly body: string;
  readonly primaryAction?: "resume-camera" | "retry-camera";
  readonly imageFallback?: boolean;
  readonly dismissLabel?: string;
  readonly tone: "danger" | "recovery";
}

export const PROBLEM_COPY: Readonly<Record<ProblemCode, ProblemCopy>> =
  Object.freeze({
    "no-result": {
      heading: COPY.noQrHeading,
      body: COPY.noQrBody,
      imageFallback: true,
      tone: "recovery",
    },
    unsupported: {
      heading: COPY.unsupportedCodeHeading,
      body: COPY.unsupportedCodeBody,
      imageFallback: true,
      tone: "recovery",
    },
    overflow: {
      heading: COPY.tooManyHeading,
      body: COPY.tooManyBody,
      imageFallback: true,
      tone: "recovery",
    },
    "image-too-large": {
      heading: COPY.imageTooLargeHeading,
      body: COPY.imageTooLargeBody,
      imageFallback: true,
      tone: "recovery",
    },
    "unsupported-image-type": {
      heading: COPY.unsupportedImageHeading,
      body: COPY.unsupportedImageBody,
      imageFallback: true,
      tone: "recovery",
    },
    "image-unreadable": {
      heading: COPY.imageUnreadableHeading,
      body: COPY.imageUnreadableBody,
      imageFallback: true,
      tone: "recovery",
    },
    "image-unconfirmed": {
      heading: COPY.imageUnconfirmedHeading,
      body: COPY.imageUnconfirmedBody,
      imageFallback: true,
      tone: "recovery",
    },
    "took-too-long": {
      heading: COPY.timeoutHeading,
      body: COPY.timeoutBody,
      imageFallback: true,
      tone: "recovery",
    },
    "choose-one-image": {
      heading: COPY.chooseOneImageHeading,
      body: COPY.chooseOneImageBody,
      imageFallback: true,
      tone: "recovery",
    },
    "share-busy": {
      heading: COPY.shareBusyHeading,
      body: COPY.shareBusyBody,
      imageFallback: true,
      dismissLabel: COPY.backToScanner,
      tone: "recovery",
    },
    "share-multiple-files": {
      heading: COPY.chooseOneImageHeading,
      body: COPY.shareMultipleFilesBody,
      imageFallback: true,
      dismissLabel: COPY.backToScanner,
      tone: "recovery",
    },
    "share-too-large": {
      heading: COPY.imageTooLargeHeading,
      body: COPY.shareTooLargeBody,
      imageFallback: true,
      dismissLabel: COPY.backToScanner,
      tone: "recovery",
    },
    "share-unsupported-type": {
      heading: COPY.unsupportedImageHeading,
      body: COPY.shareUnsupportedTypeBody,
      imageFallback: true,
      dismissLabel: COPY.backToScanner,
      tone: "recovery",
    },
    "share-unreadable": {
      heading: COPY.imageUnreadableHeading,
      body: COPY.shareUnreadableBody,
      imageFallback: true,
      dismissLabel: COPY.backToScanner,
      tone: "recovery",
    },
    "image-stopped": {
      heading: COPY.imageStoppedHeading,
      body: COPY.imageStoppedBody,
      imageFallback: true,
      tone: "recovery",
    },
    "reader-stopped": {
      heading: COPY.readerStoppedHeading,
      body: COPY.readerStoppedBody,
      tone: "danger",
    },
    "link-changed": {
      heading: COPY.linkChangedHeading,
      body: COPY.linkChangedBody,
      tone: "danger",
    },
    "camera-unavailable": {
      heading: COPY.cameraUnavailableHeading,
      body: COPY.cameraUnavailableBody,
      primaryAction: "retry-camera",
      imageFallback: true,
      tone: "recovery",
    },
    "camera-access-needed": {
      heading: COPY.cameraAccessHeading,
      body: COPY.cameraAccessBody,
      primaryAction: "retry-camera",
      imageFallback: true,
      tone: "recovery",
    },
    "no-camera": {
      heading: COPY.noCameraHeading,
      body: COPY.noCameraBody,
      primaryAction: "retry-camera",
      imageFallback: true,
      tone: "recovery",
    },
    "camera-could-not-start": {
      heading: COPY.cameraStartHeading,
      body: COPY.cameraStartBody,
      primaryAction: "retry-camera",
      imageFallback: true,
      tone: "recovery",
    },
    "camera-stopped": {
      heading: COPY.cameraStoppedHeading,
      body: COPY.cameraStoppedBody,
      imageFallback: true,
      primaryAction: "resume-camera",
      tone: "recovery",
    },
    "camera-paused": {
      heading: COPY.cameraPausedHeading,
      body: COPY.cameraPausedBody,
      imageFallback: true,
      primaryAction: "resume-camera",
      tone: "recovery",
    },
  });
