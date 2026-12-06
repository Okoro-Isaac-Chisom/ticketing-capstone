import { createAuthService } from './authService.js';
import { createEventService } from './eventService.js';
import { createBookingService } from './bookingService.js';
import { createSeatService } from './seatService.js';
import { createWaitlistService } from './waitlistService.js';
import { createCheckinService } from './checkinService.js';
import { createStaffService } from './staffService.js';
import { signTicket } from '../lib/ticketToken.js';
import { createMaintenance } from '../jobs/maintenance.js';
import { systemClock } from '../lib/clock.js';
import { createMockPaymentGateway } from '../lib/mockPaymentGateway.js';

export const DEFAULT_HOLD_SECONDS = 600;   // 10 minutes to pay for a booking
export const DEFAULT_OFFER_SECONDS = 900;  // 15 minutes to accept a waitlist offer

// Builds every service from the same few ingredients (repository, gateway, clock, secrets).
export function createServices({
  repo,
  tokenSecret,
  ticketSecret = tokenSecret.split('').reverse().join('') + '-ticket', // tests only: real runs pass a separate secret
  gateway = createMockPaymentGateway(),
  clock = systemClock,
  holdSeconds = DEFAULT_HOLD_SECONDS,
  offerSeconds = DEFAULT_OFFER_SECONDS,
  logger = console,
}) {
  const authService = createAuthService({ repo, tokenSecret, now: () => clock.now() });
  const eventService = createEventService({ repo });
  const seatService = createSeatService({ repo, clock, offerSeconds });
  // A ticket's code is signed from the booking's reference and creation time (so it stays the same every time).
  const issueTicket = (booking) => signTicket({ reference: booking.reference, issuedAt: Date.parse(booking.createdAt) }, { secret: ticketSecret });
  const bookingService = createBookingService({ repo, gateway, clock, seatService, holdSeconds, issueTicket });
  const waitlistService = createWaitlistService({ repo, clock, seatService, holdSeconds });
  const checkinService = createCheckinService({ repo, clock, ticketSecret });
  const staffService = createStaffService({ repo, clock });
  const maintenance = createMaintenance({ bookingService, seatService, logger });
  return { authService, eventService, seatService, bookingService, waitlistService, checkinService, staffService, maintenance };
}
