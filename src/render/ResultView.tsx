import type { RefObject } from "preact";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";

import { canCopyField, type ClipboardStatus } from "../action/clipboard";
import { loginSeparator, type DisplayField } from "../analyzer";
import type { ReviewReport } from "../app/reportState";
import { COPY } from "../copy";
import { fieldLabelForSentence, presentFieldValue } from "./fieldPresentation";
import { kindLabel, redactedSummary, reviewFor } from "./review";
import { SIGNAL_GLOSSARY } from "./signalGlossary";

// Copy feedback names its target so the confirmation renders beside the
// button that was clicked; the field namespace keeps ids from colliding
// with the whole-report target.
export const COPY_REPORT_TARGET = "report";

export interface CopyFeedback {
  readonly target: string;
  readonly status: ClipboardStatus;
  readonly nonce: number;
}

export function copyFeedbackText(feedback: CopyFeedback): string {
  if (feedback.status === "waiting") return COPY.copyWaiting;
  if (feedback.status === "busy") return COPY.copyBusy;
  if (feedback.status === "retry") return COPY.copyRetry;
  if (feedback.status === "failed") return COPY.copyFailed;
  return feedback.target === COPY_REPORT_TARGET ? COPY.summaryCopied : COPY.copied;
}

// Prefer label boundaries when space is tight. A break opportunity adds
// no punctuation or whitespace to the address a person selects or copies.
function SiteName({ host }: { host: string }) {
  return <>{host.split(".").map((label, index) => (
    <>{index > 0 && <>.<wbr /></>}{label}</>
  ))}</>;
}

function ConfirmationDialog({
  choiceLabel,
  destination,
  canonicalHref,
  locked,
  returnFocus,
  fallbackFocus,
  onOpen,
  onCancel,
}: {
  choiceLabel: string;
  destination: string;
  canonicalHref: string;
  locked: boolean;
  returnFocus: HTMLElement | null;
  fallbackFocus: HTMLElement | null;
  onOpen: (event: MouseEvent) => void;
  onCancel: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const addressRef = useRef<HTMLDivElement>(null);
  const [scrollable, setScrollable] = useState(false);

  useLayoutEffect(() => {
    const previous =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (dialog === null) return;
    dialog.showModal();
    // Focusing an action below a long URL scrolls the recipient offscreen.
    // Land at the title, with Cancel first in the interactive tab order.
    titleRef.current?.focus({ preventScroll: true });
    dialog.scrollTop = 0;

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

  // Overlay scrollbars may be invisible until the first swipe. Measure
  // the actual text after showModal and again on rotation or text resize.
  useLayoutEffect(() => {
    const box = addressRef.current;
    if (!box) return;
    const update = (): void => setScrollable(box.scrollHeight > box.clientHeight + 1);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(box);
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  }, []);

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
      <h2 id="confirm-title" ref={titleRef} tabIndex={-1}>{COPY.confirmHeading}</h2>
      <div class="dialog-body">
        <p id="confirm-description">
          {choiceLabel && `${choiceLabel} · `}{COPY.hostToCheck}
          <strong dir="ltr"><SiteName host={destination} /></strong>
          {COPY.confirmBody}
        </p>
        <div class="confirm-full-url">
          <span>
            {COPY.confirmFullUrlLabel}
            {scrollable && <small id="address-scroll">{COPY.scrollAddress}</small>}
          </span>
          <div ref={addressRef} tabIndex={0} role="region" aria-label={COPY.confirmFullUrlLabel}
            aria-describedby={scrollable ? "address-scroll" : undefined}>
            <bdi dir="ltr">{canonicalHref}</bdi>
          </div>
        </div>
        <p>{COPY.launchNotice}</p>
      </div>
      <div class="dialog-actions">
        <button type="button" class="primary-button" data-dismiss="" onClick={onCancel}>
          {COPY.cancel}
        </button>
        <button type="button" class="secondary-button" disabled={locked} onClick={onOpen}>
          {COPY.openLink}
          <ExternalIcon />
        </button>
      </div>
    </dialog>
  );
}

function ExternalIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <path d="M14 4h6v6M20 4 10 14M9 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-4" />
  </svg>;
}

function CopyIcon({ status }: { status: ClipboardStatus | undefined }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    {status === "copied" ? (
      <path d="m4 12 5 5 11-11" />
    ) : status === "waiting" || status === "busy" ? (
      <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>
    ) : status ? (
      <><circle cx="12" cy="12" r="9" /><path d="M12 7v6m0 3v.5" /></>
    ) : (
      <><rect x="9" y="9" width="11" height="11" rx="2" />
        <path d="M5 15V5a2 2 0 0 1 2-2h8" /></>
    )}
  </svg>;
}

function CopyReceipt({ feedback, trigger }: {
  feedback: CopyFeedback;
  trigger: RefObject<HTMLButtonElement>;
}) {
  const messageRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    // A tap at the lower edge can leave the entire response below the
    // fold. Only make room while the button is still in view. Never
    // scroll past it or move the page behind a confirmation.
    const button = trigger.current;
    const message = messageRef.current;
    if (!button || !message || document.querySelector("dialog[open]")) return;
    const viewport = window.visualViewport;
    const top = viewport?.offsetTop ?? 0;
    const bottom = top + (viewport?.height ?? window.innerHeight);
    const rect = button.getBoundingClientRect();
    if (rect.top >= bottom || rect.bottom <= top) return;
    const clipped = message.getBoundingClientRect().bottom - bottom;
    if (clipped > 0 && rect.top > top + 8) {
      window.scrollBy(0, Math.min(Math.ceil(clipped) + 8, Math.floor(rect.top - top - 8)));
    }
  }, [feedback, trigger]);
  // App owns the single live region, including repeat announcements.
  return (
    <span ref={messageRef} aria-hidden="true"
      class={feedback.target === COPY_REPORT_TARGET ? "copy-status" : "copy-feedback"}>
      {copyFeedbackText(feedback)}
    </span>
  );
}

