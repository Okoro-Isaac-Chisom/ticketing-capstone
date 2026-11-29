import { getEvent, createBooking, pay, cancelBooking, ApiError } from '../api.js';
import { el, clear } from '../ui.js';
import { getSession, redirectToLogin } from '../session.js';
import { formatPrice, formatDate, checkQuantity, secondsLeft, formatCountdown, MAX_TICKETS } from '../format.js';

// Counts down to `expiresAtMs`, writing "Seats held for 09:41" into `node` every second.
// `now` and the timer functions are parameters so a test can fake time.
export function startCountdown({ node, expiresAtMs, onExpire, now = Date.now, setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  let timer = null;
  const stop = () => clearIntervalFn(timer);
  const tick = () => {
    const left = secondsLeft(expiresAtMs, now());
    node.textContent = `Seats held for ${formatCountdown(left)}`;
    node.classList.toggle('warn', left <= 60); // turns red in the last minute
    if (left <= 0) {
      stop();
      onExpire();
    }
  };
  timer = setIntervalFn(tick, 1000);
  tick();
  return stop;
}

const messageFor = (err) => (err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');

// The event page: tickets, then checkout, then confirmation.
export async function initEvent({ root = document.querySelector('#app'), search = globalThis.location?.search ?? '' } = {}) {
  const eventId = new URLSearchParams(search).get('id');
  if (!eventId) return showProblem(root, 'No event was chosen.');
  try {
    render(root, eventId, await getEvent(eventId));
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

function render(root, eventId, initial) {
  let data = initial;
  let stopCountdown = () => {};

  const pageMessage = el('p', { class: 'form-error', role: 'alert' }); // errors for the whole page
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
    const input = el('input', {
      id: inputId, name: 'quantity', type: 'number', min: 1, step: 1, inputmode: 'numeric',
      max: soldOut ? undefined : Math.min(MAX_TICKETS, tier.seatsLeft),
      value: soldOut ? undefined : '1', disabled: soldOut, 'aria-describedby': errorId,
    });
    const button = el('button', { type: 'submit', class: 'button primary', disabled: soldOut, text: soldOut ? 'Sold out' : 'Reserve tickets' });

    return el('form', {
      class: `tier${soldOut ? ' is-sold-out' : ''}`,
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        const check = checkQuantity(input.value, tier.seatsLeft);
        if (!check.ok) {
          error.textContent = check.message;
          input.setAttribute('aria-invalid', 'true');
          input.focus();
          return;
        }
        error.textContent = '';
        input.removeAttribute('aria-invalid');
        await reserve(tier, check.quantity, button);
      },
    }, [
      el('div', { class: 'tier-info' }, [
        el('h3', { text: tier.name }),
        el('p', { class: 'price', text: formatPrice(tier.priceCents) }),
        soldOut
          ? el('span', { class: 'badge sold-out', text: 'Sold out' })
          : el('span', { class: `badge${tier.seatsLeft <= 5 ? ' low' : ''}`, text: `${tier.seatsLeft} left` }),
      ]),
      el('div', { class: 'field' }, [el('label', { for: inputId, text: `Number of ${tier.name} tickets` }), input, error]),
      button,
    ]);
  }

  async function reserve(tier, quantity, button) {
    pageMessage.textContent = '';
    if (!getSession()) return redirectToLogin(); // booking needs an account; we come back here afterwards
    button.disabled = true;
    button.textContent = 'Reserving...';
    try {
      const booking = await createBooking({ eventId, tierId: tier.id, quantity });
      showCheckout(booking, tier);
    } catch (err) {
      pageMessage.textContent = messageFor(err);
      await refresh(); // someone may have taken the seats: show the real numbers
    }
    return undefined;
  }

  async function refresh() {
    try {
      data = await getEvent(eventId);
    } catch (err) {
      pageMessage.textContent = messageFor(err);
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
