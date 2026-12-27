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
