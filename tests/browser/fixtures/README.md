# Independent review examples

These synthetic symbols use the independent npm `qrcode` encoder 1.5.4
at error correction M, scale 7 and the default four-module quiet zone.
The encoder and compositor are not app or test dependencies.

* `telephone.png` contains `tel:+1-202-555-0103;ext=42`, a fictional number.
* `parking.png` contains `https://pay.north-lot.pages.dev/LOT-17?ticket=CANARY-17#receipt`.
* `parking.webp` contains the same pixels encoded by Chromium 161 with
  `OffscreenCanvas.convertToBlob({ type: "image/webp", quality: 1 })`.
  Keep the VP8X canvas and VP8L bitstream, omit the ICCP chunk, clear the
  profile flag and set the RIFF size to the file length minus eight.
  The test sets the reserved fields on a copy of this file.
* `long-query.png` contains `https://pay.north-lot.pages.dev/pay?code=`, 2,090
  lowercase `a` characters and `#PRIVATE-END`, with no spaces or line breaks.
* `fragment.png` contains `https://pay.north-lot.pages.dev/#next=https%3A%2F%2Freader.example.org%2Fpass%3Fvisit%3DPRIVATE`.
* `same-domain.png` has a 900 × 500 white background. At (50, 100) and
  (470, 100), respectively, the two complete images encode
  `https://east.example.org/parking` and `https://west.example.org/parking`.

* `four-sites.png` is a 736 × 736 white image with a symbol centered in
  each 368 × 368 cell. In reading order the four values are
  `https://qrdemo-<number>.pages.dev/parking` with numbers 0 through 3.
* `corner.png` uses a 1620 × 1920 white background with four scale-4
  symbols. Each encodes `https://<name>.example.org/parking`. Reading by
  row, the names and upper-left image origins are east (18, 14), west
  (177, 14), lower (18, 196) and top (177, 196). All four occupy the
  same broad area of the photo.
* `unsupported-pair.png` and `partial-pair.png` use 1200 × 540 white images.
  The left symbol in each is a Data Matrix Rectangular Extension (DMRE)
  outside the reader’s supported sizes. It encodes `DEMO23`. The right
  symbol is another DMRE (`DEMO17`) in the first image and a QR code for
  `https://garage.example.org/ticket` in the second. Each DMRE is generated
  with `bwip-js` 4.7.0, datamatrix, dmre true, version 8x48, scale 5,
  padding 4 and a white background. The QR code uses scale 8. Left edges
  are at x=60 and x=640 (x=760 for the QR code), centered vertically.
  These cases distinguish an empty set of choices from a real choice
  numbered 2. No dependency on the generators is needed to run the tests.
* `two-private.png` uses two synthetic QR codes with error correction H,
  scale 8 and the default quiet zone. They are centered at (235, 242) and
  (705, 242) on a 940 × 484 white image. Their respective contents are
  `WIFI:T:WPA;S:NorthTest;P:DEMO-KEY-1705;;` and
  `otpauth://totp/QA:Demo?secret=AAAAAAAAAAAAAAAA&issuer=QA`.
  Both values used to be recoverable by scanning a screenshot of the chooser.
* `steep-angle.png` projects the 25 × 25 matrix for
  `https://meter-23.example.org/p/2` (error correction L) onto a
  640 × 640 canvas. It uses a nominal 65° tilt about x, a 13° roll,
  a 340 px reference edge and 2 × 2 supersampling. The old reader missed
  this synthetic image. The nominal angle describes the projection only.
* `perspective.png` contains `https://lot-3.example.org/X` at correction
  level Q, projected onto a 484 × 484 opaque grayscale PNG. Its synthetic
  perspective transformation uses a slope of 0.40, a 7 px module reference
  and a −7° rotation. Reader 3.1.1 found this example. Version 3.1.9 needs
  the second contrast method to retain that result.
* `angled-photo.jpg` is a synthetic 540 × 424 projection of a 33-module
  Q-level code for `https://zone-74.example.org/aisle/6A?demo=005`.
  The 248 px reference square is compressed vertically to 62%, projected
  with slope −0.54, rotated −8° and encoded as JPEG at quality 0.78.
  Safari and Playwright WebKit missed it with the histogram retry.
