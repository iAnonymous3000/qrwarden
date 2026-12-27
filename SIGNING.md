# Release signing

QRWarden uses Minisign 0.12. Its macOS zip SHA-256 is `89000b19535765f9cffc65a65d64a820f433ef6db8020667f7570e06bf6aac63`; its Linux tarball SHA-256 is `9a599b48ba6eb7b1e80f12f36b94ceca7c00b7a5173c95c3efc88d9822957e73`. Verify the selected archive hash and upstream signature before use.

## Verify the release tool

Download only the exact 0.12 archive and adjacent `.minisig` file from the upstream release:

- [minisign-0.12-macos.zip](https://github.com/jedisct1/minisign/releases/download/0.12/minisign-0.12-macos.zip) and its [signature](https://github.com/jedisct1/minisign/releases/download/0.12/minisign-0.12-macos.zip.minisig)
- [minisign-0.12-linux.tar.gz](https://github.com/jedisct1/minisign/releases/download/0.12/minisign-0.12-linux.tar.gz) and its [signature](https://github.com/jedisct1/minisign/releases/download/0.12/minisign-0.12-linux.tar.gz.minisig)

The upstream 0.12 README pins this release-verification public key:

```text
untrusted comment: Minisign 0.12 release verification key
RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3
```

Compare the archive SHA-256 with the value above, then use a previously trusted Minisign installation or an independent compatible verifier—not the unverified archive itself—to verify the adjacent signature:

```sh
minisign -Vm minisign-0.12-macos.zip -p minisign-upstream.pub
minisign -Vm minisign-0.12-linux.tar.gz -p minisign-upstream.pub
```

## Key custody

The upstream key above verifies the Minisign downloads. QRWarden needs its own public key from the offline ceremony. Bring only that public `.pub` file to the development machine. Keep the private key, passphrase and backup offline.

Preview the import with `npm run release:prepare -- --public-key "$OFFLINE_PUBLIC_KEY_FILE"`. The file needs one untrusted comment followed by the Base64 key. [Minisign 0.12 reads both lines with `-p`](https://github.com/jedisct1/minisign/blob/0.12/src/minisign.c#L240-L261). The verifier uses the bare key line for `-P`. Append `--write` to the preparation command after checking the output. Compare the published fingerprint and key bytes with the offline copy. See [local preparation](RELEASE.md#prepare-the-first-release-locally).

- Generate the release key on an offline machine.
- Protect the secret key with an interactively entered passphrase. Never use `-W` or no-password mode.
- Never attach primary-key media to a networked development or CI machine.
- Keep one encrypted offline backup on separately stored media.
- Require two people to check artifact identity, version, commit, hashes, command lines, and outputs.
- Verify every signature in a second clean offline environment before it leaves custody.

The fingerprint is lowercase SHA-256 of the canonical base64-decoded Minisign public-key material line: the complete 42-byte blob containing algorithm identifier, key ID, and Ed25519 public key. Comment lines do not participate. The repository, About view, well-known public key, and DNSSEC TXT record must agree.

At steady state, publish exactly one TXT value at `_qrwarden-release-key.<canonical-domain>`. After DNS TXT-string concatenation, its value is exactly the 64-character lowercase hexadecimal fingerprint: no label, algorithm prefix, whitespace, quotes in the logical value, or public-key material. The zone must validate with DNSSEC. During a planned rotation, the RRset contains exactly the predecessor and successor fingerprints for the documented 30-day overlap; after the overlap, remove only the predecessor value.

## Signature contract

Use untrusted comment `QRWarden release signature` and trusted comment:

```text
QRWarden vX.Y.Z commit <40hex> file <basename> sha256 <64hex>
```

Sign any required transition/recovery statement first, then the source archive, dist archive, dist-files manifest, and archive manifest. Detached signatures append `.minisig`. The repository does not yet ship an automated signed-set finalizer.

## Verify an ordinary signed set

Start in a trusted QRWarden checkout for the release version. Use the Node.js and npm versions pinned in [package.json](package.json), including on the independent verification machine. Older Node.js versions may lack [entry point detection](https://nodejs.org/api/esm.html#importmetamain), which the verifier requires. Confirm the checkout's public key and fingerprint against the offline record. Keep the approved commit ID and the tool digest separate from the files under review.

After [authenticating the upstream archive](#verify-the-release-tool) in a clean environment, extract the correct Minisign executable for the verification machine. Record the **executable's** lowercase SHA-256 using `shasum -a 256 /path/to/verified/minisign` on macOS or `sha256sum /path/to/verified/minisign` on Linux. The compressed archive has a different digest. Transfer the recorded executable digest independently of the copy installed on `PATH`. Never obtain the expected value from the unverified installation or the draft assets.

Put that installation on an absolute `PATH` entry. Set `VERIFIED_MINISIGN_SHA256` to the independently recorded 64-character digest and `RELEASE_COMMIT` to the approved 40-character commit ID. Run the first check before uploading. Download all eleven draft assets into a fresh directory and run the second check before deployment or publication.

```sh
export QRWARDEN_MINISIGN_SHA256="$VERIFIED_MINISIGN_SHA256"
npm run release:verify-signed-set -- "$SIGNED_DIRECTORY" "$RELEASE_COMMIT"
npm run release:verify-signed-set -- "$DOWNLOADED_DRAFT_DIRECTORY" "$RELEASE_COMMIT"
```

Each directory must contain exactly the [seven ordinary release artifacts](RELEASE.md) and four detached signatures. Keep every other file, directory and symbolic link outside it. The verifier checks the exact six sorted entries and digests of the archive manifest, the dist manifest, SBOM, license report and changelog identities, and the two comment lines of each signature. It checks the executable digest before every invocation and requires the [upstream 0.12 version string](https://github.com/jedisct1/minisign/blob/0.12/src/minisign.h#L21). For each signed file, it requires successful verification against the QRWarden public key and an exact match between [Minisign's authenticated comment](https://github.com/jedisct1/minisign/blob/0.12/src/minisign.c#L414-L477) and the expected version, commit, filename and SHA-256. It rechecks the directory and file digests after verification.

A second person must independently confirm the tool, inputs and result in a clean environment at both stages. Stop on any mismatch. The tool check depends on the independently obtained digest and a trusted verification machine.

## Rotation and recovery

The closed `release/key-transition-input.schema.json` and recovery schema define operator inputs, and `scripts/validate-key-input.mjs` validates those inputs. Deterministic statement generation, frozen-commit injection, candidate assembly, and complete transition/recovery signature-set verification are not implemented yet, so those release paths are not operationally ready.

Before a planned major-version rotation, implement and review the missing path for the deterministic statement, dual DNS values for 30 days, and predecessor/successor signatures. Before emergency recovery, implement and review the parallel path for an independently established last-trusted release, successor-only signatures, a permanent incident advisory, DNSSEC replacement, and approval by at least two hardware-backed GitHub maintainers. Never cross-sign with a compromised key or mutate an existing release.
