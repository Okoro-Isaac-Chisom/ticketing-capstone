import { el, clear } from './ui.js';
import { getSession } from './session.js';
import { logout } from './api.js';

// The site header: links that depend on who is logged in.
// (This only decides what to SHOW. The server still checks every request.)
export function renderNav(header, user, onLogout) {
  clear(header);
  const links = [el('a', { href: '/index.html', text: 'Events' })];
  if (user?.role === 'attendee') links.push(el('a', { href: '/tickets.html', text: 'My tickets' }));
  if (user?.role === 'organizer') links.push(el('a', { href: '/organizer.html', text: 'My events' }));
  if (user?.role === 'staff') links.push(el('a', { href: '/checkin.html', text: 'Check in' }));

  header.append(
    el('a', { class: 'site-title', href: '/index.html', text: 'Event Ticketing' }),
    el('nav', { 'aria-label': 'Main', class: 'nav' }, [
      ...links,
      user
        ? [el('span', { class: 'who', text: `${user.name} (${user.role})` }), el('button', { type: 'button', class: 'link-button', text: 'Log out', onclick: onLogout })]
        : el('a', { href: '/login.html', text: 'Log in' }),
    ]),
  );
}

export function initNav(doc = document) {
  const header = doc.querySelector('#site-header');
  if (!header) return;
  renderNav(header, getSession()?.user ?? null, () => {
    logout();
    globalThis.location.assign('/index.html');
  });
}
