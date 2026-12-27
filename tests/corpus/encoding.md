# Encoding fixtures

The `bom-*.png` samples were generated with Segno 1.6.6 in byte mode at
error correction M with boosting disabled. Each payload begins with the
UTF-8 bytes EF BB BF, followed by nothing (`only`), `hello` (`text`), or
`WIFI:T:WPA;S:Demo;P:secret;;` (`wifi`). Only files ending in `-eci.png`
declare UTF-8 via ECI 26. The network name and password are fictional.

`rmqr-kanji.png` uses rmqrcode 0.3.2, version R7x59, error correction M
and a single Kanji segment encoding 東京. All seven images use eight
pixels per module and a four-module white margin. No encoder ships with
the app.

## Independent mixed modes and symbol families

The following Segno 1.6.6 recipe runs from the checkout root. The wheel
`segno-1.6.6-py3-none-any.whl` has SHA-256
`28c7d081ed0cf935e0411293a465efd4d500704072cdb039778a2ab8736190c7`.
It can be used directly on `PYTHONPATH` without installing it.

```python
import segno
from segno.consts import MODE_ALPHANUMERIC, MODE_BYTE, MODE_KANJI

url = "https://train.pages.dev/"
tokyo = ("東京", MODE_KANJI, "shift_jis")
for name, segments in {
    "mixed-station": [("STATION ", MODE_ALPHANUMERIC), tokyo],
    "mixed-link": [(url, MODE_BYTE), tokyo],
    "byte-link": [((url + "東京").encode("shift_jis"), MODE_BYTE)],
    "utf8-link": [(url + "東京", MODE_BYTE, "utf-8")],
    "mixed-unresolved": [(url + "élève", MODE_BYTE, "utf-8"), tokyo],
    "mixed-wave": [(url, MODE_BYTE), ("〜", MODE_KANJI, "shift_jis")],
    "latin1-link": [(url + "caféA", MODE_BYTE, "iso-8859-1")],
}.items():
    segno.make_qr(segments, error="M", boost_error=False).save(
        f"tests/corpus/{name}.png", scale=8, border=4)
segno.make_micro("TRAIN 24", version="M4", error="M", boost_error=False).save(
    "tests/corpus/segno-micro.png", scale=8, border=4)
```

None declares ECI. `mixed-link` and `byte-link` have identical raw bytes
and identical reader `bytesECI`. The bytes of `mixed-unresolved` require
more than one character encoding. The wave dash in `mixed-wave` encodes
as 81 60, which the reader maps to U+301C and a browser Shift JIS decoder
maps to U+FF5E. The E9 41 ending of `latin1-link` is also a possible Shift
JIS pair in a plain ISO-8859-1 byte segment.

These two independent Segno fixtures explicitly set ECI 20. The wave dash
still disagrees with the browser mapping. The station name has one reading.

```python
import segno
for name, tail in [("eci-wave", "〜"), ("eci-station", "東京")]:
    segno.make_qr("https://train.pages.dev/" + tail, mode="byte",
                  encoding="shift_jis", eci=True, error="M", boost_error=False
                  ).save(f"tests/corpus/{name}.png", scale=8, border=4)
```

## Independent Data Matrix, Aztec and synthetic JPEG photos

Use the unpacked npm archive of `bwip-js@4.7.0` and the checkout's
`sharp@0.35.5`. The archive's npm integrity is
`sha512-b7oQcgbWUl8rpcZayQ32SQrBCNteiZFuLkimKKBRlPwIHCeUN2VNeUE3HCMYShe04Evxd+ucS9uUAOsvNKjQbA==`.
Regeneration is optional. From the checkout root run
`node tests/corpus/generate-photos.mjs /path/to/unpacked/package` with
the directory containing bwip-js's package.json. No generator runs in
the app or during tests.

The script creates two independent PNG symbols, `bwip-datamatrix` and
`bwip-azteccode`, and three JPEGs of synthetic tickets. The latter are
generated in sensor coordinates with perspective distortion, uneven
lighting, seeded noise, mild blur and lossy compression. The only EXIF
entry is the orientation tag. No personal media is used.

| JPEG | Encoded pixels | Orientation | Purpose |
| --- | --- | --- | --- |
| phone-12mp-rotated | 4032 × 3024 | 6 | East on the left and west on the right after rotation into portrait |
| phone-16mp-upright | 4608 × 3456 | 0 | Small single code near the pixel limit, orientation unspecified |
| phone-24mp-over | 6000 × 4000 | 1 | Compressed file within the byte limit, pixel count above the limit |

All addresses are synthetic test data. Do not navigate to them.
