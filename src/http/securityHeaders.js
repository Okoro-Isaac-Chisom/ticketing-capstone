// Headers added to EVERY response (pages, scripts, API answers, errors).
//
// The big one is the Content-Security-Policy (CSP): it tells the browser which scripts and
// resources may run. With no 'unsafe-inline' and no 'unsafe-eval', a script injected into a page
// (XSS) is blocked even if our own code had a hole. That is why the pages have no inline
// <script>, no onclick="..." and no style="..." attributes (a test checks this).
export const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",     // only our own files, never inline scripts
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",    // the page can only call OUR server
    "media-src 'self'",
    "object-src 'none'",     // no plugins
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'", // nobody may put our pages in a frame (clickjacking)
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',                 // never guess a file's type
  'Referrer-Policy': 'no-referrer',                    // do not leak page addresses to other sites
  'X-Frame-Options': 'DENY',                           // the same anti-framing rule for older browsers
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=()', // the check-in page may use the camera, nothing else
});

export function applySecurityHeaders(res) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
}
