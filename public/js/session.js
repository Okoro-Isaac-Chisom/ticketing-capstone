// Remembers who is logged in, between pages. Only api.js, nav.js and the login page use it.
//
// The token is kept in localStorage so a login survives opening another tab. The trade-off:
// any script running on the page could read it. That is why this site never uses innerHTML
// (see ui.js) and why Build 9 adds a Content-Security-Policy.
const KEY = 'ticketing.session';
let override = null; // tests can supply a fake storage

export function useStorage(fake) { override = fake; }

// Reading localStorage can throw (for example in some private-browsing modes), so we guard it.
function storage() {
  try { return override ?? globalThis.localStorage ?? null; } catch { return null; }
}

// { token, user: { id, name, email, role } } or null
export function getSession() {
  try {
    const raw = storage()?.getItem(KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    return session && typeof session.token === 'string' && session.user?.id ? session : null;
  } catch {
    return null;
  }
}

export function saveSession({ token, user }) {
  try { storage()?.setItem(KEY, JSON.stringify({ token, user })); } catch { /* storage full or blocked: stay logged out */ }
}

export function clearSession() {
  try { storage()?.removeItem(KEY); } catch { /* nothing to clear */ }
}

// Where to go after logging in. ONLY paths on this site are allowed, so a link like
// /login.html?next=https://evil.example cannot send someone to another website (an "open redirect").
export function safeNext(next, fallback = '/index.html') {
  if (typeof next !== 'string' || !/^\/(?![/\\])[\w\-./?=&%]*$/.test(next)) return fallback;
  return next;
}

export function loginUrl(next) {
  return `/login.html?next=${encodeURIComponent(next)}`;
}

// A sensible first page for each kind of account.
export function homeFor(user) {
  if (user?.role === 'organizer') return '/organizer.html';
  return user?.role === 'staff' ? '/checkin.html' : '/index.html';
}

// Send a logged-out visitor to the login page, then back to where they were.
export function redirectToLogin() {
  const { pathname, search } = globalThis.location;
  globalThis.location.assign(loginUrl(pathname + search));
}
