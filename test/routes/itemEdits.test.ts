import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import type { ItemRow, TripRow } from '../../src/types.js';
import { backfillItemDerivations } from '../../src/boot-backfill.js';
import { startApp, type TestApp } from '../helpers/http.js';

let app: TestApp;
let trip: TripRow;

beforeEach(async () => {
  app = await startApp();
  trip = await newTrip('2030-01-10', '2030-01-16');
});
afterEach(async () => {
  await app.stop();
});

async function newTrip(start_date: string, end_date: string): Promise<TripRow> {
  const body = { name: 'Destination A', start_date, end_date };
  return (await app.client.json<{ trip: TripRow }>('POST', '/api/trips', body, 201)).trip;
}
async function add(body: Record<string, unknown>): Promise<ItemRow> {
  const path = `/api/trips/${trip.id}/items`;
  return (await app.client.json<{ item: ItemRow }>('POST', path, body, 201)).item;
}
async function patch(item: ItemRow, body: Record<string, unknown>): Promise<ItemRow> {
  const path = `/api/trips/${trip.id}/items/${item.id}`;
  return (await app.client.json<{ item: ItemRow }>('PATCH', path, body)).item;
}
const reload = (id: number): ItemRow =>
  app.db.prepare<[number], ItemRow>('SELECT * FROM items WHERE id = ?').get(id)!;
const attrsOf = (item: ItemRow): Record<string, unknown> =>
  JSON.parse(item.attributes_json) as Record<string, unknown>;

const FLIGHT = {
  day_date: '2030-01-13',
  kind: 'transit',
  attributes: {
    airline: 'AA',
    flight_number: '100',
    departure_airport: 'LAX',
    arrival_airport: 'LHR',
    departure_date: '2030-01-13',
    departure_time: '21:00',
    arrival_date: '2030-01-14',
    arrival_time: '15:00',
  },
};

describe('moving an item that stores its own dates', () => {
  it('keeps a flight on the day it was dragged to after a restart', async () => {
    const flight = await add(FLIGHT);
    await patch(flight, { day_date: '2030-01-11', sort_order: 0 });
    backfillItemDerivations(app.db);
    const after = reload(flight.id);
    expect(after.day_date).toBe('2030-01-11');
    expect(attrsOf(after)).toMatchObject({
      departure_date: '2030-01-11',
      arrival_date: '2030-01-12',
    });
  });

  it('keeps a retimed flight and check-in after a restart', async () => {
    const flight = await add(FLIGHT);
    const checkin = await add({
      day_date: '2030-01-14',
      kind: 'checkin',
      attributes: { property_name: 'A hotel', policy_time: '15:00' },
    });
    await patch(flight, { start_time: '20:00', end_time: '14:00' });
    await patch(checkin, { start_time: '16:00' });
    backfillItemDerivations(app.db);
    expect(reload(flight.id)).toMatchObject({ start_time: '20:00', end_time: '14:00' });
    expect(reload(checkin.id).start_time).toBe('16:00');
  });

  it('shifts stored dates when an earlier day is deleted', async () => {
    const flight = await add(FLIGHT);
    const tour = await add({
      day_date: '2030-01-14',
      kind: 'package',
      title: 'A tour',
      attributes: { end_date: '2030-01-16' },
    });
    await app.client.json('DELETE', `/api/trips/${trip.id}/days/2030-01-11?mode=shift`);
    backfillItemDerivations(app.db);
    expect(reload(flight.id).day_date).toBe('2030-01-12');
    expect(attrsOf(reload(flight.id)).arrival_date).toBe('2030-01-13');
    expect(attrsOf(reload(tour.id)).end_date).toBe('2030-01-15');
  });
});