interface ReviewControls {
  readonly locked: boolean;
  readonly revealed: ReadonlySet<string>;
  readonly onToggle: (id: string) => void;
  readonly feedback: CopyFeedback | null;
  readonly onCopy: (event: MouseEvent, field: DisplayField | null) => void;
}

function EmbeddedSites({ names, revealed, onToggle, locked }:
  Pick<ReviewControls, "revealed" | "onToggle" | "locked"> & { names: readonly string[] }) {
  const expanded = !locked && revealed.has("embedded-hosts");
  return (
    <>
      <button type="button" class="text-button" disabled={locked}
        aria-controls="embedded-hosts" aria-expanded={expanded}
        onClick={() => onToggle("embedded-hosts")}>
        {expanded ? COPY.maskEmbedded : COPY.revealEmbedded}
      </button>
      <div id="embedded-hosts" hidden={!expanded}>
        {expanded && names.map((host) => <bdi dir="ltr" class="field-value">{host}</bdi>)}
        <p class="microcopy">{COPY.embeddedPrivacy}</p>
      </div>
    </>
  );
}

function AddressText({ value, host }: { value: string; host: string }) {
  const at = loginSeparator(value, host);
  if (at === null) return <>{value}</>;
  const end = at + 1 + host.length;
  return <>{value.slice(0, at)}<wbr /><mark>@</mark><strong>{value.slice(at + 1, end)}</strong>{value.slice(end)}</>;
}

