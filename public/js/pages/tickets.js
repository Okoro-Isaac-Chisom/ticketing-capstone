import { listMyBookings, cancelBooking, previewCancel, listMyWaitlist, acceptOffer, leaveWaitlist, ApiError } from '../api.js';
import { getSession, redirectToLogin } from '../session.js';
import { startCountdown } from '../countdown.js';
import { drawQr } from '../qrCanvas.js';
import { el, clear } from '../ui.js';
import { formatPrice, formatDate } from '../format.js';

const STATUS_TEXT = { pending: 'Not paid yet', paid: 'Paid', cancelled: 'Cancelled', refunded: 'Refunded', checked_in: 'Checked in' };
const messageFor = (err) => (err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');

// What cancelling would do, in words, shown BEFORE the person confirms.
export function describeCancel(status, { refundCents, percent }) {
  if (status === 'pending') return 'This booking has not been paid, so nothing will be charged or refunded. The seats will be released.';
  if (refundCents > 0) return `You will be refunded ${formatPrice(refundCents)} (${percent}% of what you paid). The seats will be released.`;
  return 'No refund: the event is less than 2 days away. The seats will still be released.';
}

// "My tickets": the logged-in attendee's own bookings and waitlist places.
export async function initTickets({
  root = document.querySelector('#app'),
  redirect = redirectToLogin,
  go = (url) => globalThis.location.assign(url),
} = {}) {
  const user = getSession()?.user;
  if (!user) return redirect();
  if (user.role !== 'attendee') return show('My tickets is for attendee accounts. Log in with an attendee account to see tickets.');

  function show(message) {
    clear(root);
    root.removeAttribute('aria-busy');
    root.append(el('h1', { text: 'My tickets' }), el('p', { class: 'form-error', role: 'alert', text: message }));
  }

  const message = el('p', { class: 'form-error', role: 'alert' });
  let stoppers = []; // running countdown timers, stopped whenever the page is redrawn

  // ---------- a booking, with a confirm step before cancelling ----------
  function bookingCard(booking) {
    const confirmBox = el('div', { class: 'confirm-panel', hidden: true });

    async function askToCancel(e) {
      const button = e.currentTarget; // save it NOW: after an await, e.currentTarget is null
      button.disabled = true;
      message.textContent = '';
      try {
        const quote = await previewCancel(booking.reference);
        clear(confirmBox);
        confirmBox.append(
          el('p', { text: describeCancel(booking.status, quote) }),
          el('div', { class: 'actions' }, [
            el('button', {
              type: 'button', class: 'button primary', text: 'Yes, cancel this booking',
              onclick: async (ev) => {
                const yes = ev.currentTarget;
                yes.disabled = true;
                try {
                  await cancelBooking(booking.reference);
                  await load();
                } catch (err) {
                  message.textContent = messageFor(err);
                  yes.disabled = false;
                }
              },
            }),
            el('button', { type: 'button', class: 'button', text: 'Keep my booking', onclick: () => { confirmBox.hidden = true; button.disabled = false; } }),
          ]),
        );
        confirmBox.hidden = false;
      } catch (err) {
        message.textContent = messageFor(err); // for example: the event has already started
        button.disabled = false;
      }
    }

    // A paid ticket shows its QR code. The code holds only a booking reference and a signature:
    // no name and no email. (The text version is there for people who cannot scan.)
    let ticket = null;
    if (booking.status === 'paid' && booking.ticketCode) {
      const canvas = el('canvas', { class: 'qr', role: 'img', 'aria-label': `Ticket QR code for booking ${booking.reference}` });
      drawQr(canvas, booking.ticketCode);
      const copyStatus = el('span', { class: 'meta', role: 'status' });
      ticket = el('div', { class: 'ticket' }, [
        canvas,
        el('p', { class: 'meta', text: 'Show this QR code at the door. It works once.' }),
        el('details', {}, [
          el('summary', { text: 'Show the code as text' }),
          el('code', { class: 'ticket-code', text: booking.ticketCode }),
          el('button', {
            type: 'button', class: 'button', text: 'Copy code',
            onclick: async () => {
              try { await globalThis.navigator.clipboard.writeText(booking.ticketCode); copyStatus.textContent = ' Copied.'; } catch { copyStatus.textContent = ' Select the text and copy it yourself.'; }
            },
          }),
          copyStatus,
        ]),
      ]);
    }

    const cancellable = booking.status === 'pending' || booking.status === 'paid';
    return el('li', { class: `booking-card status-${booking.status}` }, [
      el('h2', {}, [el('a', { href: `/event.html?id=${encodeURIComponent(booking.eventId)}`, text: booking.eventTitle ?? 'Event' })]),
      el('p', { class: 'meta', text: booking.eventStartsAt ? formatDate(booking.eventStartsAt) : '' }),
      el('p', { text: `${booking.quantity} × ${booking.tierName ?? 'ticket'} · ${formatPrice(booking.totalCents)}` }),
      el('p', {}, ['Booking reference: ', el('strong', { text: booking.reference })]),
      el('span', { class: `badge status-${booking.status}`, text: STATUS_TEXT[booking.status] ?? booking.status }),
      booking.status === 'refunded' ? el('p', { text: `Refunded ${formatPrice(booking.refundCents)}` }) : null,
      booking.status === 'checked_in' && booking.checkedInAt ? el('p', { text: `Checked in at ${formatDate(booking.checkedInAt)}` }) : null,
      ticket,
      booking.status === 'cancelled' && booking.cancelReason === 'expired' ? el('p', { text: 'The time to pay ran out, so the seats were released.' }) : null,
      booking.status === 'pending' && booking.expiresAt ? el('p', { text: `Pay before ${formatDate(booking.expiresAt)} or the seats are released.` }) : null,
      cancellable ? el('div', { class: 'actions' }, [
        booking.status === 'pending'
          ? el('a', { class: 'button primary', href: `/event.html?id=${encodeURIComponent(booking.eventId)}&resume=${encodeURIComponent(booking.reference)}`, text: 'Continue to payment' })
          : null,
        el('button', { type: 'button', class: 'button', text: 'Cancel booking', onclick: askToCancel }),
      ]) : null,
      confirmBox,
    ]);
  }

  // ---------- a waitlist place or offer ----------
  function waitlistCard(entry) {
    const title = el('h3', { text: entry.eventTitle ?? 'Event' });
    const people = `${entry.quantity} × ${entry.tierName ?? 'ticket'}`;
    const failure = el('p', { class: 'form-error', role: 'alert' });

    async function run(action, e) {
      const button = e.currentTarget; // save it NOW (it is null after an await)
      button.disabled = true;
      failure.textContent = '';
      try {
        await action();
      } catch (err) {
        failure.textContent = messageFor(err);
        button.disabled = false;
      }
    }

    if (entry.status === 'offered') {
      const clock = el('p', { class: 'countdown', role: 'timer' });
      stoppers.push(startCountdown({ node: clock, expiresAtMs: Date.parse(entry.offerExpiresAt), label: 'Offer ends in', onExpire: () => load() }));
      return el('li', { class: 'offer-card' }, [
        title,
        el('p', { text: `Good news! ${people} are being held for you.` }),
        clock,
        el('div', { class: 'actions' }, [
          el('button', {
            type: 'button', class: 'button primary', text: 'Accept the seats',
            onclick: (e) => run(async () => { const booking = await acceptOffer(entry.id); go(`/event.html?id=${encodeURIComponent(entry.eventId)}&resume=${encodeURIComponent(booking.reference)}`); }, e),
          }),
          el('button', { type: 'button', class: 'button', text: 'No thanks', onclick: (e) => run(async () => { await leaveWaitlist(entry.id); await load(); }, e) }),
        ]),
        failure,
      ]);
    }
    if (entry.status === 'expired') {
      return el('li', { class: 'booking-card status-cancelled' }, [title, el('p', { text: `Your offer for ${people} expired, so the seats went to the next person.` })]);
    }
    return el('li', { class: 'booking-card' }, [
      title,
      el('p', { text: `You are number ${entry.position} in line for ${people}.` }),
      el('div', { class: 'actions' }, [el('button', { type: 'button', class: 'button', text: 'Leave the waitlist', onclick: (e) => run(async () => { await leaveWaitlist(entry.id); await load(); }, e) })]),
      failure,
    ]);
  }

  async function load() {
    stoppers.forEach((stop) => stop());
    stoppers = [];
    root.setAttribute('aria-busy', 'true');
    clear(root);
    root.append(el('h1', { text: 'My tickets' }), message);
    try {
      const [{ bookings }, { entries }] = await Promise.all([listMyBookings(), listMyWaitlist()]);
      message.textContent = '';
      root.append(bookings.length === 0
        ? el('p', {}, ['You have no bookings yet. ', el('a', { href: '/index.html', text: 'Browse events' }), '.'])
        : el('ul', { class: 'booking-list' }, bookings.map(bookingCard)));
      if (entries.length > 0) {
        root.append(el('h2', { text: 'My waitlist' }), el('ul', { class: 'booking-list' }, entries.map(waitlistCard)));
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return redirect(); // the session ended
      message.textContent = messageFor(err);
    } finally {
      root.removeAttribute('aria-busy');
    }
    return undefined;
  }

  await load();
  return undefined;
}
