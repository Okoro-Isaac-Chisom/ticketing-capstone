// The maintenance job: the two kinds of clean-up that happen when time passes.
//   1. Unpaid bookings older than the hold time are cancelled and their seats released.
//   2. Waitlist offers nobody accepted in time are closed and passed to the next person.
// Freed seats are offered on to the waitlist as part of each step.
//
// The job is a plain function, so tests call it directly (with a fake clock). The server
// runs it on a timer with startMaintenance().
export function createMaintenance({ bookingService, seatService, logger = console }) {
  let running = false;

  async function runOnce() {
    const expiredBookings = await bookingService.expireDueBookings();
    const expiredOffers = await seatService.expireDueOffers();
    return { expiredBookings, expiredOffers };
  }

  // Every `everyMs` milliseconds. A run that is still going is never started twice.
  function start(everyMs = 30_000) {
    const timer = setInterval(async () => {
      if (running) return;
      running = true;
      try {
        await runOnce();
      } catch (err) {
        logger.error('maintenance job failed:', err); // never crash the server because of the job
      } finally {
        running = false;
      }
    }, everyMs);
    timer.unref(); // the timer alone must not keep the process alive
    return () => clearInterval(timer);
  }

  return { runOnce, start };
}
