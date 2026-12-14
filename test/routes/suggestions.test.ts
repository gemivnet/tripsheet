import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import type { AuditLogRow, ItemRow, SuggestionRow, TripRow } from '../../src/types.js';
import { startApp } from '../helpers/http.js';

type TestApp = Awaited<ReturnType<typeof startApp>>;

let app: TestApp;
let trip: TripRow;

beforeEach(async () => {
  app = await startApp();
  trip = (
    await app.client.json<{ trip: TripRow }>(
      'POST',
      '/api/trips',
      { name: 'Destination A', start_date: '2030-01-10', end_date: '2030-01-12' },
      201,
    )
  ).trip;
});

afterEach(async () => {
  await app.stop();
});

function suggest(
  kind: SuggestionRow['kind'],
  payload: Record<string, unknown>,
  target: number | null = null,
): SuggestionRow {
  const info = app.db
    .prepare(
      `INSERT INTO suggestions (trip_id, batch_id, kind, target_item_id, payload_json, rationale, created_at)
       VALUES (?, ?, ?, ?, ?, 'Because.', ?)`,
    )
    .run(trip.id, randomUUID(), kind, target, JSON.stringify(payload), new Date().toISOString());
  return app.db
    .prepare<[number], SuggestionRow>('SELECT * FROM suggestions WHERE id = ?')
    .get(Number(info.lastInsertRowid))!;
}

async function newItem(body: Record<string, unknown>): Promise<ItemRow> {
  return (
    await app.client.json<{ item: ItemRow }>('POST', `/api/trips/${trip.id}/items`, body, 201)
  ).item;
}

const item = (id: number): ItemRow | undefined =>
  app.db.prepare<[number], ItemRow>('SELECT * FROM items WHERE id = ?').get(id);
const status = (id: number): string =>
  app.db
    .prepare<[number], { status: string }>('SELECT status FROM suggestions WHERE id = ?')
    .get(id)!.status;

describe('suggestions', () => {
  it('lists only pending suggestions for the trip', async () => {
    const a = suggest('note', {});
    const b = suggest('note', {});
    app.db.prepare(`UPDATE suggestions SET status = 'rejected' WHERE id = ?`).run(b.id);
    const { suggestions } = await app.client.json<{ suggestions: SuggestionRow[] }>(
      'GET',
      `/api/suggestions/trips/${trip.id}`,
    );
    expect(suggestions.map((s) => s.id)).toEqual([a.id]);
  });

  it('accepting add_item creates the item', async () => {
    const s = suggest('add_item', {
      day_date: '2030-01-11',
      kind: 'activity',
      title: 'Walk the old quarter',
      start_time: '10:00',
    });
    const res = await app.client.json<{ item: ItemRow }>('POST', `/api/suggestions/${s.id}/accept`);
    expect(res.item).toMatchObject({ title: 'Walk the old quarter', day_date: '2030-01-11' });
    expect(status(s.id)).toBe('accepted');
    expect((await app.client.send('POST', `/api/suggestions/${s.id}/accept`)).status).toBe(409);
  });

  it('accepting modify_item and move_item patches the target', async () => {
    const target = await newItem({ day_date: '2030-01-10', kind: 'activity', title: 'Museum' });
    const modify = suggest('modify_item', { notes: 'Go early' }, target.id);
    await app.client.json('POST', `/api/suggestions/${modify.id}/accept`);
    expect(item(target.id)).toMatchObject({ title: 'Museum', notes: 'Go early' });

    const move = suggest('move_item', { day_date: '2030-01-12' }, target.id);
    await app.client.json('POST', `/api/suggestions/${move.id}/accept`);
    expect(item(target.id)).toMatchObject({ title: 'Museum', day_date: '2030-01-12' });
  });

  it('accepting remove_item deletes the target, with attribution', async () => {
    const target = await newItem({ day_date: '2030-01-10', kind: 'note', title: 'Drop me' });
    const s = suggest('remove_item', {}, target.id);
    const res = await app.client.json<{ removed_item_id: number }>(
      'POST',
      `/api/suggestions/${s.id}/accept`,
    );
    expect(res.removed_item_id).toBe(target.id);
    expect(item(target.id)).toBeUndefined();
    const rows = app.db
      .prepare<[], AuditLogRow>(`SELECT * FROM audit_log WHERE action IN ('delete', 'accept')`)
      .all();
    expect(rows.map((r) => `${r.entity}:${r.action}`)).toEqual([
      'item:delete',
      'suggestion:accept',
    ]);
  });

  it('rejecting closes the card without touching the itinerary', async () => {
    const s = suggest('add_item', { day_date: '2030-01-11', kind: 'note', title: 'Nope' });
    await app.client.json('POST', `/api/suggestions/${s.id}/reject`);
    expect(status(s.id)).toBe('rejected');
    expect(app.db.prepare('SELECT * FROM items').all()).toEqual([]);
    expect((await app.client.send('POST', `/api/suggestions/${s.id}/reject`)).status).toBe(409);
  });

  it('edits a pending card, then applies the edited payload', async () => {
    const s = suggest('add_item', { day_date: '2030-01-11', kind: 'note', title: 'Draft' });
    const { suggestion } = await app.client.json<{ suggestion: SuggestionRow }>(
      'PATCH',
      `/api/suggestions/${s.id}`,
      { payload: { day_date: '2030-01-12', kind: 'note', title: 'Final' }, rationale: 'Edited.' },
    );
    expect(suggestion.rationale).toBe('Edited.');
    const res = await app.client.json<{ item: ItemRow }>('POST', `/api/suggestions/${s.id}/accept`);
    expect(res.item).toMatchObject({ title: 'Final', day_date: '2030-01-12' });
    expect((await app.client.send('PATCH', `/api/suggestions/${s.id}`, {})).status).toBe(409);
  });

  it('404s on an unknown card', async () => {
    for (const path of ['/api/suggestions/999/accept', '/api/suggestions/999/reject']) {
      expect((await app.client.send('POST', path)).status).toBe(404);
    }
    expect((await app.client.send('PATCH', '/api/suggestions/999', {})).status).toBe(404);
  });
});

