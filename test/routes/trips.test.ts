import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import type { AuditLogRow, ItemRow, TripRow } from '../../src/types.js';
import { startApp } from '../helpers/http.js';
import { pdfDisposition } from '../../src/routes/trips.js';

type TestApp = Awaited<ReturnType<typeof startApp>>;
type ItemOut = ItemRow & { participant_ids: number[]; created_by_name: string | null };

let app: TestApp;

beforeEach(async () => {
  app = await startApp();
});

afterEach(async () => {
  await app.stop();
});

const TRIP = { name: 'Destination A', start_date: '2030-01-10', end_date: '2030-01-14' };

async function newTrip(body: Record<string, unknown> = {}): Promise<TripRow> {
  return (await app.client.json<{ trip: TripRow }>('POST', '/api/trips', { ...TRIP, ...body }, 201))
    .trip;
}

async function newItem(trip: TripRow, body: Record<string, unknown>): Promise<ItemRow> {
  return (
    await app.client.json<{ item: ItemRow }>('POST', `/api/trips/${trip.id}/items`, body, 201)
  ).item;
}

async function load(idOrSlug: string | number): Promise<{ trip: TripRow; items: ItemOut[] }> {
  return app.client.json('GET', `/api/trips/${idOrSlug}`);
}

const audit = (): AuditLogRow[] =>
  app.db.prepare<[], AuditLogRow>('SELECT * FROM audit_log ORDER BY id').all();

describe('trips', () => {
  it('requires a session', async () => {
    const res = await fetch(`${(app.client as unknown as { base: string }).base}/api/trips`);
    expect(res.status).toBe(401);
  });

  it('creates, lists, loads by id or slug, edits and deletes a trip', async () => {
    const trip = await newTrip({ destination: 'Springfield', goals: 'Eat well.' });
    expect(trip.slug).toMatch(/^[0-9A-HJ-NP-Z]{6}$/);

    const { trips } = await app.client.json<{ trips: TripRow[] }>('GET', '/api/trips');
    expect(trips.map((t) => t.id)).toEqual([trip.id]);

    expect((await load(trip.id)).trip.name).toBe('Destination A');
    expect((await load(trip.slug!)).trip.id).toBe(trip.id);
    expect((await app.client.send('GET', '/api/trips/ZZZZZZ')).status).toBe(404);
    expect((await app.client.send('GET', '/api/trips/999')).status).toBe(404);

    const { trip: edited } = await app.client.json<{ trip: TripRow }>(
      'PATCH',
      `/api/trips/${trip.slug}`,
      { name: 'Destination B', goals: null },
    );
    expect(edited).toMatchObject({
      name: 'Destination B',
      goals: null,
      destination: 'Springfield',
    });

    await app.client.json('DELETE', `/api/trips/${trip.id}`);
    expect((await app.client.send('GET', `/api/trips/${trip.id}`)).status).toBe(404);
    expect(audit().map((r) => `${r.entity}:${r.action}`)).toEqual([
      'trip:create',
      'trip:update',
      'trip:delete',
    ]);
  });

  it('rejects bad trip payloads', async () => {
    for (const body of [{}, { ...TRIP, start_date: '2030-1-1' }, { ...TRIP, name: '' }]) {
      expect((await app.client.send('POST', '/api/trips', body)).status).toBe(400);
    }
    const trip = await newTrip();
    expect(
      (await app.client.send('PATCH', `/api/trips/${trip.id}`, { end_date: 'soon' })).status,
    ).toBe(400);
  });

  it('lists the item kinds the editor renders', async () => {
    const { kinds } = await app.client.json<{ kinds: { kind: string }[] }>(
      'GET',
      '/api/trips/item-kinds',
    );
    expect(kinds.map((k) => k.kind).sort()).toEqual([
      'activity',
      'checkin',
      'checkout',
      'meal',
      'note',
      'option',
      'package',
      'reservation',
      'transit',
    ]);
  });
});

