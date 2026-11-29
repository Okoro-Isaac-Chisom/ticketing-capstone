import { login, signup, ApiError } from '../api.js';
import { getSession, safeNext, homeFor } from '../session.js';
import { el, clear } from '../ui.js';

// Log in / sign up. After success we go back to the page the person came from (?next=...),
// but only if it is a path on THIS site (safeNext), otherwise to their home page.
export function initLogin({ search = globalThis.location?.search ?? '', go = (url) => globalThis.location.assign(url), doc = document } = {}) {
  const next = new URLSearchParams(search).get('next');
  const done = (user) => go(next ? safeNext(next, homeFor(user)) : homeFor(user));

  // Already logged in? Say so (the forms stay, in case they want another account).
  const existing = getSession()?.user;
  if (existing) {
    const note = doc.querySelector('#already');
    clear(note);
    note.append(`You are signed in as ${existing.name} (${existing.role}). `, el('a', { href: homeFor(existing), text: 'Continue' }), '.');
    note.hidden = false;
  }

  // Both forms work the same way: read the fields, call the API, show an error or move on.
  function wire(formId, errorId, action) {
    const form = doc.querySelector(formId);
    const error = doc.querySelector(errorId);
    const button = form.querySelector('button[type=submit]');
    const label = button.textContent;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      error.textContent = '';
      button.disabled = true;
      button.textContent = 'Please wait...';
      try {
        done(await action(form.elements));
      } catch (err) {
        error.textContent = err instanceof ApiError ? err.message : 'Something went wrong. Please try again.';
        button.disabled = false;
        button.textContent = label;
      }
    });
  }

  wire('#login-form', '#login-error', (f) => login({ email: f.email.value, password: f.password.value }));
  wire('#signup-form', '#signup-error', (f) => signup({ name: f.name.value, email: f.email.value, password: f.password.value, role: f.role.value }));
}