function EvidenceRow({ field, locked, revealed, onToggle, feedback, onCopy, address, loginHost }:
  ReviewControls & { field: DisplayField; address?: boolean; loginHost?: string | null }) {
  const valueRef = useRef<HTMLElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const response = feedback?.target === `field:${field.id}` ? feedback : null;
  const showing = !locked && revealed.has(field.id);
  useLayoutEffect(() => {
    const value = valueRef.current;
    if (!showing || !value) return;
    // Leave the trigger under the pointer whenever possible. Reveal the
    // text only as far as necessary, keeping long values at their start.
    const viewport = window.visualViewport;
    const height = viewport?.height ?? window.innerHeight;
    const rect = value.getBoundingClientRect();
    const bottom = rect.top + Math.min(rect.height, height / 3);
    const clipped = bottom - height - (viewport?.offsetTop ?? 0);
    if (clipped > 0) window.scrollBy(0, Math.ceil(clipped) + 8);
  }, [showing]);
  const sentence = address
    ? field.truncated ? COPY.addressPreview : COPY.originalAddress
    : fieldLabelForSentence(field.label);
  const { masked, value } = presentFieldValue(field, showing, locked);
  const expanded = !masked && !locked;
  const valueId = `field-value-${field.id}`;
  const empty = value === "";
  const disclosure = field.collapsed && !field.sensitive;
  const complete = canCopyField(field);
  const literal = (field.id === "original" || field.id === "text") && !field.escapedForDisplay;
  const labelCopy = literal || disclosure || field.sensitive;
  const copyName = literal ? COPY.copyOriginal : COPY.copyField(sentence);
  const copy = !masked && complete && !empty ? (
    <button type="button" ref={copyRef} class={labelCopy ? "text-button copy-value" : "icon-button"}
      disabled={locked} aria-label={copyName} title={copyName}
      onClick={(event) => onCopy(event, field)}>
      <CopyIcon status={response?.status} />
      {literal ? COPY.copyOriginal : labelCopy ? COPY.copyDisplayed : null}
    </button>
  ) : null;
  const displayed = (
    <bdi ref={valueRef} id={valueId} dir="auto" class="field-value">
      {loginHost && showing && complete && !field.escapedForDisplay
        ? <AddressText value={value} host={loginHost} />
        : empty ? COPY.emptyField : value}
    </bdi>
  );
  const notices = !masked && (
    <>
      {field.omittedCount !== undefined && field.omittedCount > 0 && (
        <p class="microcopy">{COPY.omittedFromDisplay(field.omittedCount, field.count)}</p>
      )}
      {!complete && (
        <p class="microcopy">
          {field.kind === "count" && field.id === "summary" && !field.truncated
            ? COPY.selectedFieldsOnly
            : COPY.partialField(field.omittedDisplayScalars)}
        </p>
      )}
      {field.escapedForDisplay && complete && <p class="microcopy">{COPY.escapedField}</p>}
    </>
  );
  const receipt = response && !masked && <CopyReceipt feedback={response} trigger={copyRef} />;
  return (
    <div class={field.sensitive ? "field-row sensitive-field" : "field-row"}>
      <div class={disclosure && !locked ? "field-heading visually-hidden" : "field-heading"}>
        <span>{field.label}</span>
        {field.sensitive && (
          <>
            <span class="sensitive-chip">{COPY.sensitiveChip}</span>
            <button type="button" class="text-button" disabled={locked}
              aria-controls={valueId} aria-expanded={expanded}
              aria-label={`${expanded ? COPY.mask : COPY.reveal} ${sentence}`}
              onClick={() => onToggle(field.id)}>
              {expanded ? COPY.mask : COPY.reveal}
            </button>
          </>
        )}
      </div>
      {disclosure ? (
        locked ? <span class="field-value" aria-disabled="true">{COPY.lockedFieldDetails}</span> :
          <details class="field-disclosure" open={showing}>
            <summary aria-describedby={loginHost ? "login-warning" : undefined} onClick={(event) => {
              event.preventDefault();
              onToggle(field.id);
            }}>
              <span class="summary-closed-label">{COPY.showField(sentence)}</span>
              <span class="summary-open-label">{COPY.hideField(sentence)}</span>
            </summary>
            {showing && <>{displayed}{copy}{receipt}</>}
          </details>
      ) : (
        <>
          {displayed}
          {labelCopy ? copy : <div class="field-actions">{copy}</div>}
          {receipt}
        </>
      )}
      {loginHost && <p class="microcopy" id="login-warning">{COPY.loginWarning}</p>}
      {notices}
      {field.sensitive && <p class="microcopy">{COPY.revealWarning}</p>}
    </div>
  );
}

interface ResultProps extends ReviewControls {
  readonly report: ReviewReport;
  readonly headingRef: RefObject<HTMLHeadingElement>;
  readonly confirming: boolean;
  readonly onDismiss: () => void;
  readonly onReview: (event: MouseEvent) => void;
  readonly onOpen: (event: MouseEvent) => void;
  readonly onCancel: () => void;
}