describe('items', () => {
  it('creates, edits and deletes an item, with attribution', async () => {
    const trip = await newTrip();
    const item = await newItem(trip, { day_date: '2030-01-11', kind: 'activity', title: 'Museum' });
    expect(item).toMatchObject({ title: 'Museum', created_by: expect.any(Number) });

    const { items } = await load(trip.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ created_by_name: 'Person 1', participant_ids: [] });

    const { item: edited } = await app.client.json<{ item: ItemRow }>(
      'PATCH',
      `/api/trips/${trip.id}/items/${item.id}`,
      { notes: 'Closed Mondays', start_time: '10:00' },
    );
    expect(edited).toMatchObject({ title: 'Museum', notes: 'Closed Mondays', start_time: '10:00' });

    await app.client.json('DELETE', `/api/trips/${trip.id}/items/${item.id}`);
    expect((await load(trip.id)).items).toEqual([]);
    expect(
      audit()
        .filter((r) => r.entity === 'item')
        .map((r) => r.action),
    ).toEqual(['create', 'update', 'delete']);
  });

  it('derives flight fields from attributes and keeps them on edit', async () => {
    const trip = await newTrip();
    const flight = await newItem(trip, {
      day_date: '2030-01-10',
      kind: 'transit',
      attributes: {
        airline: 'XX',
        flight_number: '42',
        departure_airport: 'jfk',
        arrival_airport: 'lhr',
        departure_date: '2030-01-11',
        departure_time: '18:00',
        arrival_time: '06:30',
      },
    });
    expect(flight).toMatchObject({
      title: 'XX 42 · JFK → LHR',
      location: 'JFK → LHR',
      day_date: '2030-01-11',
      start_time: '18:00',
      end_time: '06:30',
      tz: 'America/New_York',
      end_tz: 'Europe/London',
    });

    // An edit that does not touch attributes leaves the derived fields alone.
    const { item: noted } = await app.client.json<{ item: ItemRow }>(
      'PATCH',
      `/api/trips/${trip.id}/items/${flight.id}`,
      { notes: 'Window seat' },
    );
    expect(noted).toMatchObject({ title: 'XX 42 · JFK → LHR', start_time: '18:00' });

    // An attribute edit re-derives.
    const { item: moved } = await app.client.json<{ item: ItemRow }>(
      'PATCH',
      `/api/trips/${trip.id}/items/${flight.id}`,
      {
        attributes: {
          ...(JSON.parse(flight.attributes_json) as object),
          departure_time: '19:15',
        },
      },
    );
    expect(moved).toMatchObject({ start_time: '19:15', title: 'XX 42 · JFK → LHR' });
  });

  it('rejects bad item payloads and unknown items', async () => {
    const trip = await newTrip();
    for (const body of [
      { day_date: '2030-01-10', kind: 'spaceship', title: 'x' },
      { day_date: 'tomorrow', kind: 'note', title: 'x' },
      { day_date: '2030-01-10', kind: 'note', title: 'x', url: 'not a url' },
    ]) {
      expect((await app.client.send('POST', `/api/trips/${trip.id}/items`, body)).status).toBe(400);
    }
    expect(
      (
        await app.client.send('POST', '/api/trips/999/items', {
          day_date: '2030-01-10',
          kind: 'note',
        })
      ).status,
    ).toBe(404);
    expect((await app.client.send('PATCH', `/api/trips/${trip.id}/items/999`, {})).status).toBe(
      404,
    );
    expect((await app.client.send('DELETE', `/api/trips/${trip.id}/items/999`)).status).toBe(404);
  });
});

describe('derived end times follow their inputs', () => {
  const patch = async (trip: TripRow, id: number, body: Record<string, unknown>) =>
    (await app.client.json<{ item: ItemRow }>('PATCH', `/api/trips/${trip.id}/items/${id}`, body))
      .item;

  it('moves an activity end with its start and its duration', async () => {
    const trip = await newTrip();
    const museum = await newItem(trip, {
      day_date: '2030-01-10',
      kind: 'activity',
      title: 'Museum',
      start_time: '10:00',
      attributes: { duration_min: 90 },
    });
    expect(museum.end_time).toBe('11:30');
    expect((await patch(trip, museum.id, { start_time: '13:00' })).end_time).toBe('14:30');
    expect((await patch(trip, museum.id, { attributes: { duration_min: 120 } })).end_time).toBe(
      '15:00',
    );
  });

  it('keeps an end time the user typed', async () => {
    const trip = await newTrip();
    const walk = await newItem(trip, {
      day_date: '2030-01-10',
      kind: 'activity',
      title: 'Walk',
      start_time: '10:00',
      attributes: { duration_min: 90 },
    });
    await patch(trip, walk.id, { end_time: '12:00' });
    expect((await patch(trip, walk.id, { start_time: '10:30' })).end_time).toBe('12:00');
    expect((await patch(trip, walk.id, { notes: 'Bring water' })).end_time).toBe('12:00');
    const plain = await newItem(trip, {
      day_date: '2030-01-10',
      kind: 'activity',
      title: 'No duration',
      start_time: '09:00',
      end_time: '09:45',
    });
    expect((await patch(trip, plain.id, { start_time: '08:00' })).end_time).toBe('09:45');
  });

  it("follows a package's end-time attribute", async () => {
    const trip = await newTrip();
    const tour = await newItem(trip, {
      day_date: '2030-01-10',
      kind: 'package',
      title: 'Tour',
      attributes: { end_time: '17:00' },
    });
    expect(tour.end_time).toBe('17:00');
    expect((await patch(trip, tour.id, { attributes: { end_time: '18:30' } })).end_time).toBe(
      '18:30',
    );
  });
});