describe('fields derived from the attributes follow them', () => {
  it('re-derives the time zones when an airport changes', async () => {
    const flight = await add(FLIGHT);
    expect(flight.tz).toBe('America/Los_Angeles');
    const after = await patch(flight, {
      attributes: { ...FLIGHT.attributes, departure_airport: 'JFK', arrival_airport: 'NRT' },
    });
    expect(after).toMatchObject({ tz: 'America/New_York', end_tz: 'Asia/Tokyo' });
  });

  it('keeps a time zone the user typed', async () => {
    const flight = await add({ ...FLIGHT, tz: 'America/Phoenix' });
    const after = await patch(flight, {
      attributes: { ...FLIGHT.attributes, departure_airport: 'JFK' },
    });
    expect(after.tz).toBe('America/Phoenix');
  });

  it('updates the cost and the hours', async () => {
    const visit = await add({
      day_date: '2030-01-12',
      kind: 'activity',
      title: 'A museum',
      attributes: { opens_at: '09:00', closes_at: '17:00', price: '10' },
    });
    const after = await patch(visit, {
      attributes: { opens_at: '10:00', closes_at: '18:00', price: '12' },
    });
    expect(after).toMatchObject({ hours: '10:00–18:00', cost: '12' });
  });

  it('clears the time when the check-in time is cleared', async () => {
    const checkin = await add({
      day_date: '2030-01-14',
      kind: 'checkin',
      attributes: { property_name: 'A hotel', policy_time: '15:00' },
    });
    const after = await patch(checkin, { attributes: { property_name: 'A hotel' } });
    expect(after.start_time).toBeNull();
  });
});

describe('titles and times on items without structured details', () => {
  it('keeps the title of a check-in or meal that has no attributes', async () => {
    const checkin = await add({
      day_date: '2030-01-12',
      kind: 'checkin',
      title: 'Check in at a hotel',
    });
    const meal = await add({ day_date: '2030-01-12', kind: 'meal', title: 'Dinner at a bistro' });
    expect([checkin.title, meal.title]).toEqual(['Check in at a hotel', 'Dinner at a bistro']);
    backfillItemDerivations(app.db);
    expect(reload(meal.id).title).toBe('Dinner at a bistro');
  });

  it('does not store NaN:NaN for a start time that is not HH:MM', async () => {
    const visit = await add({
      day_date: '2030-01-12',
      kind: 'activity',
      title: 'A museum',
      start_time: 'morning',
      attributes: { duration_min: 90 },
    });
    expect(visit.end_time).toBeNull();
  });
});

describe('deleting the only day of a trip', () => {
  it.each(['shift', 'leave'])('does not end the trip before it starts (%s)', async (mode) => {
    const day = await newTrip('2030-02-01', '2030-02-01');
    const { trip: after } = await app.client.json<{ trip: TripRow }>(
      'DELETE',
      `/api/trips/${day.id}/days/2030-02-01?mode=${mode}`,
    );
    expect(after.end_date >= after.start_date).toBe(true);
  });
});

describe('trip dates', () => {
  it('refuses a trip that ends before it starts', async () => {
    const body = { name: 'Destination A', start_date: '2030-01-10', end_date: '2030-01-09' };
    expect((await app.client.send('POST', '/api/trips', body)).status).toBe(400);
    const res = await app.client.send('PATCH', `/api/trips/${trip.id}`, {
      start_date: '2030-02-01',
    });
    expect(res.status).toBe(400);
  });
});

