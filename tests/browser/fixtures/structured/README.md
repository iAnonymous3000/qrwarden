# Structured QR images

Each pair encodes the same synthetic input from the `cases` table in
[`format-roundtrip.spec.ts`](../../format-roundtrip.spec.ts). The first
column gives the file name suffix and the last gives the exact input.
Preserve the vCard's CRLFs, including the final one, and the literal
percent escapes in the URIs.

The DPP sample uses the OpenSSL-exported compressed P-256 public key from
[`analyzer.test.ts`](../../../unit/analyzer.test.ts). The vCard 2.1
contact has an `N` field and no `FN`. The number is fictional. The padded
Base32 example spells `foo`. The migration sample is a synthetic single
TOTP entry for `QA` / `Demo` with the dummy bytes `0123456789abcdefghij`.
These tests check recognition and privacy, including the tentative labels.
They do not establish whether another app would accept a key or import an account.

To regenerate, use each row's suffix as `name` and its input as `text` in
this directory. The two encoders use different correction levels and module
sizes. Neither is required to run the tests.

Segno 1.6.6 (Python)

```python
import segno
qr = segno.make_qr(text, mode="byte", error="m", boost_error=False)
qr.save(f"segno-{name}.png", scale=5, border=4)
```

bwip-js 4.7.0 (Node.js)

```js
import bwipjs from "bwip-js";
import { writeFile } from "node:fs/promises";
const png = await bwipjs.toBuffer({
  bcid: "qrcode", text, eclevel: "Q", scale: 3, padding: 8, backgroundcolor: "FFFFFF",
});
await writeFile(`bwip-${name}.png`, png);
```
