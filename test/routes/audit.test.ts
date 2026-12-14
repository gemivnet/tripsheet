import { describe, it, expect, jest, beforeEach, afterEach, afterAll } from '@jest/globals';
import type { AuditLogRow, ItemRow, ParticipantRow, TripRow } from '../../src/types.js';

// AI routes refuse to run without a key. A placeholder satisfies the check; the one model
// call these tests reach (time zone lookup) is mocked, and reparse fails on its missing
// file before any request could be built.
process.env.ANTHROPIC_API_KEY = 'test-placeholder-not-a-key';
jest.unstable_mockModule('../../src/ai/deriveTz.js', () => ({
  deriveTimezone: () => Promise.resolve({ tz: 'America/New_York', end_tz: 'Europe/London' }),
}));

const { startApp } = await import('../helpers/http.js');
type TestApp = Awaited<ReturnType<typeof startApp>>;

let app: TestApp;

beforeEach(async () => {
  app = await startApp();
});

afterEach(async () => {
  await app.stop();
});

afterAll(() => {
  delete process.env.ANTHROPIC_API_KEY;
});

const audit = (): AuditLogRow[] =>
  app.db.prepare<[], AuditLogRow>('SELECT * FROM audit_log ORDER BY id').all();
const diffOf = (row: AuditLogRow): Record<string, unknown> =>
  JSON.parse(row.diff_json ?? 'null') as Record<string, unknown>;

async function newTrip(name = 'Destination A'): Promise<TripRow> {
  const { trip } = await app.client.json<{ trip: TripRow }>(
    'POST',
    '/api/trips',
    { name, start_date: '2030-01-01', end_date: '2030-01-03' },
    201,
  );
  return trip;
}

async function newItem(trip: TripRow, body: Record<string, unknown> = {}): Promise<ItemRow> {
  const { item } = await app.client.json<{ item: ItemRow }>(
    'POST',
    `/api/trips/${trip.id}/items`,
    { day_date: '2030-01-01', kind: 'activity', title: 'Walk the old quarter', ...body },
    201,
  );
  return item;
}

async function newParticipant(trip: TripRow, name: string): Promise<ParticipantRow> {
  const { participant } = await app.client.json<{ participant: ParticipantRow }>(
    'POST',
    `/api/participants/trips/${trip.id}`,
    { display_name: name },
    201,
  );
  return participant;
}

describe('participant routes write the audit log', () => {
  it('attributes add, edit and remove to the trip', async () => {
    const trip = await newTrip();
    const p = await newParticipant(trip, 'Person 2');
    await app.client.json('PATCH', `/api/participants/${p.id}`, { display_name: 'Partner' });
    await app.client.json('DELETE', `/api/participants/${p.id}`);
    // A repeated delete stays harmless and records nothing.
    await app.client.json('DELETE', `/api/participants/${p.id}`);

    const rows = audit().filter((r) => r.entity === 'trip' && r.action === 'update');
    expect(rows.map((r) => Object.keys(diffOf(r))[0])).toEqual([
      'participant_added',
      'participant_updated',
      'participant_removed',
    ]);
    for (const r of rows) expect(r.entity_id).toBe(trip.id);
    const updated = diffOf(rows[1]).participant_updated as {
      before: ParticipantRow;
      after: ParticipantRow;
    };
    expect(updated.before.display_name).toBe('Person 2');
    expect(updated.after.display_name).toBe('Partner');
  });
});

describe('PUT /api/participants/items/:itemId', () => {
  it('records the change and collapses repeated ids', async () => {
    const trip = await newTrip();
    const item = await newItem(trip);
    const a = await newParticipant(trip, 'Person 2');
    const b = await newParticipant(trip, 'Person 3');

    const res = await app.client.json<{ participant_ids: number[] }>(
      'PUT',
      `/api/participants/items/${item.id}`,
      { participant_ids: [a.id, b.id, a.id] },
    );
    expect(res.participant_ids).toEqual([a.id, b.id]);

    const last = audit().at(-1)!;
    expect(last).toMatchObject({ entity: 'item', entity_id: item.id, action: 'update' });
    expect(diffOf(last)).toEqual({ participant_ids: { before: [], after: [a.id, b.id] } });
  });

  it("refuses people who are not on the item's trip, and changes nothing", async () => {
    const trip = await newTrip();
    const other = await newTrip('Destination B');
    const item = await newItem(trip);
    const mine = await newParticipant(trip, 'Person 2');
    const theirs = await newParticipant(other, 'Person 3');
    await app.client.json('PUT', `/api/participants/items/${item.id}`, {
      participant_ids: [mine.id],
    });
    const before = audit().length;

    for (const ids of [[theirs.id], [mine.id, 9999]]) {
      const res = await app.client.send('PUT', `/api/participants/items/${item.id}`, {
        participant_ids: ids,
      });
      expect(res.status).toBe(400);
    }
    const attached = app.db
      .prepare('SELECT participant_id FROM item_participants WHERE item_id = ?')
      .all(item.id);
    expect(attached).toEqual([{ participant_id: mine.id }]);
    expect(audit()).toHaveLength(before);
  });
});

describe('AI routes write the audit log', () => {
  it('derive-tz records the zones it set', async () => {
    const trip = await newTrip();
    const item = await newItem(trip, { kind: 'transit', location: 'Springfield to Metropolis' });

    const res = await app.client.json<{ tz: string; end_tz: string }>(
      'POST',
      `/api/ai/items/${item.id}/derive-tz`,
    );
    expect(res).toEqual({ tz: 'America/New_York', end_tz: 'Europe/London' });

    const last = audit().at(-1)!;
    expect(last).toMatchObject({ entity: 'item', entity_id: item.id, action: 'update' });
    expect(diffOf(last)).toEqual({
      before: { tz: null, end_tz: null },
      after: { tz: 'America/New_York', end_tz: 'Europe/London' },
      via: 'derive_tz',
    });
  });

  it('reparse records who asked for it', async () => {
    const userId = app.db.prepare<[], { id: number }>('SELECT id FROM users').get()!.id;
    const info = app.db
      .prepare(
        `INSERT INTO reference_docs (trip_id, title, kind, source_filename, stored_filename, parse_status, uploaded_by, uploaded_at)
         VALUES (NULL, 'Sample', 'other', 'missing.pdf', 'missing.pdf', 'error', ?, ?)`,
      )
      .run(userId, new Date().toISOString());
    const docId = Number(info.lastInsertRowid);

    await app.client.json('POST', `/api/ai/docs/${docId}/reparse`);

    const row = audit().find((r) => r.entity === 'doc' && r.entity_id === docId);
    expect(row).toMatchObject({ action: 'update', user_id: userId });
    expect(diffOf(row!)).toEqual({ reparse: true });
  });
});
