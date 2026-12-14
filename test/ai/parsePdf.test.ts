import { describe, it, expect, jest, beforeEach, afterEach } from '@jest/globals';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DB } from '../../src/db/index.js';
import type { ItemRow, ReferenceDocRow } from '../../src/types.js';

// The parser's only outside call. Each test sets the canned model reply.
let modelReply: unknown;
jest.unstable_mockModule('../../src/ai/client.js', () => ({
  hasAnthropicKey: () => true,
  callMessages: () => Promise.resolve(modelReply),
}));

const { closeDb } = await import('../../src/db/index.js');
const { queueParse } = await import('../../src/ai/parsePdf.js');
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

/** Insert a library doc and run the background parse to completion. */
async function parseLibraryDoc(
  prepare?: (db: DB) => void,
): Promise<{ db: DB; doc: ReferenceDocRow }> {
  const { db, userId } = freshDb();
  prepare?.(db);
  const info = db
    .prepare(
      `INSERT INTO reference_docs (trip_id, title, kind, source_filename, stored_filename, parse_status, uploaded_by, uploaded_at)
       VALUES (NULL, 'Sample itinerary', 'other', 'doc.pdf', 'doc.pdf', 'pending', ?, ?)`,
    )
    .run(userId, new Date().toISOString());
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
    const { db, doc } = await parseLibraryDoc((d) =>
      d.exec(`
        CREATE TRIGGER fail_second_item BEFORE INSERT ON items
        WHEN NEW.title = 'Second item'
        BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;
      `),
    );

    expect(doc.parse_status).toBe('error');
    expect(doc.parse_error).toContain('simulated failure');
    expect(doc.derived_trip_id).toBeNull();
    expect(db.prepare('SELECT * FROM trips').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM items').all()).toEqual([]);
  });
});
