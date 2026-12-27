import { COPY } from "../copy";

export type UpdateActivationFeedback = "busy" | "started" | "deferred" | "unavailable" | null;

export interface UpdateInstallPresentation {
  readonly visible: boolean;
  readonly disabled: boolean;
  readonly message: string | null;
}

export function presentUpdateInstall(options: {
  readonly updateAvailable: boolean;
  readonly canInstallWhileLocked: boolean;
  readonly locked: boolean;
  readonly home: boolean;
  readonly serviceWorkerAvailable: boolean;
  readonly feedback: UpdateActivationFeedback;
}): UpdateInstallPresentation {
  const visible = options.updateAvailable && options.serviceWorkerAvailable;
  const screenAllowsInstall = visible && options.home &&
    (!options.locked || options.canInstallWhileLocked);
  const disabled =
    !screenAllowsInstall ||
    options.feedback === "started" ||
    options.feedback === "unavailable";
  let message: string | null = null;
  if (options.feedback === "started") message = COPY.updateStartingBody;
  else if (options.feedback === "unavailable") message = COPY.updateUnavailableBody;
  else if (options.feedback === "busy" || (visible && !options.locked && !options.home)) {
    message = COPY.updateBusyBody;
  } else if (visible && options.feedback === "deferred") message = COPY.updateDeferredBody;
  return { visible, disabled, message };
}
