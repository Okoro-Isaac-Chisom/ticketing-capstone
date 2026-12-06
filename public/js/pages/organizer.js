import { listMyEvents, createEvent, addTier, publishEvent, unpublishEvent, assignStaff, listEventStaff, ApiError } from '../api.js';
import { getSession, redirectToLogin } from '../session.js';
import { el, clear } from '../ui.js';
import { formatPrice, formatDate } from '../format.js';

const messageFor = (err) => (err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');

// The organizer dashboard: create events, add ticket tiers, publish and unpublish.
export async function initOrganizer({ doc = document, redirect = redirectToLogin } = {}) {
  const user = getSession()?.user;
  if (!user) return redirect();

  const root = doc.querySelector('#app');
  const statusLine = doc.querySelector('#status-line');
  const form = doc.querySelector('#event-form');
  const formError = doc.querySelector('#event-error');
  const list = doc.querySelector('#my-events');

  if (user.role !== 'organizer') {
    statusLine.textContent = 'This page is for organizer accounts. Log in with an organizer account to manage events.';
    root.removeAttribute('aria-busy');
    return undefined;
  }
  form.hidden = false;

  // ---------- one event: its tiers, an "add tier" form, and the publish button ----------
  function eventCard({ event, tiers }) {
    const published = event.status === 'PUBLISHED';
    const tierError = el('p', { class: 'form-error', role: 'alert' });
    const ids = { name: `tier-name-${event.id}`, price: `tier-price-${event.id}`, cap: `tier-cap-${event.id}` };
    const name = el('input', { id: ids.name, name: 'name', type: 'text', required: true });
    const price = el('input', { id: ids.price, name: 'price', type: 'number', min: 0, step: 1, inputmode: 'numeric', required: true });
    const capacity = el('input', { id: ids.cap, name: 'capacity', type: 'number', min: 1, step: 1, inputmode: 'numeric', required: true });

    const tierForm = el('form', {
      class: 'tier-form', novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        tierError.textContent = '';
        const naira = Number(price.value);
        const seats = Number(capacity.value);
        if (price.value.trim() === '' || !Number.isInteger(naira) || naira < 0) { tierError.textContent = 'Enter the price as a whole number of naira (0 for free).'; return; }
        if (capacity.value.trim() === '' || !Number.isInteger(seats) || seats < 1) { tierError.textContent = 'Capacity must be a whole number, at least 1.'; return; }
        try {
          await addTier(event.id, { name: name.value, priceCents: naira * 100, capacity: seats }); // the API works in whole cents (kobo)
          await load('Ticket tier added.');
        } catch (err) {
          tierError.textContent = messageFor(err);
        }
      },
    }, [
      el('h4', { text: 'Add a ticket tier' }),
      el('div', { class: 'grid-form' }, [
        el('div', { class: 'field' }, [el('label', { for: ids.name, text: 'Tier name' }), name]),
        el('div', { class: 'field' }, [el('label', { for: ids.price, text: 'Price (₦)' }), price]),
        el('div', { class: 'field' }, [el('label', { for: ids.cap, text: 'Number of tickets' }), capacity]),
      ]),
      tierError,
      el('button', { type: 'submit', class: 'button', text: 'Add tier' }),
    ]);

    // ----- door staff: who may check tickets in for this event -----
    const staffError = el('p', { class: 'form-error', role: 'alert' });
    const staffNames = el('p', { class: 'meta', text: 'Loading door staff...' });
    const showStaff = ({ staff }) => { staffNames.textContent = staff.length === 0 ? 'No door staff yet.' : `Door staff: ${staff.map((p) => `${p.name} (${p.email})`).join(', ')}`; };
    listEventStaff(event.id).then(showStaff).catch(() => { staffNames.textContent = ''; });
    const staffEmailId = `staff-email-${event.id}`;
    const staffEmail = el('input', { id: staffEmailId, name: 'email', type: 'email', autocomplete: 'off', required: true });
    const staffForm = el('form', {
      class: 'tier-form', novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        staffError.textContent = '';
        try {
          showStaff(await assignStaff(event.id, staffEmail.value));
          staffEmail.value = '';
        } catch (err) {
          staffError.textContent = messageFor(err); // for example: they have not signed up as staff yet
        }
      },
    }, [
      el('h4', { text: 'Door staff' }),
      staffNames,
      el('div', { class: 'field' }, [el('label', { for: staffEmailId, text: 'Staff member\'s email (they must have a staff account)' }), staffEmail]),
      staffError,
      el('button', { type: 'submit', class: 'button', text: 'Assign to this event' }),
    ]);

    const toggleError = el('p', { class: 'form-error', role: 'alert' });
    const toggle = el('button', {
      type: 'button', class: published ? 'button' : 'button primary',
      text: published ? 'Unpublish' : 'Publish',
      onclick: async (e) => {
        const button = e.currentTarget; // save it NOW: after an await, e.currentTarget is null
        button.disabled = true;
        toggleError.textContent = '';
        try {
          await (published ? unpublishEvent(event.id) : publishEvent(event.id));
          await load(published ? 'Event unpublished: it is hidden from the public.' : 'Event published: everyone can see it now.');
        } catch (err) {
          toggleError.textContent = messageFor(err); // for example: no tiers yet
          button.disabled = false;
        }
      },
    });

    return el('article', { class: 'event-admin' }, [
      el('h3', {}, [event.title, ' ', el('span', { class: `badge ${published ? '' : 'low'}`, text: published ? 'Published' : 'Draft' })]),
      el('p', { class: 'meta', text: `${event.venue}, ${event.city} · ${formatDate(event.startsAt)}` }),
      tiers.length === 0
        ? el('p', { text: 'No ticket tiers yet. Add one before you publish.' })
        : el('ul', { class: 'tier-list' }, tiers.map((t) => el('li', { text: `${t.name}: ${formatPrice(t.priceCents)} · ${t.sold} of ${t.capacity} sold` }))),
      tierForm,
      staffForm,
      el('div', { class: 'actions' }, [toggle, el('a', { class: 'button', href: `/event.html?id=${encodeURIComponent(event.id)}`, text: 'Preview page' })]),
      toggleError,
    ]);
  }

  async function load(notice = '') {
    root.setAttribute('aria-busy', 'true');
    try {
      const { events } = await listMyEvents();
      clear(list);
      list.append(...events.map(eventCard));
      statusLine.textContent = notice || (events.length === 0 ? 'You have no events yet. Create your first one below.' : `${events.length} event${events.length === 1 ? '' : 's'}`);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return redirect();
      statusLine.textContent = messageFor(err);
    } finally {
      root.removeAttribute('aria-busy');
    }
    return undefined;
  }

  // ---------- create an event ----------
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    formError.textContent = '';
    const f = form.elements;
    const start = new Date(f.startsAt.value); // the browser gives local time; we send UTC
    if (f.startsAt.value === '' || Number.isNaN(start.getTime())) { formError.textContent = 'Choose a start date and time.'; return; }
    try {
      await createEvent({ title: f.title.value, city: f.city.value, venue: f.venue.value, startsAt: start.toISOString() });
      form.reset();
      await load('Event created as a draft. Add a ticket tier, then publish it.');
    } catch (err) {
      formError.textContent = messageFor(err);
    }
  });

  return load();
}
