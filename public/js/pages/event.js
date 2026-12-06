import { getEvent, createBooking, pay, cancelBooking, getBooking, joinWaitlist, ApiError } from '../api.js';
import { startCountdown } from '../countdown.js';
import { el, clear } from '../ui.js';
import { getSession, redirectToLogin } from '../session.js';
import { formatPrice, formatDate, checkQuantity, MAX_TICKETS } from '../format.js';

export { startCountdown };

const messageFor = (err) => (err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');

// The event page: tickets, then checkout, then confirmation.
export async function initEvent({ root = document.querySelector('#app'), search = globalThis.location?.search ?? '' } = {}) {
  const params = new URLSearchParams(search);
  const eventId = params.get('id');
  if (!eventId) return showProblem(root, 'No event was chosen.');
  try {
    render(root, eventId, await getEvent(eventId), params.get('resume')); // ?resume=REF continues paying for a booking
  } catch (err) {
    showProblem(root, err instanceof ApiError && err.code === 'NOT_FOUND' ? 'We could not find that event.' : messageFor(err));
  } finally {
    root.removeAttribute('aria-busy');
  }
}

function showProblem(root, message) {
  clear(root);
  root.append(
    el('h1', { text: 'Event not available' }),
    el('p', { class: 'form-error', role: 'alert', text: message }),
    el('p', {}, [el('a', { href: '/index.html', text: '← Back to all events' })]),
  );
}

function render(root, eventId, initial, resumeReference) {
  let data = initial;
  let stopCountdown = () => {};

  const pageMessage = el('p', { class: 'form-error', role: 'alert' }); // errors (or a notice) for the whole page
  // Show a message in the right style: an error (red, announced at once) or a notice (green, polite).
  function showMessage(text, kind = 'error') {
    pageMessage.className = kind === 'error' ? 'form-error' : 'notice';
    pageMessage.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    pageMessage.textContent = text;
  }
  const ticketsSection = el('section', { 'aria-labelledby': 'tickets-heading' });
  const checkoutSection = el('section', { 'aria-labelledby': 'checkout-heading', hidden: true });

  clear(root);
  root.append(
    el('p', {}, [el('a', { href: '/index.html', text: '← All events' })]),
    el('h1', { text: data.event.title }),
    el('p', { class: 'meta', text: `${data.event.venue}, ${data.event.city}` }),
    el('p', { class: 'meta', text: formatDate(data.event.startsAt) }),
    pageMessage, ticketsSection, checkoutSection,
  );
  drawTickets();
  if (resumeReference) resumeCheckout(resumeReference);

  // ---------- step 1: choose tickets ----------
  function drawTickets() {
    clear(ticketsSection);
    ticketsSection.append(el('h2', { id: 'tickets-heading', text: 'Tickets' }), ...data.tiers.map(tierForm));
  }

  function tierForm(tier) {
    const soldOut = tier.seatsLeft <= 0;
    const inputId = `qty-${tier.id}`;
    const errorId = `qty-error-${tier.id}`;
    const error = el('p', { id: errorId, class: 'field-error', role: 'alert' });
    // A person can never pick more than 10 or more than the seats left.
    // A sold-out tier cannot be booked, but a person can join its WAITLIST (for 1 to 10 tickets).
    const input = el('input', {
      id: inputId, name: 'quantity', type: 'number', min: 1, step: 1, inputmode: 'numeric',
      max: soldOut ? MAX_TICKETS : Math.min(MAX_TICKETS, tier.seatsLeft),
      value: '1', 'aria-describedby': errorId,
    });
    const button = el('button', { type: 'submit', class: soldOut ? 'button' : 'button primary', text: soldOut ? 'Join waitlist' : 'Reserve tickets' });

    return el('form', {
      class: `tier${soldOut ? ' is-sold-out' : ''}`,
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        const check = checkQuantity(input.value, soldOut ? MAX_TICKETS : tier.seatsLeft);
        if (!check.ok) {
          error.textContent = check.message;
          input.setAttribute('aria-invalid', 'true');
          input.focus();
          return;
        }
        error.textContent = '';
        input.removeAttribute('aria-invalid');
        await (soldOut ? joinLine(tier, check.quantity, button) : reserve(tier, check.quantity, button));
      },
    }, [
      el('div', { class: 'tier-info' }, [
        el('h3', { text: tier.name }),
        el('p', { class: 'price', text: formatPrice(tier.priceCents) }),
        soldOut
          ? el('span', { class: 'badge sold-out', text: 'Sold out' })
          : el('span', { class: `badge${tier.seatsLeft <= 5 ? ' low' : ''}`, text: `${tier.seatsLeft} left` }),
      ]),
      el('div', { class: 'field' }, [el('label', { for: inputId, text: soldOut ? `Number of ${tier.name} tickets you want` : `Number of ${tier.name} tickets` }), input, error]),
      button,
    ]);
  }

  async function reserve(tier, quantity, button) {
    showMessage('');
    if (!getSession()) return redirectToLogin(); // booking needs an account; we come back here afterwards
    button.disabled = true;
    button.textContent = 'Reserving...';
    try {
      const booking = await createBooking({ eventId, tierId: tier.id, quantity });
      showCheckout(booking, tier);
    } catch (err) {
      showMessage(messageFor(err));
      await refresh(); // someone may have taken the seats: show the real numbers
    }
    return undefined;
  }

  // Join the waitlist for a sold-out tier.
  async function joinLine(tier, quantity, button) {
    showMessage('');
    if (!getSession()) return redirectToLogin();
    button.disabled = true;
    try {
      const entry = await joinWaitlist({ tierId: tier.id, quantity });
      showMessage(`You are number ${entry.position} in line for ${tier.name}. If seats free up we will hold them for you: look under "My tickets" for your offer.`, 'notice');
    } catch (err) {
      showMessage(messageFor(err)); // for example: ALREADY_ON_WAITLIST
    } finally {
      button.disabled = false;
    }
    return undefined;
  }

  // Continue paying for a booking that already exists (for example one made by accepting a waitlist offer).
  async function resumeCheckout(reference) {
    try {
      const booking = await getBooking(reference);
      const tier = data.tiers.find((t) => t.id === booking.tierId);
      if (booking.status !== 'pending' || !tier || booking.eventId !== eventId) {
        showMessage(booking.status === 'paid' ? 'That booking is already paid.' : 'That booking can no longer be paid for.');
        return;
      }
      showCheckout(booking, tier);
    } catch (err) {
      showMessage(messageFor(err));
    }
  }

  async function refresh() {
    try {
      data = await getEvent(eventId);
    } catch (err) {
      showMessage(messageFor(err));
    }
    drawTickets();
    ticketsSection.hidden = false;
    checkoutSection.hidden = true;
  }

  // ---------- step 2: checkout with a countdown ----------
  function showCheckout(booking, tier) {
    ticketsSection.hidden = true;
    checkoutSection.hidden = false;
    clear(checkoutSection);

    const heading = el('h2', { id: 'checkout-heading', tabindex: '-1', text: 'Checkout' });
    const countdown = el('p', { class: 'countdown', role: 'timer' });
    const payError = el('p', { class: 'form-error', role: 'alert' });
    const payButton = el('button', { type: 'submit', class: 'button primary', text: `Pay ${formatPrice(booking.totalCents)}` });
    const cancelButton = el('button', { type: 'button', class: 'button', text: 'Cancel and choose again' });

    // A mock card is chosen from a list. We NEVER ask for a card number.
    const payForm = el('form', { class: 'pay-form' }, [
      el('fieldset', {}, [
        el('legend', { text: 'Mock card (no real money moves)' }),
        el('label', { class: 'choice' }, [el('input', { type: 'radio', name: 'mockCard', value: 'success', checked: true }), ' Test card that works']),
        el('label', { class: 'choice' }, [el('input', { type: 'radio', name: 'mockCard', value: 'declined' }), ' Test card that is declined']),
      ]),
      payError,
      el('div', { class: 'actions' }, [payButton, cancelButton]),
    ]);

    checkoutSection.append(
      heading,
      el('dl', { class: 'summary' }, [
        el('dt', { text: 'Booking reference' }), el('dd', { text: booking.reference }),
        el('dt', { text: 'Tickets' }), el('dd', { text: `${booking.quantity} × ${tier.name}` }),
        el('dt', { text: 'Total' }), el('dd', { text: formatPrice(booking.totalCents) }),
      ]),
      countdown,
      payForm,
    );
    heading.focus(); // move keyboard and screen-reader focus to the new step

    // The countdown needs a hold time from the server. The real server only sends one from
    // Build 8 (expiring bookings), so until then we show no countdown rather than a false one.
    if (booking.expiresAt) {
      stopCountdown = startCountdown({
        node: countdown,
        expiresAtMs: Date.parse(booking.expiresAt),
        onExpire: () => {
          payButton.disabled = true;
          payError.textContent = 'Your hold has expired and the seats were released. Please choose your tickets again.';
          cancelBooking(booking.reference).catch(() => {}); // the server may have released it already
          cancelButton.textContent = 'Choose tickets again';
        },
      });
    } else {
      countdown.hidden = true;
    }

    payForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      payError.textContent = '';
      payButton.disabled = true;
      payButton.textContent = 'Paying...';
      try {
        const paid = await pay({ reference: booking.reference, mockCard: payForm.elements.mockCard.value });
        stopCountdown();
        showConfirmation(paid, tier);
      } catch (err) {
        // A declined card is not the end: show why, and let the person try again.
        payError.textContent = err instanceof ApiError && err.code === 'PAYMENT_DECLINED'
          ? 'Your card was declined and no money was taken. Choose a card and try again.'
          : messageFor(err);
        payButton.disabled = false;
        payButton.textContent = `Pay ${formatPrice(booking.totalCents)}`;
      }
    });

    cancelButton.addEventListener('click', async () => {
      stopCountdown();
      try { await cancelBooking(booking.reference); } catch { /* already released: fine */ }
      await refresh();
    });
  }

  // ---------- step 3: confirmation ----------
  function showConfirmation(booking, tier) {
    clear(checkoutSection);
    const heading = el('h2', { id: 'checkout-heading', tabindex: '-1', text: 'Booking confirmed' });
    checkoutSection.append(
      heading,
      el('p', {}, ['Your booking reference is ', el('strong', { text: booking.reference }), '. Keep it safe.']),
      el('dl', { class: 'summary' }, [
        el('dt', { text: 'Event' }), el('dd', { text: data.event.title }),
        el('dt', { text: 'Tickets' }), el('dd', { text: `${booking.quantity} × ${tier.name}` }),
        el('dt', { text: 'Paid' }), el('dd', { text: formatPrice(booking.totalCents) }),
      ]),
      el('p', {}, [el('a', { href: '/tickets.html', text: 'View my tickets' }), ' · ', el('a', { href: '/index.html', text: 'Back to all events' })]),
    );
    heading.focus();
  }
}
