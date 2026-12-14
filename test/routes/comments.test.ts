import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import type { ItemRow, TripRow } from '../../src/types.js';
import { ACCOUNT, Client, startApp } from '../helpers/http.js';

type TestApp = Awaited<ReturnType<typeof startApp>>;
let app: TestApp;

beforeEach(async () => {
  app = await startApp();
});

afterEach(async () => {
  await app.stop();
});

async function newItem(): Promise<ItemRow> {
  const { trip } = await app.client.json<{ trip: TripRow }>(
    'POST',
    '/api/trips',
    { name: 'Destination A', start_date: '2030-01-01', end_date: '2030-01-02' },
    201,
  );
  return (
    await app.client.json<{ item: ItemRow }>(
      'POST',
      `/api/trips/${trip.id}/items`,
      { day_date: '2030-01-01', kind: 'note', title: 'Pack light' },
      201,
    )
  ).item;
}

describe('comments', () => {
  it('adds comments to an item and lists them oldest first with the author', async () => {
    const item = await newItem();
    for (const body of ['First.', 'Second.']) {
      await app.client.json('POST', `/api/items/${item.id}/comments`, { body }, 201);
    }
    const { comments } = await app.client.json<{
      comments: { body: string; author_name: string }[];
    }>('GET', `/api/items/${item.id}/comments`);
    expect(comments.map((c) => [c.body, c.author_name])).toEqual([
      ['First.', 'Person 1'],
      ['Second.', 'Person 1'],
    ]);
  });

  it('refuses an empty comment or an unknown item', async () => {
    const item = await newItem();
    expect(
      (await app.client.send('POST', `/api/items/${item.id}/comments`, { body: '' })).status,
    ).toBe(400);
    expect((await app.client.send('POST', '/api/items/999/comments', { body: 'Hi' })).status).toBe(
      404,
    );
  });
});

describe('auth', () => {
  it('logs out, refuses a bad password, and logs back in', async () => {
    await app.client.json('POST', '/api/auth/logout');
    expect((await app.client.send('GET', '/api/trips')).status).toBe(401);
    const wrong = await app.client.send('POST', '/api/auth/login', {
      email: ACCOUNT.email,
      password: 'not it',
    });
    expect(wrong.status).toBe(401);
    const { user } = await app.client.json<{ user: { email: string } }>('POST', '/api/auth/login', {
      email: ACCOUNT.email.toUpperCase(),
      password: ACCOUNT.password,
    });
    expect(user.email).toBe(ACCOUNT.email);
    expect((await app.client.send('GET', '/api/trips')).status).toBe(200);
  });

  it('only lets allowed, new emails sign up', async () => {
    const stranger = new Client((app.client as unknown as { base: string }).base);
    await stranger.send('GET', '/api/auth/me');
    const blocked = await stranger.send('POST', '/api/auth/signup', {
      ...ACCOUNT,
      email: 'someone@example.com',
    });
    expect(blocked.status).toBe(403);
    const again = await stranger.send('POST', '/api/auth/signup', ACCOUNT);
    expect(again.status).toBe(409);
    expect((await stranger.send('POST', '/api/auth/signup', { email: 'x' })).status).toBe(400);
  });

  it('drops a session whose user no longer exists', async () => {
    app.db.prepare('DELETE FROM users').run();
    expect((await app.client.send('GET', '/api/auth/me')).status).toBe(401);
  });
});
