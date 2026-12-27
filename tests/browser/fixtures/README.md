# Independent review examples

These synthetic symbols use the independent npm `qrcode` encoder 1.5.4
at error correction M, scale 7 and the default four-module quiet zone.
The encoder and compositor are not app or test dependencies.

* `telephone.png` contains `tel:+1-202-555-0103;ext=42`, a fictional number.
* `parking.png` contains `https://pay.north-lot.pages.dev/LOT-17?ticket=CANARY-17#receipt`.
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

The link target tests stop at the navigation boundary. Never follow the links.
