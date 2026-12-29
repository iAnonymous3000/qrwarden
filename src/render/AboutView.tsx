import type { RefObject } from "preact";

import { ANALYZER_DATA_STATUS, ANALYZER_VERSION } from "../analyzer";
import { COPY } from "../copy";
import { detectInstallGuidance, isInstalledWindow } from "./installGuidance";
import type { Theme } from "./theme";

const DEVELOPMENT_COMMIT = "0000000000000000000000000000000000000000";

interface AboutReleaseDetails {
  readonly releaseId: string;
  readonly signingPublicKey: string;
  readonly signingFingerprint: string;
  readonly dnsKeyOwner: string;
  readonly sourceRepository: string | null;
}

interface AboutViewProps {
  readonly development: boolean;
  readonly headingRef: RefObject<HTMLHeadingElement>;
  readonly theme: Theme;
  readonly followsSystemTheme: boolean;
  readonly release: AboutReleaseDetails;
  readonly backLabel: string;
  readonly onOpenGlossary: () => void;
  readonly onUseSystemTheme: () => void;
  readonly onBack: () => void;
}

function releaseValue(value: string): string {
  return /^<SET_[A-Z0-9_]+>$/u.test(value) ? COPY.notConfiguredValue : value;
}

function sourceRepositorySegments(value: string): readonly string[] {
  try {
    const parsed = new URL(value);
    const path = parsed.pathname
      .split("/")
      .filter((segment) => segment.length > 0)
      .map((segment) => `/${segment}`);
    return [
      `${parsed.protocol}//${parsed.host}`,
      ...path,
      `${parsed.search}${parsed.hash}`,
    ].filter((segment) => segment.length > 0);
  } catch {
    return [value];
  }
}

function displayedReleaseId(value: string): string {
  return value.endsWith(`+${DEVELOPMENT_COMMIT}`)
    ? `${value.slice(0, -(DEVELOPMENT_COMMIT.length))}development`
    : value;
}

export function AboutView({
  development,
  headingRef,
  theme,
  followsSystemTheme,
  release,
  backLabel,
  onOpenGlossary,
  onUseSystemTheme,
  onBack,
}: AboutViewProps) {
  const guidance = detectInstallGuidance(
    navigator.userAgent, isInstalledWindow(), navigator.maxTouchPoints,
  );
  const revision = release.releaseId.split("+")[1];
  const pinned = revision !== DEVELOPMENT_COMMIT && /^[0-9a-f]{40}$/u.test(revision ?? "");
  const source = release.sourceRepository === null ? null :
    pinned ? `${release.sourceRepository}/tree/${revision}` : release.sourceRepository;

  return (
    <article class="prose-card">
      <div class="article-header">
        <p class="eyebrow">{COPY.aboutEyebrow}</p>
        <button type="button" class="text-button" onClick={onBack}>{backLabel}</button>
      </div>
      <h1 ref={headingRef} tabIndex={-1}>{COPY.aboutTitle}</h1>
      <p class="lead">{COPY.aboutLead}</p>
      {development && <p>{COPY.developmentInstall}</p>}
      <p>{COPY.releaseVerification}</p>
      <p>{COPY.aboutFormats}</p>
      <p>{COPY.aboutPayments}</p>
      <p>{COPY.aboutLanguage}</p>
      <p>
        <button type="button" class="text-button" onClick={onOpenGlossary}>
          {COPY.glossaryLink}
        </button>
      </p>
      <section class="install-card">
        <h2>{guidance.heading}</h2>
        <p>{guidance.body}</p>
        {guidance.kind !== "installed" && <p>{COPY.privateTabNote}</p>}
      </section>
      <section class="appearance-card" aria-labelledby="appearance-title">
        <h2 id="appearance-title">{COPY.appearanceHeading}</h2>
        <p>
          {followsSystemTheme
            ? COPY.appearanceFollowing(theme)
            : COPY.appearanceUsing(theme)}
        </p>
        <button
          type="button"
          class="secondary-button"
          disabled={followsSystemTheme}
          onClick={onUseSystemTheme}
        >
          {followsSystemTheme ? COPY.usingDeviceSetting : COPY.useDeviceSetting}
        </button>
      </section>
      <section class="source-repository">
        <h2>{COPY.aboutSourceLabel}</h2>
        {source === null ? COPY.notConfiguredValue : (
          <>
            <p>{pinned ? COPY.aboutSourceDirections : COPY.aboutDevSource}</p>
            <bdi dir="ltr">
              {sourceRepositorySegments(source).map((segment, index) => (
                <span class="repository-segment" key={index}>{segment}<wbr /></span>
              ))}
            </bdi>
          </>
        )}
        {import.meta.env.PROD && (
          <a class="text-button" href="/notices.txt" target="_blank" rel="noopener noreferrer">
            {COPY.aboutNotices}
          </a>
        )}
        <p>{COPY.aboutTrademark}</p>
      </section>
      <details class="technical-details">
        <summary>{COPY.technicalDetails}</summary>
        <dl class="about-grid">
          <div><dt>{COPY.aboutReleaseLabel}</dt><dd>{displayedReleaseId(release.releaseId)}</dd></div>
          <div><dt>{COPY.analyzerLabel}</dt><dd>{ANALYZER_VERSION}</dd></div>
          <div><dt>{COPY.aboutPslSnapshotLabel}</dt><dd>{ANALYZER_DATA_STATUS.publicSuffix.captured}</dd></div>
          <div><dt>{COPY.aboutIanaSnapshotLabel}</dt><dd>{ANALYZER_DATA_STATUS.ianaSpecialPurpose.captured}</dd></div>
          <div><dt>{COPY.aboutSpecialUseSnapshotLabel}</dt><dd>{ANALYZER_DATA_STATUS.ianaSpecialUseDomains.captured}</dd></div>
          <div><dt>{COPY.aboutShortenerReviewLabel}</dt><dd>{ANALYZER_DATA_STATUS.linkShorteners.reviewed}</dd></div>
          <div><dt>{COPY.aboutUnicodeLabel}</dt><dd>{ANALYZER_DATA_STATUS.unicodeSecurity.unicodeVersion}</dd></div>
          <div><dt>{COPY.aboutCodeLicenseLabel}</dt><dd>AGPL-3.0-or-later</dd></div>
          <div><dt>{COPY.aboutDataLicensesLabel}</dt><dd>MPL-2.0 · CC0-1.0 · Unicode-3.0</dd></div>
          <div><dt>{COPY.aboutFingerprintLabel}</dt><dd><bdi>{releaseValue(release.signingFingerprint)}</bdi></dd></div>
          <div><dt>{COPY.aboutPublicKeyLabel}</dt><dd><bdi>{releaseValue(release.signingPublicKey)}</bdi></dd></div>
          <div><dt>{COPY.aboutDnsAnchorLabel}</dt><dd><bdi>{releaseValue(release.dnsKeyOwner)}</bdi></dd></div>
        </dl>
      </details>
      <button type="button" class="primary-button" onClick={onBack}>{backLabel}</button>
    </article>
  );
}
