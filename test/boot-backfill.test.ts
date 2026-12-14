import { describe, it, expect, afterEach } from '@jest/globals';
import { closeDb } from '../src/db/index.js';
import { backfillItemDerivations } from '../src/boot-backfill.js';
import { createItem, createTrip } from '../src/routes/trips.js';
import type { ItemRow } from '../src/types.js';
import { freshDb } from './helpers/db.js';

afterEach(() => closeDb());

type NewItem = Parameters<typeof createItem>[2];

function setup() {
  const { db, userId } = freshDb();
  const trip = createTrip(
    db,
    { name: 'Destination A', start_date: '2030-01-10', end_date: '2030-01-12' },
    userId,
  );
  const add = (body: Partial<NewItem>): ItemRow =>
    createItem(db, trip.id, { title: '', ...body } as NewItem, userId);
  const row = (id: number): ItemRow =>
    db.prepare<[number], ItemRow>('SELECT * FROM items WHERE id = ?').get(id)!;
  return { db, add, row };
}

describe('backfillItemDerivations', () => {
  it('keeps the stored start time of a time-owning item whose attributes carry none', () => {
    // An AI suggestion or a PDF import can set only the top-level time on a kind whose
    // form normally owns it (check-in, transit). createItem keeps that time.
    const { db, add, row } = setup();
    const checkin = add({ day_date: '2030-01-10', kind: 'checkin', start_time: '15:00' });
    const train = add({
      day_date: '2030-01-11',
      kind: 'transit',
      title: 'Train to Metropolis',
      start_time: '09:30',
      end_time: '11:00',
    });
    expect(checkin.start_time).toBe('15:00');
    expect(train.start_time).toBe('09:30');

    backfillItemDerivations(db);

    expect(row(checkin.id).start_time).toBe('15:00');
    expect(row(train.id).start_time).toBe('09:30');
    expect(row(train.id).end_time).toBe('11:00');
  });

  it('still lets the attributes win when they do carry a time', () => {
    const { db, add, row } = setup();
    const flight = add({
      day_date: '2030-01-10',
      kind: 'transit',
      start_time: '08:00',
      attributes: { departure_airport: 'JFK', arrival_airport: 'LHR', departure_time: '07:15' },
    });
    expect(flight.start_time).toBe('07:15');
    // Simulate a row written before the time attribute was derived.
    db.prepare('UPDATE items SET start_time = ? WHERE id = ?').run('08:00', flight.id);

    backfillItemDerivations(db);

    expect(row(flight.id).start_time).toBe('07:15');
  });

  it('is idempotent: a second pass changes nothing', () => {
    const { db, add } = setup();
    add({ day_date: '2030-01-10', kind: 'checkin', start_time: '15:00' });
    add({
      day_date: '2030-01-11',
      kind: 'transit',
      attributes: { departure_airport: 'JFK', arrival_airport: 'LHR', departure_time: '07:15' },
    });
    backfillItemDerivations(db);
    expect(backfillItemDerivations(db).updated).toBe(0);
  });
});
