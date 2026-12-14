import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import type { ItemRow, TripRow } from '../../src/types.js';
import { startApp } from '../helpers/http.js';

type TestApp = Awaited<ReturnType<typeof startApp>>;
interface Entry {
  kind: 'audit' | 'comment';
  created_at: string;
  entity: string | null;
  action: string | null;
  body: string | null;
}

let app: TestApp;

beforeEach(async () => {
  app = await startApp();
});

afterEach(async () => {
  await app.stop();
});

async function seed(): Promise<void> {
  const { trip } = await app.client.json<{ trip: TripRow }>(
    'POST',
    '/api/trips',
    { name: 'Destination A', start_date: '2030-01-01', end_date: '2030-01-02' },
    201,
  );
  const { item } = await app.client.json<{ item: ItemRow }>(
    'POST',
    `/api/trips/${trip.id}/items`,
    { day_date: '2030-01-01', kind: 'note', title: 'Pack light' },
    201,
  );
  await app.client.json(
    'POST',
    `/api/items/${item.id}/comments`,
    { body: 'Agreed, carry-on only.' },
    201,
  );
}

describe('GET /api/activity', () => {
  it('returns audit rows and comments together, newest first', async () => {
    await seed();
    const { activity } = await app.client.json<{ activity: Entry[] }>('GET', '/api/activity');

    expect(activity.map((e) => e.kind).sort()).toEqual(['audit', 'audit', 'audit', 'comment']);
    const times = activity.map((e) => e.created_at);
    expect([...times].sort().reverse()).toEqual(times);
    expect(activity.find((e) => e.kind === 'comment')?.body).toBe('Agreed, carry-on only.');
  });

  it('honours a valid limit and ignores a nonsense one', async () => {
    await seed();
    const one = await app.client.json<{ activity: Entry[] }>('GET', '/api/activity?limit=1');
    expect(one.activity).toHaveLength(1);
    for (const bad of ['-1', 'abc', '0']) {
      const res = await app.client.json<{ activity: Entry[] }>('GET', `/api/activity?limit=${bad}`);
      expect(res.activity).toHaveLength(4);
    }
  });
});
