import { listEvents, ApiError } from '../api.js';
import { el, clear } from '../ui.js';
import { formatPrice, formatDate } from '../format.js';

// The browse page: search, filter, sort, and a list of event cards.
export async function initHome(doc = document) {
  const form = doc.querySelector('#filters');
  const list = doc.querySelector('#results');
  const count = doc.querySelector('#result-count');
  const resultsError = doc.querySelector('#results-error');
  const priceError = doc.querySelector('#maxPrice-error');

  // Turn the form into the criteria object the API expects.
  // Returns null (and shows a message) if the maximum price is not a whole number.
  function readCriteria() {
    const f = form.elements;
    const criteria = { sort: f.sort.value };
    if (f.q.value.trim()) criteria.q = f.q.value.trim();
    if (f.city.value) criteria.city = f.city.value;
    if (f.from.value) criteria.from = f.from.value;
    if (f.to.value) criteria.to = f.to.value;
    if (f.onlyAvailable.checked) criteria.onlyAvailable = true;

    priceError.textContent = '';
    f.maxPrice.removeAttribute('aria-invalid');
    const rawPrice = f.maxPrice.value.trim();
    if (rawPrice !== '') {
      const naira = Number(rawPrice);
      if (!Number.isInteger(naira) || naira < 0) {
        priceError.textContent = 'Enter a whole number of naira, like 5000.';
        f.maxPrice.setAttribute('aria-invalid', 'true');
        return null;
      }
      criteria.maxPriceCents = naira * 100; // the API works in whole cents (kobo)
    }
    return criteria;
  }

  // One card per event. A link goes to the event page; all text goes in with textContent.
  function renderCard(event) {
    const soldOut = event.seatsLeft <= 0;
    return el('li', { class: `event-card${soldOut ? ' is-sold-out' : ''}` }, [
      el('h2', {}, [el('a', { href: `/event.html?id=${encodeURIComponent(event.id)}`, text: event.title })]),
      el('p', { class: 'meta', text: `${event.venue}, ${event.city}` }),
      el('p', { class: 'meta', text: formatDate(event.startsAt) }),
      el('p', { class: 'price', text: event.cheapestPriceCents === null ? 'No tickets yet' : `From ${formatPrice(event.cheapestPriceCents)}` }),
      soldOut
        ? el('span', { class: 'badge sold-out', text: 'Sold out' })
        : el('span', { class: 'badge', text: `${event.seatsLeft} seat${event.seatsLeft === 1 ? '' : 's'} left` }),
    ]);
  }

  async function search() {
    const criteria = readCriteria();
    if (!criteria) return; // invalid input: the message is already shown
    resultsError.textContent = '';
    list.setAttribute('aria-busy', 'true');
    try {
      const { events } = await listEvents(criteria);
      clear(list);
      list.append(...events.map(renderCard));
      count.textContent = events.length === 0
        ? 'No events match your search. Try changing or clearing the filters.'
        : `${events.length} event${events.length === 1 ? '' : 's'} found`;
    } catch (err) {
      clear(list);
      count.textContent = '';
      resultsError.textContent = err instanceof ApiError ? err.message : 'Could not load events. Please try again.';
    } finally {
      list.removeAttribute('aria-busy');
    }
  }

  // Fill the city menu from the data (once), then show the first results.
  const { events: all } = await listEvents({});
  const cities = [...new Set(all.map((e) => e.city))].sort((a, b) => a.localeCompare(b));
  form.elements.city.append(...cities.map((city) => el('option', { value: city, text: city })));

  form.addEventListener('submit', (e) => { e.preventDefault(); search(); });
  // Changing a menu or the checkbox searches straight away.
  for (const name of ['city', 'sort', 'onlyAvailable']) form.elements[name].addEventListener('change', search);
  // "Clear" resets the controls first, then searches again.
  form.addEventListener('reset', () => setTimeout(search, 0));

  await search();
}