describe('edits around stored details', () => {
  it('takes the new kind title when a derived one is left behind', async () => {
    const checkin = await add({ day_date: '2030-01-14', kind: 'checkin' });
    expect((await patch(checkin, { kind: 'checkout' })).title).toBe('Check-out');
    const flight = await add(FLIGHT);
    expect((await patch(flight, { kind: 'checkin' })).title).toBe('Check-in');
    const typed = await add({ day_date: '2030-01-14', kind: 'checkin', title: 'The cabin' });
    expect((await patch(typed, { kind: 'checkout' })).title).toBe('The cabin');
  });

  it('repairs an end time stored as NaN:NaN', async () => {
    const broken = async (): Promise<ItemRow> => {
      const visit = await add({
        day_date: '2030-01-12',
        kind: 'activity',
        title: 'A museum',
        start_time: 'morning',
        attributes: { duration_min: 90 },
      });
      app.db.prepare(`UPDATE items SET end_time = 'NaN:NaN' WHERE id = ?`).run(visit.id);
      return visit;
    };
    const edited = await broken();
    expect((await patch(edited, { start_time: '10:00' })).end_time).toBe('11:30');
    const untouched = await broken();
    backfillItemDerivations(app.db);
    expect(reload(untouched.id).end_time).toBeNull();
    expect((await patch(untouched, { start_time: '10:00' })).end_time).toBe('11:30');
  });

  it('moves an item whose stored end date is impossible', async () => {
    const tour = await add({
      day_date: '2030-01-14',
      kind: 'package',
      title: 'A tour',
      attributes: { end_date: '2030-13-45' },
    });
    expect((await patch(tour, { day_date: '2030-01-13' })).day_date).toBe('2030-01-13');
    await app.client.json('DELETE', `/api/trips/${trip.id}/days/2030-01-11?mode=shift`);
    expect(reload(tour.id).day_date).toBe('2030-01-12');
  });

  it('ends a tour a day earlier when its last day is deleted', async () => {
    const tour = await add({
      day_date: '2030-01-12',
      kind: 'package',
      title: 'A tour',
      attributes: { end_date: '2030-01-14' },
    });
    await app.client.json('DELETE', `/api/trips/${trip.id}/days/2030-01-14?mode=shift`);
    expect(attrsOf(reload(tour.id)).end_date).toBe('2030-01-13');
  });

  it('clears a check-in time that was typed in the Add form', async () => {
    const checkin = await add({ day_date: '2030-01-14', kind: 'checkin', start_time: '15:00' });
    expect(attrsOf(checkin).policy_time).toBe('15:00');
    expect((await patch(checkin, { attributes: {} })).start_time).toBeNull();
  });

  it('merges the details of an accepted card into the item', async () => {
    const flight = await add(FLIGHT);
    const info = app.db
      .prepare(
        `INSERT INTO suggestions (trip_id, batch_id, kind, target_item_id, payload_json, rationale, created_at)
         VALUES (?, 'b', 'modify_item', ?, ?, 'r', '2030-01-01')`,
      )
      .run(trip.id, flight.id, JSON.stringify({ attributes: { seat: '1A' } }));
    await app.client.json('POST', `/api/suggestions/${Number(info.lastInsertRowid)}/accept`);
    const after = reload(flight.id);
    expect(after).toMatchObject({ title: flight.title, start_time: '21:00', tz: flight.tz });
    expect(attrsOf(after)).toMatchObject({ seat: '1A', departure_airport: 'LAX' });
  });

  it('applies a day and time that share a card with a detail', async () => {
    const flight = await add(FLIGHT);
    const payload = {
      day_date: '2030-01-12',
      start_time: '20:00',
      attributes: { seat: '1A' },
    };
    const info = app.db
      .prepare(
        `INSERT INTO suggestions (trip_id, batch_id, kind, target_item_id, payload_json, rationale, created_at)
         VALUES (?, 'b', 'modify_item', ?, ?, 'r', '2030-01-01')`,
      )
      .run(trip.id, flight.id, JSON.stringify(payload));
    await app.client.json('POST', `/api/suggestions/${Number(info.lastInsertRowid)}/accept`);
    backfillItemDerivations(app.db);
    const after = reload(flight.id);
    expect(after).toMatchObject({ day_date: '2030-01-12', start_time: '20:00' });
    expect(attrsOf(after)).toMatchObject({ seat: '1A', arrival_date: '2030-01-13' });
  });

  it('clears a check-in time that was set after the item was created', async () => {
    const attributes = { property_name: 'A hotel' };
    const checkin = await add({ day_date: '2030-01-14', kind: 'checkin', attributes });
    expect(attrsOf(await patch(checkin, { start_time: '16:00' })).policy_time).toBe('16:00');
    expect((await patch(checkin, { attributes })).start_time).toBeNull();
  });

  it('keeps a flight over the date line whole when its arrival day is deleted', async () => {
    const flight = await add({
      ...FLIGHT,
      attributes: { ...FLIGHT.attributes, arrival_date: '2030-01-12' },
    });
    await app.client.json('DELETE', `/api/trips/${trip.id}/days/2030-01-12?mode=shift`);
    expect(attrsOf(reload(flight.id))).toMatchObject({
      departure_date: '2030-01-12',
      arrival_date: '2030-01-11',
    });
  });
});