* `faint.png` encodes `https://lot-3.example.org/X` in an inverted Q-level
  code with 7 px modules on a 484 × 484 grayscale PNG. The intensities
  are 64 and 76. The usual local and histogram thresholds both missed it.

## Mixed images and selection

Segno 1.6.6 encoded these synthetic samples in byte mode, UTF-8 without
ECI, error correction M with boosting disabled. Coordinates are symbol
centers in pixels. The following individual symbols have eight pixels
per module and a four-module margin.

* `ambiguous-text.png` contains `Alice.Smith: meeting notes`.
* `ambiguous-uri.png` contains `Alice.Smith://private-note`.
* `reference.png` contains `Invoice-7614:JK321`.
* `known-app.png` contains `tg://resolve?domain=JordanSecret`.
* `mail-fragment.png` contains `mailto:alice%23demo@example.org?subject=PRIVATE%23NOTE&X-Custom=secret#x&bcc=bogus@example.org`.
* `mail-private.png` contains `mailto:demo@example.org?subject=PRIVATE-SUBJECT&bcc=hidden@example.org`.
* `geo-private.png` contains the synthetic coordinates `geo:12.345678,98.765432`.
* `wifi-extra.png` contains `WIFI:S:PRIVATE;T:WPA;X-Custom:secret;;`.
* `parameter-url.png` contains `https://outer.pages.dev/?https://inner.example.org/path?value=secret`.

These four symbols use the same settings and Segno’s 1-bit grayscale PNG output.

* `ambiguous-fragment.png` contains `https://pay.north-lot.pages.dev/#url=https://inner.example.org&email=demo@private.example.org`.
* `unnamed-site.png` contains `mailto:demo@example.org?body=https%3A%2F%2Fprivate_site.example.org%2FPRIVATE`.
* `map-search.png` contains `geo:0,0?q=PRIVATE%20CANARY`.
* `unicode-address.png` contains `https://pay.north-lot.pages.dev/café?ville=Québec#京都`.

The 960 × 480 pairs use nine pixels per module, centered at (240, 240)
and (720, 240). The 4,096 × 768 pairs use sixteen and two pixels per
module at (840, 384) and (3250, 384).

* `same-host.png` contains `https://tickets.example.org/park?zone=A#north`
  and `https://tickets.example.org/exit?zone=B#south` in the smaller layout.
  `same-host-alpha.png` uses the same positions, with white modules on the
  left and black on the right over transparency. The two background reads
  produce detections in the opposite order to the spatially sorted choices.
* `damaged-neighbor.png` uses the smaller layout and the mixed-pair URLs
  below. In the right symbol of height H, rows from floor(0.3 H) up to
  but excluding floor(0.7 H) are erased, counting from zero.
* The mixed pairs contain `https://large.example.org/parking` on the left
  and `https://small.example.org/parking` on the right. `mixed-size.png`
  is black on white in the larger layout. `mixed-alpha.png` is white and
  black on transparent in the smaller layout. `mixed-size-alpha.png` is
  black and white on transparent in the larger layout.

## Repeated private fields

`repeated-contact.png` is a synthetic vCard encoded by Segno 1.6.6 in QR
byte mode (UTF-8, no ECI, error correction M without boosting, scale 8,
border 4). Join the following lines with CRLF, with no final line break.

```text
BEGIN:VCARD
VERSION:4.0
FN;LANGUAGE=en:Alice
FN;LANGUAGE=fr:Alicia
END:VCARD
```

## Address decisions

These synthetic images use the pinned `zxing-wasm` writer 3.1.9 with
`QRCode`, error correction M, scale 8 and quiet zones enabled.

* `ordinary-site.png` contains `https://www.iana.org/`.
* `lookalike.png` contains `https://xn--bc-6kc.example/`.
* `shared-platform.png` contains `https://sites.google.com/view/qrwarden-fixture`.
* `short-link.png` contains `https://forms.gle/QRWARDEN-FIXTURE`.
* `possible-short-link.png` contains `bit.ly/QRWARDEN-FIXTURE-PRIVATE`.

See [the comprehension study](../../../docs/COMPREHENSION_STUDY.md) for
the case order, the sixth symbol and the facilitator's answer key.

The link target tests stop at the navigation boundary. Never follow the links.
