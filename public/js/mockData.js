// Fake data for Build 6. Prices are whole cents (kobo): 250000 = ₦2,500.
// Each call returns a FRESH copy, so tests and page reloads start from the same state.
export function createMockData() {
  const tier = (id, name, priceCents, capacity, sold = 0) => ({ id, name, priceCents, capacity, sold });
  const event = (id, title, city, venue, startsAt, tiers) =>
    ({ id, title, city, venue, startsAt, status: 'PUBLISHED', tiers });

  return {
    events: [
      event('ev-lagos-tech', 'Lagos Tech Meetup', 'Lagos', 'Landmark Centre', '2027-03-20T17:00:00Z', [
        tier('t-lagos-gen', 'General', 500000, 100, 40),
        tier('t-lagos-vip', 'VIP', 1500000, 20, 20), // sold out tier
      ]),
      event('ev-abuja-jazz', 'Abuja Jazz Night', 'Abuja', 'Transcorp Hilton', '2027-03-27T18:00:00Z', [
        tier('t-jazz-gen', 'General', 300000, 150, 120),
      ]),
      event('ev-ph-food', 'Port Harcourt Food Fest', 'Port Harcourt', 'Pleasure Park', '2027-04-10T11:00:00Z', [
        tier('t-food-entry', 'Entry', 100000, 500, 480),
        tier('t-food-family', 'Family pack (4)', 350000, 50, 10),
      ]),
      event('ev-ibadan-expo', 'Ibadan Startup Expo', 'Ibadan', 'Cocoa House', '2027-04-18T08:00:00Z', [
        tier('t-expo-visitor', 'Visitor', 0, 300, 150), // free tier
        tier('t-expo-exhibitor', 'Exhibitor', 2500000, 30, 12),
      ]),
      event('ev-lagos-comedy', 'Lagos Comedy Night', 'Lagos', 'Muson Centre', '2027-03-20T17:00:00Z', [
        tier('t-comedy-gen', 'General', 500000, 200, 60),
      ]),
      event('ev-enugu-fest', 'Enugu Culture Festival', 'Enugu', 'Okpara Square', '2027-05-02T10:00:00Z', [
        tier('t-enugu-gen', 'General', 200000, 400, 100),
      ]),
      event('ev-abuja-sold', 'Abuja Gala Dinner', 'Abuja', 'Sheraton Hotel', '2027-02-14T19:00:00Z', [
        tier('t-gala-table', 'Table for 2', 4500000, 10, 10), // the whole event is sold out
      ]),
      event('ev-last-seat', 'Last Seat Lounge', 'Lagos', 'Radisson Blu', '2027-06-01T19:00:00Z', [
        tier('t-last-gen', 'General', 800000, 5, 4), // only 1 seat left
      ]),
    ],
    bookings: new Map(), // reference -> booking
  };
}
