# Independent review examples

These synthetic symbols use the independent npm `qrcode` encoder 1.5.4
at error correction M, scale 7 and the default four-module quiet zone.
The encoder and compositor are not app or test dependencies.

* `telephone.png` contains `tel:+1-202-555-0103;ext=42`, a fictional number.
* `parking.png` contains `https://pay.north-lot.pages.dev/LOT-17?ticket=CANARY-17#receipt`.
* `same-domain.png` has a 900 × 500 white background. At (50, 100) and
  (470, 100), respectively, the two complete images encode
  `https://east.example.org/parking` and `https://west.example.org/parking`.

The link target tests stop at the navigation boundary. Never follow the links.
