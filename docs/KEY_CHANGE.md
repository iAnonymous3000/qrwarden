# Changing the release signing key

Use this offline procedure only for a **new** release. Keep the ordinary
[seven artifacts and four signatures](../SIGNING.md) intact in their own
directory. A separate companion binds the key change to their approved
archive manifest. Verify both sets before publication. Never edit an existing
release.

## Establish authority first

- **Planned major-version transition.** Confirm the predecessor from the
  independent trust record. Obtain separate approval of the successor and
  effective release. Require signatures from both keys on the same statement.
  Publish exactly the two fingerprints at the DNSSEC-protected TXT owner for
  the 30-day overlap, then retire the predecessor.
- **Emergency recovery.** Stop releases, publish a permanent incident advisory
  and independently establish the last trusted tag and commit, or record
  `none` for both if no release can be trusted. Require approval by at least
  two maintainers with hardware-backed GitHub accounts and independently
  authenticate the successor and DNSSEC replacement. Use the old **public**
  record solely to identify the compromised key. Never sign with it or accept
  its signature as authority. Require only the successor signature.

Resolve any uncertainty about custody, chronology, authority, DNS or the
incident before proceeding. These tools cannot establish those facts.

## Lost key or unavailable backup

Freeze signing and promotions. Have both maintainers compare the last trusted release, custody log, offline public key and DNS record. Record the loss time, affected media, people who had access and evidence about exposure privately. If any copy is missing from custody or unauthorized access cannot be ruled out, start emergency recovery immediately.

If the original was demonstrably destroyed or unreadable and custody never lapsed, restore only from an authenticated offline backup under two-person supervision. Confirm it matches the pinned public key with a disposable offline signing test on non-release text. Re-establish protected backup custody, document the test and repeat the ordinary ceremony. Never copy a private key into the checkout or a networked recovery machine.

Without a verified recovery copy, treat the old key as permanently unavailable. Use the emergency successor-only procedure above. Identify the retired public fingerprint in the existing `compromised-key-sha256` field. The permanent incident notice must distinguish loss from evidence of misuse, explain the last trusted release and direct readers to an independently confirmed successor. No old-key signature can authorize this change. If a lost copy resurfaces, quarantine it and reassess exposure. Do not return it to service.

Before launch, walk through one destroyed device with a trusted backup and one missing device without a backup. Have the two maintainers independently identify the release freeze, evidence, announcement, allowed signer and DNS outcome. Record the results without real private material.

## Prepare the approved inputs

Work offline in a clean, independently trusted checkout of the approved
commit with the pinned Node.js version. Authenticate the Minisign 0.12
installation as described in [SIGNING.md](../SIGNING.md#verify-the-release-tool).
Use only trusted absolute directories on `PATH`. Keep the executable and the
approval records separate from all material being checked. Never run a tool
or adopt a key, approval or digest supplied by a downloaded release.

Two people should compare the independently recorded release commit,
approved SHA-256 of the exact `qrwarden-X.Y.Z-archive.sha256` bytes, predecessor
public `.pub` file, successor public key and fingerprints. Check the reviewed
release constants, well-known key file and package version. Use the
[transition](../release/key-transition-input.schema.json) or
[recovery](../release/key-recovery-input.schema.json) schema for the approved
UTF-8 JSON input. Include the Base64 line of the successor public key and
the SHA-256 of its complete decoded 42-byte blob. The input's absolute
`dns-owner` ends in a dot. The corresponding release constant omits that dot.

In a dedicated shell set `RELEASE_COMMIT` (40 lowercase hex characters),
`APPROVED_ARCHIVE_SHA256`, `REBUILT_DIST_SHA256` from the [separate rebuild](../REPRODUCIBLE_BUILDS.md#independent-rebuild-before-signing) and `VERIFIED_MINISIGN_SHA256` (64 lowercase hex
characters each) from those independent records. The last digest pins the
**executable**. Adapt the local paths below. Select `KIND=recovery` only under
the recovery procedure.

```sh
set -eu
KIND=transition
APPROVAL=/offline/approved
ORDINARY=/offline/staging/ordinary
COMPANION=/offline/staging/companion
export QRWARDEN_MINISIGN_SHA256="$VERIFIED_MINISIGN_SHA256"

qrwarden_key_change() {
  node scripts/release/key-change.mjs "$1" "$KIND" \
    --input "$APPROVAL/key-change.json" --prior-public-key "$APPROVAL/prior.pub" \
    --commit "$RELEASE_COMMIT" --archive-sha256 "$APPROVED_ARCHIVE_SHA256" \
    --rebuilt-dist-sha256 "$REBUILT_DIST_SHA256" \
    --release-directory "$ORDINARY" --directory "$COMPANION"
}

node scripts/validate-key-input.mjs "$KIND" "$APPROVAL/key-change.json"
```

## Create and sign

Start with exactly the seven unsigned files in `ORDINARY`. Both maintainers
must complete the [unsigned candidate check](../SIGNING.md#check-the-unsigned-candidate-before-signing)
before either key is used. The parent of `COMPANION` must already exist,
and the companion directory must be new and outside `ORDINARY`.

```sh
node scripts/release/verify-unsigned-set.mjs "$ORDINARY" "$RELEASE_COMMIT" "$APPROVED_ARCHIVE_SHA256" "$REBUILT_DIST_SHA256"
qrwarden_key_change generate
```

Generation repeats the unsigned check before creating the companion.
Keep the ordinary files unchanged and add their signatures only after
signing the companion statement.

Inspect the generated statement and independently check its SHA-256. It
contains every approved input field plus the format, change kind, commit,
archive-manifest filename and approved digest. Keys are sorted bytewise,
with two-space JSON indentation, UTF-8 and a final LF. The command prints
the exact trusted comment for this file. Use it unchanged and use
`QRWarden release signature` as the untrusted comment.

Follow [offline key custody](../SIGNING.md#key-custody) to sign the statement
first. Store only the following regular files in the companion, replacing
`X.Y.Z` with the exact package version. Append each suffix to the complete
statement filename.

| Kind | Statement | Detached signature suffixes |
| --- | --- | --- |
| Transition | `qrwarden-X.Y.Z-key-transition.json` | `.previous.minisig` and `.successor.minisig` |
| Recovery | `qrwarden-X.Y.Z-key-recovery.json` | `.successor.minisig` only |

Complete ordinary signing with the successor following
[the signature contract](../SIGNING.md#signature-contract). These commands
never take a secret key or produce a signature.

## Verify both sets

Use write-protected inputs. Run the ordinary verifier first. The companion
command checks the archive-manifest binding, canonical statement, exact file
set, signature roles and authenticated comments. It does not validate the
other ordinary artifacts or their signatures.

```sh
node scripts/release/verify-signed-set.mjs "$ORDINARY" "$RELEASE_COMMIT" "$APPROVED_ARCHIVE_SHA256"
qrwarden_key_change verify
```

Require an independent second verification in a clean offline environment.
Repeat both checks before uploading and on a fresh copy of the entire draft,
pointing `ORDINARY` and `COMPANION` at the respective sets. Account for every
file and reject any extra, missing or renamed entry. Keep the independent
approval inputs unchanged. Stop on any mismatch. Record the approvals,
verification results, DNSSEC evidence and custody decisions separately.
