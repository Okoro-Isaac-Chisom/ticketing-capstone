import qrcode from './qr.js'; // the vendored third-party encoder (a black box: see docs/third-party.md)

// The QR code as rows of 0/1 (1 = a dark square). Separate from drawing so it can be tested.
export function qrMatrix(text) {
  const qr = qrcode(0, 'M'); // 0 = pick the smallest size that fits; 'M' = can survive ~15% damage
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  return Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, col) => (qr.isDark(row, col) ? 1 : 0)));
}

// Draw the QR code on a <canvas>. Drawing with fillRect (not an image string or innerHTML)
// works under our strict Content-Security-Policy. `margin` is the blank "quiet zone" of 4 squares
// that scanners need around the code.
export function drawQr(canvas, text, { scale = 5, margin = 4 } = {}) {
  const matrix = qrMatrix(text);
  const pixels = (matrix.length + margin * 2) * scale;
  canvas.width = pixels;
  canvas.height = pixels;
  const context = canvas.getContext?.('2d');
  if (!context) return false; // no canvas support: the text code is shown as well
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, pixels, pixels);
  context.fillStyle = '#000000';
  matrix.forEach((row, r) => row.forEach((dark, c) => {
    if (dark) context.fillRect((c + margin) * scale, (r + margin) * scale, scale, scale);
  }));
  return true;
}