export function ResultView(props: ResultProps) {
  const { report, headingRef, locked, revealed, feedback, onToggle } = props;
  const { site, parts, address, policy, status, signals: orderedSignals } =
    useMemo(() => reviewFor(report), [report]);
  const trigger = useRef<HTMLButtonElement>(null);
  const summaryRef = useRef<HTMLButtonElement>(null);
  const summaryFeedback = feedback?.target === COPY_REPORT_TARGET ? feedback : null;
  const choiceLabel = report.choice
    ? COPY.chosenCode(report.choice.number, report.choice.total)
    : "";
  const web = report.kind === "web-url";
  const typeHeading = !web && report.kind !== "binary" && report.kind !== "empty";
  // A web address needs to be inspectable before leaving. Keep a single
  // disclosure next to the decision, using the same masking and copy rules
  // as other fields. Malformed text without a recipient stays in the list.
  const original = site && report.displayFields.find((field) => field.id === "original");
  const fields = report.displayFields.filter((field) => field !== original);
  fields.sort((a, b) => Number(a.id === "summary") - Number(b.id === "summary"));
  const controls = { locked, revealed, onToggle, feedback, onCopy: props.onCopy };
  const login = site !== null && orderedSignals.some((item) => item.code === "userinfo");
  const otherSites = orderedSignals.find((item) => item.privateHosts)?.privateHosts;
  const embedded = !web && otherSites;
  const sitesByReason = status.primary === "embedded-address";
  const hiddenDetails = address !== null && !revealed.has("original") &&
    (address.pathname !== "/" || address.search !== "" || address.hash !== "");
  const description = site ? "result-kind recipient result-reason caution"
    : embedded ? "result-kind result-reason embedded-notice" : "result-kind result-reason";
  const signals = orderedSignals.length > 0 ? (
    <section aria-labelledby="signals-title">
      <h2 id="signals-title">
        {status.tone === "review"
          ? COPY.reviewBody(orderedSignals.filter((signal) => signal.level === "review").length)
          : COPY.signalsHeading}
      </h2>
      <ul class="signal-list">
        {orderedSignals.map((signal) => (
          <li class={`signal-${signal.level}`} key={signal.code}>
            <div>
              <details class="signal-explainer">
                <summary>
                  <span class="signal-caption">
                    <small class="signal-level">
                      {signal.level === "review" ? COPY.signalNeedsReview : COPY.signalContext}
                    </small>
                    <strong>{signal.title}</strong>
                  </span>
                </summary>
                <p>{SIGNAL_GLOSSARY[signal.code].explanation}</p>
                <p>{signal.detail}</p>
              </details>
              {web && !sitesByReason && signal.privateHosts && (
                <EmbeddedSites names={signal.privateHosts} revealed={revealed} locked={locked} onToggle={onToggle} />
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  ) : null;
  const previewing = !locked && revealed.has("summary-preview");
  const summaryTools = (
    <div class="summary-tools">
      <p class="microcopy" id="copy-note">{site ? COPY.webSummaryNote : COPY.summaryNote}</p>
      <details class="summary-preview" open={previewing}>
        <summary onClick={(event) => {
          event.preventDefault();
          if (!locked) onToggle("summary-preview");
        }} aria-disabled={locked}>
          {previewing ? COPY.hidePreview : COPY.previewSummary}
        </summary>
        {previewing && (
          <pre role="region" aria-label={COPY.summaryPreviewLabel} dir="ltr">
            {redactedSummary(report)}
          </pre>
        )}
      </details>
      <button type="button" ref={summaryRef} class="secondary-button" disabled={locked}
        onClick={(event) => props.onCopy(event, null)} aria-describedby="copy-note">
        <CopyIcon status={summaryFeedback?.status} />{COPY.copyReportButton}
      </button>
      {summaryFeedback && <CopyReceipt feedback={summaryFeedback} trigger={summaryRef} />}
    </div>
  );
  return (
    <section class={web ? "result-layout web-result" : "result-layout"} aria-labelledby="result-title">
      <div class="decision">
        <div class="result-card">
          <div class="destination-card">
            <div class="result-kind" id="result-kind">
              <span>
                {choiceLabel && <strong>{choiceLabel} </strong>}
                {typeHeading ? !choiceLabel && status.heading : kindLabel(report)}
              </span>
            </div>
            {site && (
              <div id="recipient">
                <span class="site-label">{login ? COPY.hostAfterLogin : COPY.hostToCheck}</span>
                <strong dir="ltr" class="site-name"><SiteName host={site.host} /></strong>
                <div class="site-facts">
                  {site.unicode && <span>{COPY.unicodeSpelling} <bdi>{site.unicode}</bdi></span>}
                  {site.parent && <span>{COPY.domainToCheck} <bdi dir="ltr">{site.parent}</bdi></span>}
                  {address && <span dir="ltr">{address.protocol.slice(0, -1).toUpperCase()}
                    {address.port && ` · ${COPY.portLabel} ${address.port}`}</span>}
                </div>
              </div>
            )}
            <div class={`result-status status-${status.tone}`}>
              {web && (
                <span class="status-symbol" aria-hidden="true">
                  {status.tone === "unavailable" ? (
                    <svg viewBox="0 0 24 24" focusable="false">
                      <circle cx="12" cy="12" r="8.5" />
                      <path d="M6 18 18 6" />
                    </svg>
                  ) : status.tone === "review" ? "!" : "i"}
                </span>
              )}
              <div>
                <h1 id="result-title" ref={headingRef} tabIndex={-1}
                  aria-describedby={description}>
                  {typeHeading ? kindLabel(report) : status.heading}
                </h1>
                <p id="result-reason">{status.body}</p>
                {sitesByReason && otherSites && (
                  <EmbeddedSites names={otherSites} revealed={revealed} locked={locked} onToggle={onToggle} />
                )}
              </div>
            </div>
            {original && <EvidenceRow field={original} address loginHost={login ? site.host : null} {...controls} />}
            {embedded && (
              <div class="embedded-note">
                <p id="embedded-notice">{COPY.embeddedNotice}</p>
                <EmbeddedSites names={embedded} revealed={revealed} locked={locked} onToggle={onToggle} />
              </div>
            )}
            {site && <p class="caution" id="caution">{COPY.redirectCaution}</p>}
          </div>
          <div class="result-actions">
            <button type="button" class="secondary-button" data-dismiss="" onClick={props.onDismiss}>
              {COPY.scanAnother}
            </button>
            {policy === "open-web" && (
              <button type="button" class="secondary-button" aria-describedby="action-notice" disabled={locked} onClick={props.onOpen}>
                {COPY.openLink}<ExternalIcon />
              </button>
            )}
            {policy === "confirm-web" && (
              <button type="button" class="review-button" aria-describedby="action-notice" ref={trigger} disabled={locked} onClick={props.onReview}>
                {COPY.continueToLink}
              </button>
            )}
          </div>
          {policy !== "inspect-only" && (
            <p class="open-notice" id="action-notice">
              {policy === "confirm-web" ? COPY.reviewNotice : hiddenDetails ? COPY.openWithDetails : COPY.openNotice}
            </p>
          )}
          {policy === "confirm-web" && props.confirming && address && (
            <ConfirmationDialog
              choiceLabel={choiceLabel}
              destination={address.host}
              canonicalHref={address.href}
              locked={locked}
              returnFocus={trigger.current}
              fallbackFocus={headingRef.current}
              onOpen={props.onOpen}
              onCancel={props.onCancel}
            />
          )}
        </div>
        {web && signals}
      </div>
      <div class="result-details">
        <section aria-labelledby="contents-title">
          <h2 id="contents-title">{COPY.contentsHeading}</h2>
          {parts ? (
            <div class="address-summary">
              <span>{COPY.addressSummaryLabel}</span>
              <bdi dir="ltr">
                <span class="destination-origin">{parts.origin}</span>
                <span class="destination-path">{parts.path}</span>
                <span class="destination-elided">{parts.query}</span>
                <span class="destination-elided">{parts.fragment}</span>
              </bdi>
              {summaryTools}
            </div>
          ) : web && summaryTools}
          <div class="field-list">
            {fields.map((field) => (
              <EvidenceRow key={field.id} field={field} {...controls} />
            ))}
          </div>
        </section>
        {!web && signals}
        {!web && summaryTools}
        <p class="clipboard-warning">{COPY.clipboardWarning}</p>
        {web && (
          <details class="limitations">
            <summary>{COPY.limitsHeading}</summary>
            <p>{COPY.offlineLimitations}</p>
            <p>{COPY.launchNotice}</p>
          </details>
        )}
      </div>
    </section>
  );
}