describe('accepting a card checks its payload', () => {
  it('maps a model kind label onto the canonical set', async () => {
    const s = suggest('add_item', { day_date: '2030-01-11', kind: 'Dinner', title: 'Harbour' });
    const { item: created } = await app.client.json<{ item: ItemRow }>(
      'POST',
      `/api/suggestions/${s.id}/accept`,
    );
    expect(created.kind).toBe('meal');
  });

  it.each([
    ['no day_date', { kind: 'activity', title: 'Somewhere' }],
    ['no kind', { day_date: '2030-01-11', title: 'Somewhere' }],
    ['a number for a time', { day_date: '2030-01-11', kind: 'activity', start_time: 930 }],
    ['a url that is not one', { day_date: '2030-01-11', kind: 'activity', url: 'not a url' }],
  ])('refuses an add with %s, as JSON, and leaves the card pending', async (_, payload) => {
    const s = suggest('add_item', payload);
    const res = await app.client.send('POST', `/api/suggestions/${s.id}/accept`);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: 'Suggestion is not a valid item change' });
    expect(status(s.id)).toBe('pending');
    expect(app.db.prepare('SELECT COUNT(*) AS n FROM items').get()).toEqual({ n: 0 });
  });

  it('refuses a modify that would null a required field, and changes nothing', async () => {
    const target = await newItem({ day_date: '2030-01-11', kind: 'note', title: 'Keep me' });
    for (const payload of [{ title: null }, { day_date: null }, { start_time: 930 }]) {
      const s = suggest('modify_item', payload, target.id);
      expect((await app.client.send('POST', `/api/suggestions/${s.id}/accept`)).status).toBe(422);
    }
    expect(item(target.id)).toMatchObject({ title: 'Keep me', day_date: '2030-01-11' });
  });

  it('applies a valid modify, dropping keys that are not item fields', async () => {
    const target = await newItem({ day_date: '2030-01-11', kind: 'note', title: 'Old' });
    const s = suggest(
      'move_item',
      { day_date: '2030-01-12', kind: 'lunch', tags: ['x'] },
      target.id,
    );
    await app.client.json('POST', `/api/suggestions/${s.id}/accept`);
    expect(item(target.id)).toMatchObject({ day_date: '2030-01-12', kind: 'meal', title: 'Old' });
  });
});

describe('a card only touches its own trip', () => {
  it('never edits or deletes an item on another trip', async () => {
    const { trip: other } = await app.client.json<{ trip: TripRow }>(
      'POST',
      '/api/trips',
      { name: 'Destination B', start_date: '2031-05-01', end_date: '2031-05-02' },
      201,
    );
    const elsewhere = (
      await app.client.json<{ item: ItemRow }>(
        'POST',
        `/api/trips/${other.id}/items`,
        { day_date: '2031-05-01', kind: 'note', title: 'Not yours' },
        201,
      )
    ).item;
    const modify = suggest('modify_item', { title: 'Hijacked' }, elsewhere.id);
    const remove = suggest('remove_item', {}, elsewhere.id);
    const a = await app.client.json<{ item?: ItemRow }>(
      'POST',
      `/api/suggestions/${modify.id}/accept`,
    );
    const b = await app.client.json<{ removed_item_id?: number }>(
      'POST',
      `/api/suggestions/${remove.id}/accept`,
    );
    expect(a.item).toBeUndefined();
    expect(b.removed_item_id).toBeUndefined();
    expect(item(elsewhere.id)).toMatchObject({ title: 'Not yours', trip_id: other.id });
  });
});
