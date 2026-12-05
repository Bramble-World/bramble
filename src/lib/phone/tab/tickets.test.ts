import { describe, expect, it } from 'vitest';
import {
  eventDay,
  isTicket,
  planForTicket,
  ticketFit,
  type Ticket,
  type TicketPlan,
} from './tickets';

/** Friday 4 December 2026, 15:00 in New York. */
const AT = new Date('2026-12-04T20:00:00Z');
const NY = 'America/New_York';

const ticket = (over: Partial<Ticket> = {}): Ticket => ({
  merchant: 'the paper moons',
  what: '2 tickets · ferry hall',
  eventLabel: 'tue, dec 15, 8 pm',
  turnId: 't-ticket',
  writtenAt: AT,
  ...over,
});
const plan = (over: Partial<TicketPlan> = {}): TicketPlan => ({
  id: 'p1',
  title: 'gig with maya',
  place: null,
  date: '2026-12-15',
  timeZone: NY,
  turnId: 't-earlier',
  ...over,
});

describe('a ticket', () => {
  it('is a purchase that says what it is for or when', () => {
    expect(isTicket({ kind: 'purchase', what: '2 tickets', eventLabel: null })).toBe(true);
    expect(isTicket({ kind: 'purchase', what: null, eventLabel: 'sat 9 pm' })).toBe(true);
    expect(isTicket({ kind: 'purchase', what: null, eventLabel: null })).toBe(false);
    expect(isTicket({ kind: 'sent', what: '2 tickets', eventLabel: null })).toBe(false);
  });
});

describe('the day an event label says', () => {
  it('reads dates, nearby days and weekdays', () => {
    expect(eventDay('tue, dec 15, 8 pm')).toMatchObject({ day: 'date', month: 12, dayOfMonth: 15 });
    expect(eventDay('December 3rd')).toMatchObject({ day: 'date', month: 12, dayOfMonth: 3 });
    expect(eventDay('12/15 · doors 7')).toMatchObject({ day: 'date', month: 12, dayOfMonth: 15 });
    expect(eventDay('tonight, 9 pm')).toMatchObject({ day: 'today' });
    expect(eventDay('tomorrow')).toMatchObject({ day: 'tomorrow' });
    expect(eventDay('sat 9 pm')).toMatchObject({ day: 'weekday', weekday: 'saturday' });
  });

  it('never reads a word that only starts like a day', () => {
    expect(eventDay('sunset hike, sat')).toMatchObject({ day: 'weekday', weekday: 'saturday' });
    expect(eventDay('the wedding')).toBeNull();
    expect(eventDay('marathon 5k')).toBeNull();
    expect(eventDay('thurs 7 pm')).toMatchObject({ weekday: 'thursday' });
  });

  it('is nothing without a day', () => {
    expect(eventDay(null)).toBeNull();
    expect(eventDay('8 pm')).toBeNull();
  });
});

describe('the plan a ticket is for', () => {
  it('is the plan on its day', () => {
    expect(planForTicket(ticket(), [plan()])).toBe('p1');
  });

  it('is never a plan on another day, whatever else ties them', () => {
    const elsewhere = plan({ date: '2026-12-16', title: 'paper moons at ferry hall' });
    expect(ticketFit(ticket(), elsewhere)).toBeNull();
    expect(planForTicket(ticket({ turnId: 't-earlier' }), [elsewhere])).toBeNull();
  });

  it('is the plan the decision on its beat made, when the label says no day', () => {
    const together = plan({ turnId: 't-ticket', title: 'see the band' });
    expect(planForTicket(ticket({ eventLabel: null }), [together])).toBe('p1');
  });

  it('is a plan naming the same thing, when the label says no day', () => {
    const named = plan({ title: 'paper moons!!' });
    expect(planForTicket(ticket({ eventLabel: null }), [named])).toBe('p1');
  });

  it('is nothing when nothing ties them', () => {
    expect(planForTicket(ticket({ eventLabel: null }), [plan()])).toBeNull();
    expect(planForTicket(ticket(), [])).toBeNull();
  });

  it('is the closer of two, and nothing between two as close', () => {
    const sameDay = plan({ id: 'p1' });
    const sameDayNamed = plan({ id: 'p2', title: 'ferry hall' });
    expect(planForTicket(ticket(), [sameDay, sameDayNamed])).toBe('p2');
    expect(planForTicket(ticket(), [sameDay, plan({ id: 'p3' })])).toBeNull();
  });

  it('links "tonight" to the plan its beat made, answered after midnight', () => {
    // Written at 23:50 in New York; the decision, answered at 00:10, dated the plan the next day.
    const late = ticket({ eventLabel: 'tonight', writtenAt: new Date('2026-12-05T04:50:00Z') });
    const made = plan({ date: '2026-12-05', turnId: 't-ticket', title: 'see the band' });
    expect(planForTicket(late, [made])).toBe('p1');
    // Any other plan on another day is still ruled out.
    expect(ticketFit(late, plan({ date: '2026-12-05' }))).toBeNull();
  });

  it('never links a date it cannot place', () => {
    // The 31st of November isn't a day.
    expect(ticketFit(ticket({ eventLabel: 'nov 31' }), plan({ turnId: 't-ticket' }))).toBeNull();
  });

  it('matches a weekday by its weekday, today included', () => {
    // 4 December 2026 is a Friday.
    expect(planForTicket(ticket({ eventLabel: 'fri 9 pm' }), [plan({ date: '2026-12-04' })])).toBe(
      'p1'
    );
    expect(ticketFit(ticket({ eventLabel: 'sat' }), plan({ date: '2026-12-04' }))).toBeNull();
  });
});
