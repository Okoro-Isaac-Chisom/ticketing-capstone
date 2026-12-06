import { DomainError } from '../domain/errors.js';

// Which staff accounts work which event. Only the event's organizer decides.
export function createStaffService({ repo, clock }) {
  async function ownEvent(organizerId, eventId) {
    const event = await repo.getEvent(eventId);
    if (!event) throw new DomainError('NOT_FOUND', `Event ${eventId} not found`);
    if (event.organizerId !== organizerId) throw new DomainError('FORBIDDEN', 'Only the organizer of this event can do that');
    return event;
  }

  async function staffOf(eventId) {
    const ids = await repo.listStaffIdsForEvent(eventId);
    const users = await Promise.all(ids.map((id) => repo.getUserById(id)));
    return users.filter(Boolean).map((u) => ({ id: u.id, name: u.name, email: u.email }));
  }

  return {
    async assign(organizerId, eventId, { email } = {}) {
      await ownEvent(organizerId, eventId);
      if (typeof email !== 'string' || email.trim() === '') throw new DomainError('VALIDATION', 'Enter the staff member\'s email');
      const user = await repo.getUserByEmail(email.trim().toLowerCase());
      // Same answer for "no such account" and "not a staff account": nothing is revealed about other people.
      if (!user || user.role !== 'staff') throw new DomainError('NOT_FOUND', 'There is no staff account with that email. They must sign up as staff first');
      await repo.assignStaff(eventId, user.id, new Date(clock.now()).toISOString());
      return { staff: await staffOf(eventId) };
    },

    async list(organizerId, eventId) {
      await ownEvent(organizerId, eventId);
      return { staff: await staffOf(eventId) };
    },

    // The events a staff member may check in (for the check-in page's menu).
    async eventsFor(staffId) {
      const ids = await repo.listEventIdsForStaff(staffId);
      const events = await Promise.all(ids.map((id) => repo.getEvent(id)));
      return events.filter(Boolean).map((e) => ({ id: e.id, title: e.title, city: e.city, venue: e.venue, startsAt: e.startsAt }));
    },
  };
}
