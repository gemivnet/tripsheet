import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DB } from '../../src/db/index.js';
import type { ItemRow, ReferenceDocRow, SuggestionRow, TripRow } from '../../src/types.js';

// The parser's only outside call. Each test sets the canned model reply.
let modelReply: unknown;
jest.unstable_mockModule('../../src/ai/client.js', () => ({
  hasAnthropicKey: () => true,
  callMessages: () => Promise.resolve(modelReply),
}));

const { closeDb } = await import('../../src/db/index.js');
const { queueParse, reimportTrip } = await import('../../src/ai/parsePdf.js');
const { createItem, createTrip } = await import('../../src/routes/trips.js');
const { freshDb } = await import('../helpers/db.js');

let dataDir: string;
let uploadDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'tripsheet-parse-'));
  uploadDir = join(dataDir, 'uploads');
  mkdirSync(uploadDir);
  writeFileSync(join(uploadDir, 'doc.pdf'), '%PDF-1.4 placeholder');
});

afterEach(() => {
  closeDb();
  rmSync(dataDir, { recursive: true, force: true });
});

function reply(body: unknown): unknown {
  return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(body) }] };
}

/** Insert a doc (library-wide unless `prepare` returns a trip id) and parse it to completion. */
async function parseLibraryDoc(
  prepare?: (db: DB, userId: number) => number | void,
): Promise<{ db: DB; doc: ReferenceDocRow }> {
  const { db, userId } = freshDb();
  const tripId = prepare?.(db, userId) ?? null;
  const info = db
    .prepare(
      `INSERT INTO reference_docs (trip_id, title, kind, source_filename, stored_filename, parse_status, uploaded_by, uploaded_at)
       VALUES (?, 'Sample itinerary', 'other', 'doc.pdf', 'doc.pdf', 'pending', ?, ?)`,
    )
    .run(tripId, userId, new Date().toISOString());
  const id = Number(info.lastInsertRowid);
  const get = () =>
    db.prepare<[number], ReferenceDocRow>('SELECT * FROM reference_docs WHERE id = ?').get(id)!;
  queueParse(db, get(), uploadDir);
  for (let i = 0; i < 200 && get().parse_status === 'running'; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  return { db, doc: get() };
}

const TRIP_META = {
  name: 'Destination A',
  start_date: '2030-03-01',
  end_date: '2030-03-03',
  destination: 'Springfield',
};

describe('library itinerary import', () => {
  it('keeps the kind-specific attributes the parser extracted', async () => {
    modelReply = reply({
      doc_kind: 'external_itinerary',
      summary: 'A short trip.',
      trip: TRIP_META,
      items: [
        {
          day_date: '2030-03-01',
          kind: 'flight',
          title: 'Flight out',
          attributes: {
            airline: 'XX',
            flight_number: '123',
            departure_airport: 'JFK',
            arrival_airport: 'LHR',
            departure_date: '2030-03-01',
            departure_time: '18:30',
            arrival_time: '06:45',
          },
        },
        {
          day_date: '2030-03-02',
          kind: 'checkin',
          title: 'Hotel check-in',
          attributes: { property_name: 'A hotel', policy_time: '15:00' },
        },
      ],
    });

    const { db, doc } = await parseLibraryDoc();
    expect(doc.parse_status).toBe('complete');
    expect(doc.derived_trip_id).not.toBeNull();

    const items = db
      .prepare<[number], ItemRow>('SELECT * FROM items WHERE trip_id = ? ORDER BY sort_order')
      .all(doc.derived_trip_id!);
    expect(items).toHaveLength(2);
    const [flight, checkin] = items;

    expect(JSON.parse(flight.attributes_json)).toMatchObject({
      departure_airport: 'JFK',
      arrival_airport: 'LHR',
    });
    expect(flight.title).toBe('XX 123 · JFK → LHR');
    expect(flight.start_time).toBe('18:30');
    expect(flight.end_time).toBe('06:45');
    expect(flight.tz).toBe('America/New_York');
    expect(flight.end_tz).toBe('Europe/London');

    expect(JSON.parse(checkin.attributes_json)).toMatchObject({ property_name: 'A hotel' });
    expect(checkin.title).toBe('Check-in · A hotel');
    expect(checkin.start_time).toBe('15:00');
  });

  it('builds nothing when an item fails part-way, so a reparse starts clean', async () => {
    modelReply = reply({
      doc_kind: 'external_itinerary',
      summary: 'A short trip.',
      trip: TRIP_META,
      items: [
        { day_date: '2030-03-01', kind: 'activity', title: 'Walk the old quarter' },
        { day_date: '2030-03-02', kind: 'note', title: 'Second item' },
      ],
    });
    // Stands in for any constraint error on the second insert.
    const { db, doc } = await parseLibraryDoc((d) => {
      d.exec(`
        CREATE TRIGGER fail_second_item BEFORE INSERT ON items
        WHEN NEW.title = 'Second item'
        BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;
      `);
    });

    expect(doc.parse_status).toBe('error');
    expect(doc.parse_error).toContain('simulated failure');
    expect(doc.derived_trip_id).toBeNull();
    expect(db.prepare('SELECT * FROM trips').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM items').all()).toEqual([]);
  });
});

describe('trip-scoped uploads', () => {
  const tripWithItems = (db: DB, userId: number): number => {
    const trip = createTrip(
      db,
      { name: 'Destination A', start_date: '2030-03-01', end_date: '2030-03-03' },
      userId,
    );
    createItem(
      db,
      trip.id,
      {
        day_date: '2030-03-02',
        kind: 'meal',
        attributes: { meal_type: 'dinner', venue_name: 'The Harbour Room' },
      },
      userId,
    );
    return trip.id;
  };
  const cards = (db: DB): Record<string, unknown>[] =>
    db
      .prepare<[], SuggestionRow>(`SELECT * FROM suggestions WHERE status = 'pending' ORDER BY id`)
      .all()
      .map((r) => JSON.parse(r.payload_json) as Record<string, unknown>);

  it('an itinerary becomes one pending card per item, dated within the trip', async () => {
    modelReply = reply({
      doc_kind: 'external_itinerary',
      summary: 'Plan.',
      items: [
        { day_offset: 2, kind: 'tour', title: 'Harbour cruise', tags: [] },
        { day_date: '2031-01-01', kind: 'Lunch', title: 'Out of range' },
        { kind: 'hotel', title: 'Check in', attributes: { property_name: 'A hotel' } },
      ],
    });
    const { db, doc } = await parseLibraryDoc(tripWithItems);
    expect(doc.parse_status).toBe('complete');
    expect(cards(db).map((c) => [c.day_date, c.kind, c.title, c.source_doc_id])).toEqual([
      ['2030-03-02', 'package', 'Harbour cruise', doc.id],
      ['2030-03-01', 'meal', 'Out of range', doc.id],
      ['2030-03-01', 'checkin', 'Check in', doc.id],
    ]);
    expect(cards(db)[2].attributes).toEqual({ property_name: 'A hotel' });
  });

  it('a confirmation attaches to the matching item and carries the rest as cards', async () => {
    modelReply = reply({
      doc_kind: 'confirmation',
      summary: 'Booking.',
      items: [
        {
          day_date: '2030-03-02',
          kind: 'dinner',
          title: 'Harbour',
          confirmation: 'ABC123',
          url: 'https://example.com/booking',
        },
        { day_date: '2030-03-03', kind: 'activity', title: 'Something new' },
      ],
    });
    const { db, doc } = await parseLibraryDoc(tripWithItems);
    const dinner = db.prepare<[], ItemRow>(`SELECT * FROM items WHERE kind = 'meal'`).get()!;
    expect(dinner).toMatchObject({
      confirmation: 'ABC123',
      url: 'https://example.com/booking',
      source_doc_id: doc.id,
    });
    expect(cards(db).map((c) => c.title)).toEqual(['Something new']);
  });

  it('a journal is kept as reference items, not cards', async () => {
    modelReply = reply({
      doc_kind: 'journal',
      summary: 'Day 1: arrived, settled in, walked the old quarter.',
      items: [{ day_offset: 1, kind: 'activity', title: 'Old quarter', tags: ['walk'] }],
    });
    const { db, doc } = await parseLibraryDoc(tripWithItems);
    expect(cards(db)).toEqual([]);
    expect(
      db.prepare('SELECT day_offset, kind, title, tags_json FROM reference_items').all(),
    ).toEqual([{ day_offset: 1, kind: 'activity', title: 'Old quarter', tags_json: '["walk"]' }]);
    expect(doc).toMatchObject({
      kind: 'journal',
      parsed_summary: expect.stringContaining('Day 1'),
    });
  });

  it('a truncated answer is an error, with the raw text kept for recovery', async () => {
    modelReply = {
      stop_reason: 'max_tokens',
      content: [{ type: 'text', text: '{"doc_kind":"journal","summ' }],
    };
    const { doc } = await parseLibraryDoc();
    expect(doc.parse_status).toBe('error');
    expect(doc.parse_error).toMatch(/truncated at max_tokens/);
    const saved = readdirSync(join(dataDir, 'parse-failures'));
    expect(saved).toHaveLength(1);
    // Windows-safe name: no colons from the timestamp.
    expect(saved[0]).toMatch(/^\d+-[0-9T-]+Z\.txt$/);
  });
});

describe('reimportTrip', () => {
  it('replaces the trip items with a fresh parse, in one go', async () => {
    const { db, userId } = freshDb();
    const trip: TripRow = createTrip(
      db,
      { name: 'Destination A', start_date: '2030-03-01', end_date: '2030-03-03' },
      userId,
    );
    createItem(db, trip.id, { day_date: '2030-03-01', kind: 'note', title: 'Old' }, userId);
    const docId = Number(
      db
        .prepare(
          `INSERT INTO reference_docs (trip_id, title, kind, source_filename, stored_filename, parse_status, uploaded_by, uploaded_at)
           VALUES (?, 'Plan', 'external_itinerary', 'doc.pdf', 'doc.pdf', 'complete', ?, 'now')`,
        )
        .run(trip.id, userId).lastInsertRowid,
    );
    const doc = db
      .prepare<[number], ReferenceDocRow>('SELECT * FROM reference_docs WHERE id = ?')
      .get(docId)!;
    modelReply = reply({
      doc_kind: 'external_itinerary',
      summary: 'Plan.',
      items: [
        { day_date: '2030-03-02', kind: 'activity', title: 'New one' },
        {
          day_date: '2030-03-03',
          kind: 'flight',
          title: 'Home',
          attributes: { departure_airport: 'LHR', arrival_airport: 'JFK', departure_time: '09:00' },
        },
      ],
    });

    expect(await reimportTrip(db, trip, doc, uploadDir, userId)).toEqual({
      deleted: 1,
      created: 2,
    });
    const items = db.prepare<[], ItemRow>('SELECT * FROM items ORDER BY day_date').all();
    expect(items.map((i) => i.title)).toEqual(['New one', 'LHR → JFK']);
    expect(items[1]).toMatchObject({
      start_time: '09:00',
      tz: 'Europe/London',
      source_doc_id: docId,
    });
  });
});

describe('cleanUrl (H-2124)', () => {
  it('turns a bare domain into a full URL and drops junk', async () => {
    const { cleanUrl } = await import('../../src/ai/parsePdf.js');
    const { z } = await import('zod');
    expect(cleanUrl('www.hotel.com')).toBe('https://www.hotel.com');
    expect(cleanUrl('https://a.example/x')).toBe('https://a.example/x');
    expect(cleanUrl('see website')).toBeNull();
    expect(cleanUrl('x'.repeat(1001))).toBeNull();
    expect(cleanUrl('javascript://x')).toBeNull();
    expect(cleanUrl(null)).toBeNull();
    expect(z.url().safeParse(cleanUrl('www.hotel.com')).success).toBe(true);
  });
});
