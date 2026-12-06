# Third-party code

The project has **no packages** (nothing in `package.json` to install). It does include **one vendored file**:

| File | What | Version | Licence |
|---|---|---|---|
| `public/js/qr.js` | "QR Code Generator for JavaScript" by Kazuhiko Arase (npm: `qrcode-generator`) | 1.4.4 | MIT |

## How we use it

We treat it as a **black box**. Only `public/js/qrCanvas.js` calls it (`qrcode(0, 'M')`, `addData`, `make`,
`getModuleCount`, `isDark`) to get a grid of dark and light squares, which we draw on a `<canvas>`.

## The one change we made

The original ends with a wrapper for old module systems (UMD). We replaced that wrapper with `export default qrcode;` so a
browser can import it as an ES module, and added a comment at the top saying where it came from. Nothing else was edited.

## Why it is safe to ship under our Content-Security-Policy

It uses no `eval`, no `new Function`, no `innerHTML` and touches no page elements. A test checks that
(`test/security.test.js`). We also checked that real ticket codes drawn by our code are read correctly by an independent QR decoder.

## Known limits

- Its default byte mode handles plain ASCII and Latin-1 text. Our ticket codes are plain ASCII (base64url), so this does not matter.
  Do not put accented or other non-Latin text into a QR code with this file.
- It is a single copy in our repo. If a security flaw were ever found in it, we would need to replace the file by hand.

## Licence text

```
The MIT License (MIT)

Copyright (c) 2009 Kazuhiko Arase

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

"QR Code" is a registered trademark of DENSO WAVE INCORPORATED.
