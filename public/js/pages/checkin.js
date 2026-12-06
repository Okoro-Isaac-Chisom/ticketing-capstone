import { listStaffEvents, checkin, ApiError } from '../api.js';
import { getSession, redirectToLogin } from '../session.js';
import { el, clear } from '../ui.js';
import { formatDate } from '../format.js';

// The door: staff pick their event, then scan or paste a ticket code. The SERVER decides every
// answer; this page only shows it in big, clear words (never colour alone).
export async function initCheckin({ doc = document, redirect = redirectToLogin } = {}) {
  const user = getSession()?.user;
  if (!user) return redirect();

  const root = doc.querySelector('#app');
  const statusLine = doc.querySelector('#status-line');
  const form = doc.querySelector('#checkin-form');
  const result = doc.querySelector('#result');
  const eventSelect = doc.querySelector('#event');
  const codeField = doc.querySelector('#code');

  if (user.role !== 'staff') {
    statusLine.textContent = 'This page is for staff accounts. Log in with a staff account to check tickets in.';
    root.removeAttribute('aria-busy');
    return undefined;
  }

  // One big card per scan: a clear word first, then the details.
  function showResult(kind, headline, lines = []) {
    clear(result);
    result.append(el('section', { class: `result-card ${kind}` }, [el('h2', { text: headline }), ...lines.map((line) => el('p', { text: line }))]));
  }

  // Turn the server's answer into words a person at a busy door can read at a glance.
  function describe(err) {
    if (!(err instanceof ApiError)) return ['SOMETHING WENT WRONG', ['Please try again.']];
    switch (err.code) {
      case 'ALREADY_CHECKED_IN': return ['ALREADY USED', [err.details?.checkedInAt ? `First used at ${formatDate(err.details.checkedInAt)}.` : err.message]];
      case 'INVALID_TICKET': return ['INVALID TICKET', ['This code is not genuine.']];
      case 'WRONG_EVENT': return ['WRONG EVENT', ['This ticket is for a different event.']];
      case 'TICKET_CANCELLED': return ['CANCELLED', ['This booking was cancelled or refunded.']];
      case 'TICKET_NOT_PAID': return ['NOT PAID', ['This booking has not been paid.']];
      case 'FORBIDDEN': return ['NOT ALLOWED', ['You are not assigned to this event.']];
      case 'RATE_LIMITED': return ['SLOW DOWN', [err.message]];
      case 'UNAUTHENTICATED': return ['LOGGED OUT', ['Please log in again.']];
      default: return ['NOT ADMITTED', [err.message]];
    }
  }

  async function submit() {
    const code = codeField.value.trim();
    if (!eventSelect.value) return showResult('bad', 'CHOOSE AN EVENT', ['Pick the event you are working first.']);
    if (code === '') return showResult('bad', 'NO CODE', ['Paste or scan a ticket code first.']);
    try {
      const admitted = await checkin({ eventId: eventSelect.value, code });
      showResult('ok', 'ADMITTED', [
        `${admitted.attendeeName ?? 'Guest'} · ${admitted.quantity} × ${admitted.tierName ?? 'ticket'}`,
        `Booking ${admitted.reference}`,
      ]);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return redirect();
      const [headline, lines] = describe(err);
      showResult('bad', headline, lines);
    }
    codeField.value = ''; // ready for the next person
    codeField.focus();
    return undefined;
  }

  form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });

  // ----- optional: scan with the camera, where the browser can read QR codes itself -----
  // (Not covered by the automated tests: it needs a real camera. Pasting always works.)
  const scanButton = doc.querySelector('#scan');
  const stopButton = doc.querySelector('#stop-scan');
  const video = doc.querySelector('#preview');
  if (globalThis.BarcodeDetector && globalThis.navigator?.mediaDevices?.getUserMedia) {
    let stream = null;
    let timer = null;
    const stopCamera = () => {
      clearInterval(timer);
      stream?.getTracks().forEach((track) => track.stop());
      stream = null;
      video.hidden = true;
      stopButton.hidden = true;
      scanButton.hidden = false;
    };
    scanButton.hidden = false;
    scanButton.addEventListener('click', async () => {
      try {
        const detector = new globalThis.BarcodeDetector({ formats: ['qr_code'] });
        stream = await globalThis.navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        video.srcObject = stream;
        await video.play();
        video.hidden = false;
        scanButton.hidden = true;
        stopButton.hidden = false;
        timer = setInterval(async () => {
          const found = await detector.detect(video).catch(() => []);
          if (found.length > 0) {
            codeField.value = found[0].rawValue;
            stopCamera();
            submit();
          }
        }, 300);
      } catch {
        showResult('bad', 'CAMERA UNAVAILABLE', ['Allow camera access, or paste the code instead.']);
        stopCamera();
      }
    });
    stopButton.addEventListener('click', stopCamera);
  }

  try {
    const { events } = await listStaffEvents();
    if (events.length === 0) {
      statusLine.textContent = 'You are not assigned to any events yet. Ask the organizer to assign your account.';
    } else {
      eventSelect.append(...events.map((e) => el('option', { value: e.id, text: `${e.title} (${formatDate(e.startsAt)})` })));
      statusLine.textContent = `Signed in as ${user.name}. Choose the event, then scan or paste each ticket.`;
      form.hidden = false;
    }
  } catch (err) {
    if (err instanceof ApiError && err.code === 'UNAUTHENTICATED') return redirect();
    statusLine.textContent = err instanceof ApiError ? err.message : 'Could not load your events.';
  } finally {
    root.removeAttribute('aria-busy');
  }
  return undefined;
}