describe('DELETE /api/trips/:id/days/:date', () => {
  async function tripWithDays(): Promise<TripRow> {
    const trip = await newTrip();
    for (const day of ['2030-01-10', '2030-01-11', '2030-01-12', '2030-01-14']) {
      await newItem(trip, { day_date: day, kind: 'note', title: `On ${day}` });
    }
    return trip;
  }

  it('shift mode drops the day and pulls later days back', async () => {
    const trip = await tripWithDays();
    const res = await app.client.json<{
      trip: TripRow;
      deleted_items: number;
      shifted_items: number;
    }>('DELETE', `/api/trips/${trip.id}/days/2030-01-11`);
    expect(res).toMatchObject({ deleted_items: 1, shifted_items: 2 });
    expect([res.trip.start_date, res.trip.end_date]).toEqual(['2030-01-10', '2030-01-13']);
    const { items } = await load(trip.id);
    expect(items.map((i) => [i.day_date, i.title])).toEqual([
      ['2030-01-10', 'On 2030-01-10'],
      ['2030-01-11', 'On 2030-01-12'],
      ['2030-01-13', 'On 2030-01-14'],
    ]);
  });

  it('shift mode on the first day still shortens at the end', async () => {
    const trip = await tripWithDays();
    const res = await app.client.json<{ trip: TripRow }>(
      'DELETE',
      `/api/trips/${trip.id}/days/2030-01-10`,
    );
    expect([res.trip.start_date, res.trip.end_date]).toEqual(['2030-01-10', '2030-01-13']);
    expect((await load(trip.id)).items[0].day_date).toBe('2030-01-10');
  });

  it('leave mode keeps the range unless the day is an end', async () => {
    const trip = await tripWithDays();
    const mid = await app.client.json<{ trip: TripRow; shifted_items: number }>(
      'DELETE',
      `/api/trips/${trip.id}/days/2030-01-11?mode=leave`,
    );
    expect(mid.shifted_items).toBe(0);
    expect([mid.trip.start_date, mid.trip.end_date]).toEqual(['2030-01-10', '2030-01-14']);
    const last = await app.client.json<{ trip: TripRow }>(
      'DELETE',
      `/api/trips/${trip.id}/days/2030-01-14?mode=leave`,
    );
    expect(last.trip.end_date).toBe('2030-01-13');
    const first = await app.client.json<{ trip: TripRow }>(
      'DELETE',
      `/api/trips/${trip.id}/days/2030-01-10?mode=leave`,
    );
    expect(first.trip.start_date).toBe('2030-01-11');
  });

  it('refuses a bad or out-of-range date', async () => {
    const trip = await tripWithDays();
    expect((await app.client.send('DELETE', `/api/trips/${trip.id}/days/2030-01-20`)).status).toBe(
      400,
    );
    expect((await app.client.send('DELETE', `/api/trips/${trip.id}/days/someday`)).status).toBe(
      400,
    );
    expect((await app.client.send('DELETE', '/api/trips/999/days/2030-01-10')).status).toBe(404);
  });
});

describe('POST /api/trips/:id/reimport', () => {
  it('validates the doc before doing anything', async () => {
    const trip = await newTrip();
    expect((await app.client.send('POST', `/api/trips/${trip.id}/reimport`, {})).status).toBe(400);
    expect(
      (await app.client.send('POST', `/api/trips/${trip.id}/reimport`, { doc_id: 999 })).status,
    ).toBe(404);
    expect((await app.client.send('POST', '/api/trips/999/reimport', { doc_id: 1 })).status).toBe(
      404,
    );
  });
});

describe('pdfDisposition', () => {
  it('keeps an ASCII name as is', () => {
    expect(pdfDisposition('Destination A 2030')).toBe(
      `attachment; filename="Destination-A-2030.pdf"; filename*=UTF-8''Destination%20A%202030.pdf`,
    );
  });

  it('never yields a bare ".pdf" for a name with no ASCII letters', () => {
    const header = pdfDisposition('旅行');
    expect(header).toContain('filename="trip.pdf"');
    expect(header).toContain(`filename*=UTF-8''${encodeURIComponent('旅行.pdf')}`);
  });

  it('strips characters no filename can hold and survives a cut through an emoji', () => {
    expect(pdfDisposition('A/B: "C"?')).toContain(`filename*=UTF-8''AB%20C.pdf`);
    expect(() => pdfDisposition('x'.repeat(119) + '😀😀')).not.toThrow();
    expect(pdfDisposition(`It's (fun)`)).toContain(`filename*=UTF-8''It%27s%20%28fun%29.pdf`);
  });
});
