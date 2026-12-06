import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, existsSync, mkdtempSync, rmSync, statSync as stat } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/http/app.js';
import { createRouter } from '../src/http/router.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { SECURITY_HEADERS } from '../src/http/securityHeaders.js';
import { loadConfig } from '../src/config.js';
import { qrMatrix, drawQr } from '../public/js/qrCanvas.js';
import { TEST_SECRET } from './helpers.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const publicDir = path.join(ROOT, 'public');

function filesUnder(dir, skip = ['node_modules', '.git', 'data']) {
  return readdirSync(dir).flatMap((name) => {
    if (skip.includes(name)) return [];
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? filesUnder(full, skip) : [full];
  });
}
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
// Comments explain the rules, so they are removed before looking for banned things in CODE.
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|(^|\s)\/\/.*$/gm, '$1');

// ---------- security headers on EVERY kind of response ----------
describe('security headers', () => {
  let server; let base;
  before(async () => {
    const router = createRouter();
    router.add('GET', '/api/boom', () => { throw new Error('secret internal detail'); });
    router.add('POST', '/api/echo', ({ body }) => ({ body: { body } }));
    server = createApp({ publicDir, repo: createMemoryRepository(), tokenSecret: TEST_SECRET, router, logger: { error() {} } });
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => new Promise((resolve) => server.close(resolve)));

  const responses = [
    ['a page', 'GET', '/'],
    ['another page', 'GET', '/tickets.html'],
    ['a script', 'GET', '/js/api.js'],
    ['a stylesheet', 'GET', '/css/styles.css'],
    ['a missing file (404)', 'GET', '/nope.html'],
    ['an unknown API path (404)', 'GET', '/api/nope'],
    ['an attempt to leave public/ (blocked)', 'GET', '/..%2fpackage.json'],
    ['a server error (500)', 'GET', '/api/boom'],
    ['bad JSON (400)', 'POST', '/api/echo', '{not json'],
    ['a good API answer', 'POST', '/api/echo', '{"a":1}'],
  ];
  for (const [label, method, p, body] of responses) {
    test(`${label} carries every security header`, async () => {
      const res = await fetch(base + p, { method, headers: body ? { 'content-type': 'application/json' } : {}, body });
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
        assert.equal(res.headers.get(name), value, `${name} missing or wrong on ${label} (status ${res.status})`);
      }
      if (p.startsWith('/api/')) assert.equal(res.headers.get('cache-control'), 'no-store', 'API answers are never cached');
    });
  }

  test('the Content-Security-Policy is strict: only our own files, no inline code, no eval, no framing', () => {
    const csp = SECURITY_HEADERS['Content-Security-Policy'];
    const directives = Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));
    assert.deepEqual(directives['default-src'], ["'self'"]);
    assert.deepEqual(directives['script-src'], ["'self'"]);
    assert.deepEqual(directives['connect-src'], ["'self'"]);
    assert.deepEqual(directives['object-src'], ["'none'"]);
    assert.deepEqual(directives['frame-ancestors'], ["'none'"]);
    assert.deepEqual(directives['base-uri'], ["'none'"]);
    assert.ok(!/unsafe-inline|unsafe-eval|\*|https?:/.test(csp), 'no unsafe-inline, unsafe-eval, wildcard or other site');
  });

  test('other headers: no sniffing, no referrer leaks, no framing, camera only for our own pages', () => {
    assert.equal(SECURITY_HEADERS['X-Content-Type-Options'], 'nosniff');
    assert.equal(SECURITY_HEADERS['Referrer-Policy'], 'no-referrer');
    assert.equal(SECURITY_HEADERS['X-Frame-Options'], 'DENY');
    assert.match(SECURITY_HEADERS['Permissions-Policy'], /camera=\(self\)/);
    assert.match(SECURITY_HEADERS['Permissions-Policy'], /microphone=\(\)/);
  });
});

