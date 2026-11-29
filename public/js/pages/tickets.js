import { listMyBookings, cancelBooking, ApiError } from '../api.js';
import { getSession, redirectToLogin } from '../session.js';
import { el, clear } from '../ui.js';
import { formatPrice, formatDate } from '../format.js';

const STATUS_TEXT = { pending: 'Not paid yet', paid: 'Paid', cancelled: 'Cancelled', refunded: 'Refunded', checked_in: 'Checked in' };

// "My tickets": the logged-in attendee's own bookings.
export async function initTickets({ root = document.querySelector('#app'), redirect = redirectToLogin } = {}) {
  const user = getSession()?.user;
  if (!user) return redirect();
  if (user.role !== 'attendee') return show('My tickets is for attendee accounts. Log in with an attendee account to see tickets.');

  function show(message) {
    clear(root);
    root.removeAttribute('aria-busy');
    root.append(el('h1', { text: 'My tickets' }), el('p', { class: 'form-error', role: 'alert', text: message }));
  }

  const message = el('p', { class: 'form-error', role: 'alert' });

  function card(booking) {
    const cancel = el('button', {
      type: 'button', class: 'button',
      text: 'Cancel booking',
      onclick: async (e) => {
        const button = e.currentTarget; // save it NOW: after an await, e.currentTarget is null
        button.disabled = true;
        try {
          await cancelBooking(booking.reference);
          await load();
        } catch (err) {
          message.textContent = err instanceof ApiError ? err.message : 'Could not cancel. Please try again.';
          button.disabled = false;
        }
      },
    });
    return el('li', { class: `booking-card status-${booking.status}` }, [
      el('h2', {}, [el('a', { href: `/event.html?id=${encodeURIComponent(booking.eventId)}`, text: booking.eventTitle ?? 'Event' })]),
      el('p', { class: 'meta', text: booking.eventStartsAt ? formatDate(booking.eventStartsAt) : '' }),
      el('p', { text: `${booking.quantity} × ${booking.tierName ?? 'ticket'} · ${formatPrice(booking.totalCents)}` }),
      el('p', {}, ['Booking reference: ', el('strong', { text: booking.reference })]),
      el('span', { class: `badge status-${booking.status}`, text: STATUS_TEXT[booking.status] ?? booking.status }),
      booking.status === 'pending' ? el('div', { class: 'actions' }, [cancel]) : null,
    ]);
  }

  async function load() {
    root.setAttribute('aria-busy', 'true');
    clear(root);
    root.append(el('h1', { text: 'My tickets' }), message);
    try {
      const { bookings } = await listMyBookings();
      message.textContent = '';
      root.append(bookings.length === 0
        ? el('p', {}, ['You have no bookings yet. ', el('a', { href: '/index.html', text: 'Browse events' }), '.'])
        : el('ul', { class: 'booking-list' }, bookings.map(card)));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return redirect(); // the session ended
      message.textContent = err instanceof ApiError ? err.message : 'Could not load your bookings.';
    } finally {
      root.removeAttribute('aria-busy');
    }
  }

  await load();
}
