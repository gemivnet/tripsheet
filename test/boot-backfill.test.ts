import { describe, it, expect, afterEach } from '@jest/globals';
import { closeDb } from '../src/db/index.js';
import { backfillItemDerivations, restoreBlankedItemTitles } from '../src/boot-backfill.js';
import { createItem, createTrip, updateItem } from '../src/routes/trips.js';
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
  return { db, userId, add, row };
}

describe('backfillItemDerivations', () => {
  it('repairs flight numbers the old carrier split stored, and their titles', () => {
    const { db, add, row } = setup();
    const flight = add({ day_date: '2030-01-10', kind: 'transit', attributes: {} });
    const train = add({ day_date: '2030-01-11', kind: 'transit', attributes: {} });
    // What the old normalizeAttrs wrote for "AA2364" and for a rail operator.
    const stored = (id: number, attrs: object, title: string) =>
      db
        .prepare('UPDATE items SET attributes_json = ?, title = ? WHERE id = ?')
        .run(JSON.stringify(attrs), title, id);
    stored(flight.id, { airline: 'AA2', flight_number: '2364' }, 'AA2 2364');
    stored(
      train.id,
      { transit_mode: 'train', airline: 'Rail Co', flight_number: 'Rail Co 171' },
      'Rail Co Rail Co 171',
    );

    backfillItemDerivations(db);

    expect(row(flight.id).title).toBe('AA 2364');
    expect(JSON.parse(row(flight.id).attributes_json)).toEqual({
      airline: 'AA',
      flight_number: '2364',
    });
    expect(row(train.id).title).toBe('Rail Co 171');
  });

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

describe('restoreBlankedItemTitles', () => {
  /** Replays what the old PATCH schema did: a partial edit that also sent title ''. */
  function blank(
    db: ReturnType<typeof setup>['db'],
    userId: number,
    item: ItemRow,
    patch: Record<string, unknown> = {},
  ): void {
    const before = db.prepare<[number], ItemRow>('SELECT * FROM items WHERE id = ?').get(item.id)!;
    updateItem(db, item.id, { ...patch, title: '' }, userId, before);
  }

  it('puts back the title an edit blanked, from the audit log', async () => {
    const { db, userId, add, row } = setup();
    const museum = add({ day_date: '2030-01-10', kind: 'activity', title: 'Museum' });
    blank(db, userId, museum, { notes: 'Closed Mondays' });
    // A second partial edit while blank: before and after are both ''.
    blank(db, userId, museum, { sort_order: 3 });
    expect(row(museum.id).title).toBe('');

    expect(restoreBlankedItemTitles(db)).toEqual({ restored: 1 });
    expect(row(museum.id)).toMatchObject({
      title: 'Museum',
      notes: 'Closed Mondays',
      sort_order: 3,
    });
    expect(restoreBlankedItemTitles(db)).toEqual({ restored: 0 });
  });

  it('takes the latest title when an item was retitled and blanked again', () => {
    const { db, userId, add, row } = setup();
    const item = add({ day_date: '2030-01-10', kind: 'note', title: 'First' });
    blank(db, userId, item);
    updateItem(db, item.id, { title: 'Second' }, userId, row(item.id));
    blank(db, userId, item);

    restoreBlankedItemTitles(db);
    expect(row(item.id).title).toBe('Second');
  });

  it('leaves alone items the user has retitled, and blanks with no history', () => {
    const { db, userId, add, row } = setup();
    const retitled = add({ day_date: '2030-01-10', kind: 'note', title: 'Old' });
    blank(db, userId, retitled);
    updateItem(db, retitled.id, { title: 'New' }, userId, row(retitled.id));
    const orphan = add({ day_date: '2030-01-10', kind: 'note', title: 'Gone' });
    db.prepare(`UPDATE items SET title = '' WHERE id = ?`).run(orphan.id);

    expect(restoreBlankedItemTitles(db)).toEqual({ restored: 0 });
    expect(row(retitled.id).title).toBe('New');
    expect(row(orphan.id).title).toBe('');
  });
});