// ---------- the pages must work UNDER that policy ----------
describe('pages contain nothing a strict Content-Security-Policy would block', () => {
  const pages = readdirSync(publicDir).filter((f) => f.endsWith('.html'));
  test('there are pages to check', () => assert.ok(pages.length >= 6));
  for (const page of pages) {
    test(`${page}: no inline scripts, handlers, styles or outside resources`, () => {
      const html = withoutComments(read(`public/${page}`));
      const scripts = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1]);
      assert.ok(scripts.length >= 1, 'has a script');
      for (const attrs of scripts) {
        assert.match(attrs, /\bsrc="\/[^"]+"/, 'every script is a file on this site (no inline code)');
        assert.match(attrs, /type="module"/);
      }
      assert.ok(!/<script\b[^>]*>[^<]+<\/script>/.test(html), 'no code between <script> tags');
      assert.ok(!/\son[a-z]+\s*=/i.test(html), 'no onclick= and similar handlers');
      assert.ok(!/\sstyle\s*=/i.test(html), 'no style="..." attributes');
      assert.ok(!/<style\b/i.test(html), 'no <style> blocks');
      assert.ok(!/javascript:/i.test(html), 'no javascript: links');
      assert.ok(!/(src|href|action)\s*=\s*"(?:https?:)?\/\//i.test(html), 'nothing loaded from or sent to another site');
    });
  }

  test('our scripts never set inline styles or run strings as code', () => {
    for (const file of filesUnder(path.join(publicDir, 'js')).filter((f) => f.endsWith('.js') && !f.endsWith('qr.js'))) {
      const code = withoutComments(readFileSync(file, 'utf8'));
      const name = path.relative(publicDir, file);
      assert.ok(!/setAttribute\(\s*['"]style['"]/.test(code), `${name} must not set a style attribute`);
      assert.ok(!/\bstyle\s*:/.test(code), `${name} must not pass style: to el()`);
      assert.ok(!/\bnew Function\b|\beval\s*\(|setTimeout\(\s*['"]/.test(code), `${name} must not run text as code`);
    }
  });

  test('the vendored QR library needs no eval or Function either (so the policy never has to allow them)', () => {
    const code = withoutComments(read('public/js/qr.js'));
    assert.ok(!/\beval\s*\(|new Function|innerHTML|document\.write/.test(code));
  });

  test('all label rules still hold for the check-in page (every control has a <label>)', () => {
    const html = read('public/checkin.html');
    for (const id of ['event', 'code']) assert.ok(html.includes(`for="${id}"`), `#${id} needs a label`);
  });
});

// ---------- the vendored QR encoder and our drawing of it ----------
describe('QR codes', () => {
  const finder = (m, top, left) => {
    // A "finder pattern": a 7x7 ring, a light ring inside it, and a 3x3 dark centre.
    for (let r = 0; r < 7; r += 1) {
      for (let c = 0; c < 7; c += 1) {
        const edge = r === 0 || r === 6 || c === 0 || c === 6;
        const centre = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        if (m[top + r][left + c] !== (edge || centre ? 1 : 0)) return false;
      }
    }
    return true;
  };
  const TICKET = `TK1.${'a'.repeat(40)}.${'b'.repeat(43)}`;

  test('a ticket-sized code is a square grid with the 3 corner markers every scanner looks for', () => {
    const m = qrMatrix(TICKET);
    const n = m.length;
    assert.ok(m.every((row) => row.length === n), 'square');
    assert.ok([21, 25, 29, 33, 37, 41, 45].includes(n), `a valid QR size, got ${n}`);
    assert.ok(finder(m, 0, 0) && finder(m, 0, n - 7) && finder(m, n - 7, 0), 'three finder patterns');
    for (let i = 8; i < n - 8; i += 1) assert.equal(m[6][i], i % 2 === 0 ? 1 : 0, 'timing pattern on row 6');
  });
  test('the same text always gives the same picture, different text a different one', () => {
    assert.deepEqual(qrMatrix(TICKET), qrMatrix(TICKET));
    assert.notDeepEqual(qrMatrix(TICKET), qrMatrix(TICKET.replace('a', 'c')));
  });
  test('drawQr paints exactly the dark squares, on white, with a quiet zone', () => {
    const rects = []; const fills = [];
    const canvas = { width: 0, height: 0, getContext: () => ({ set fillStyle(v) { fills.push(v); }, fillRect: (...r) => rects.push(r) }) };
    assert.equal(drawQr(canvas, TICKET, { scale: 3, margin: 4 }), true);
    const m = qrMatrix(TICKET);
    assert.equal(canvas.width, (m.length + 8) * 3);
    assert.deepEqual(rects[0], [0, 0, canvas.width, canvas.height], 'a white background first');
    assert.equal(rects.length - 1, m.flat().filter(Boolean).length, 'one square per dark module');
    assert.deepEqual(fills, ['#ffffff', '#000000']);
    assert.ok(rects.slice(1).every(([x, y]) => x >= 12 && y >= 12), 'nothing is drawn inside the 4-square quiet zone');
  });
  test('a browser without canvas support just returns false (the text code is shown instead)', () => {
    assert.equal(drawQr({ getContext: () => null }, TICKET), false);
  });
});

// ---------- CI ----------
describe('continuous integration (GitHub Actions)', () => {
  const ci = existsSync(path.join(ROOT, '.github/workflows/ci.yml')) ? read('.github/workflows/ci.yml') : '';
  test('a workflow file exists', () => assert.ok(ci.length > 0));
  test('it runs on every push and every pull request', () => {
    assert.match(ci, /^on:\s*\n\s+push:\s*\n\s+pull_request:/m);
    assert.ok(!/pull_request_target/.test(ci), 'pull_request_target would run untrusted code with secrets');
  });
  test('it checks out the code, sets up Node 22, and runs npm test', () => {
    assert.match(ci, /uses:\s*actions\/checkout@v\d+/);
    assert.match(ci, /uses:\s*actions\/setup-node@v\d+/);
    assert.match(ci, /node-version:\s*22/);
    assert.match(ci, /run:\s*npm test/);
  });
  test('it has the least permission it needs (read-only)', () => assert.match(ci, /permissions:\s*\n\s+contents:\s*read/));
  test('it contains no real secrets: only clearly-labelled throw-away values', () => {
    for (const m of ci.matchAll(/(TOKEN_SECRET|TICKET_SECRET):\s*(\S+)/g)) assert.match(m[2], /^ci-only-/, `${m[1]} must be an obvious throw-away value`);
  });
});

// ---------- secrets ----------
describe('secrets are not in the repository', () => {
  test('.env files are ignored by Git, but the example file is not', () => {
    const ignore = read('.gitignore').split('\n').map((l) => l.trim());
    assert.ok(ignore.includes('.env') && ignore.includes('data/'));
    assert.ok(ignore.includes('!.env.example'));
  });
  test('.env.example has every setting, with placeholders only', () => {
    const example = read('.env.example');
    for (const key of ['TOKEN_SECRET', 'TICKET_SECRET']) assert.match(example, new RegExp(`^${key}=replace-me`, 'm'));
    assert.ok(!/^[A-Z_]*(SECRET|PASSWORD|KEY)=(?!replace-me)\S{16,}/m.test(example));
  });
  test('no file contains something that looks like a real secret', () => {
    const allowed = (f) => /test[\\/]/.test(f) || f.endsWith('ci.yml') || f.endsWith('.env.example');
    const suspicious = /(SECRET|PASSWORD|PASSWD|TOKEN|API_KEY)\s*[=:]\s*['"]?[A-Za-z0-9_\-+/]{32,}/;
    for (const file of filesUnder(ROOT).filter((f) => /\.(js|json|md|yml|yaml|html|sql|sh|env)$/.test(f) && !allowed(f))) {
      const hit = readFileSync(file, 'utf8').split('\n').find((line) => suspicious.test(line));
      assert.ok(!hit, `${path.relative(ROOT, file)} looks like it contains a secret: ${hit?.trim().slice(0, 60)}`);
    }
  });
  test('no .env or database file is sitting in the project folder tree that would be committed', () => {
    for (const file of filesUnder(ROOT)) assert.ok(!/(^|[\\/])\.env$/.test(file) && !/\.db(-wal|-shm)?$/.test(file), `${path.relative(ROOT, file)} must not be committed`);
  });
});

// ---------- secret loading ----------
describe('config: secrets', () => {
  const GOOD = { TOKEN_SECRET: 'a'.repeat(40), TICKET_SECRET: 'b'.repeat(40) };
  test('in PRODUCTION both secrets are required: there is no fallback', () => {
    assert.throws(() => loadConfig({ NODE_ENV: 'production' }), /TOKEN_SECRET is required/);
    assert.throws(() => loadConfig({ NODE_ENV: 'production', TOKEN_SECRET: GOOD.TOKEN_SECRET }), /TICKET_SECRET is required/);
    assert.throws(() => loadConfig({ NODE_ENV: 'production', TICKET_SECRET: GOOD.TICKET_SECRET }), /TOKEN_SECRET is required/);
    const ok = loadConfig({ NODE_ENV: 'production', ...GOOD });
    assert.equal(ok.secretWasGenerated, false);
    assert.equal(ok.ticketSecret, GOOD.TICKET_SECRET);
  });
  test('production ignores a development secrets file even if one exists', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cfg-'));
    try {
      const file = path.join(dir, 'dev-secrets.json');
      loadConfig({}, { devSecretsFile: file }); // creates it
      assert.throws(() => loadConfig({ NODE_ENV: 'production' }, { devSecretsFile: file }), /required/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('secrets must be long and DIFFERENT from each other', () => {
    assert.throws(() => loadConfig({ TOKEN_SECRET: 'short', TICKET_SECRET: GOOD.TICKET_SECRET }), /at least 32/);
    assert.throws(() => loadConfig({ TOKEN_SECRET: GOOD.TOKEN_SECRET, TICKET_SECRET: 'short' }), /at least 32/);
    assert.throws(() => loadConfig({ TOKEN_SECRET: 'z'.repeat(40), TICKET_SECRET: 'z'.repeat(40) }), /must be different/);
  });
  test('in development with no file, secrets are random and different every run', () => {
    const a = loadConfig({}); const b = loadConfig({});
    assert.notEqual(a.tokenSecret, a.ticketSecret);
    assert.notEqual(a.tokenSecret, b.tokenSecret);
  });
  test('in development with a file, secrets are made once, kept private, and survive a restart', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cfg-'));
    try {
      const file = path.join(dir, 'nested', 'dev-secrets.json');
      const first = loadConfig({}, { devSecretsFile: file });
      const second = loadConfig({}, { devSecretsFile: file });
      assert.equal(second.tokenSecret, first.tokenSecret);
      assert.equal(second.ticketSecret, first.ticketSecret);
      assert.equal(first.secretWasGenerated, true);
      if (process.platform !== 'win32') assert.equal(stat(file).mode & 0o077, 0, 'only the owner can read the file');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('an environment variable always beats the file', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cfg-'));
    try {
      const file = path.join(dir, 'dev-secrets.json');
      loadConfig({}, { devSecretsFile: file });
      const c = loadConfig({ TOKEN_SECRET: GOOD.TOKEN_SECRET }, { devSecretsFile: file });
      assert.equal(c.tokenSecret, GOOD.TOKEN_SECRET);
      assert.notEqual(c.ticketSecret, GOOD.TOKEN_SECRET);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('a damaged secrets file is replaced, not trusted', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cfg-'));
    try {
      const file = path.join(dir, 'dev-secrets.json');
      loadConfig({}, { devSecretsFile: file });
      writeBad(file);
      assert.ok(loadConfig({}, { devSecretsFile: file }).tokenSecret.length >= 32);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
import { writeFileSync } from 'node:fs';
const writeBad = (file) => writeFileSync(file, '{"TOKEN_SECRET":"short","TICKET_SECRET":5}');
