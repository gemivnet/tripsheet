import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDb, openDb } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { buildServer } from '../src/server.js';
import type { Config } from '../src/config.js';

const ACCOUNT = { email: 'test@example.com', display_name: 'Person 1', password: 'correct horse' };
const TRIP = { name: 'Destination A', start_date: '2030-01-01', end_date: '2030-01-02' };

function makeConfig(trustProxy: number): Config {
  return {
    port: 0,
    allowed_emails: [ACCOUNT.email],
    trust_proxy: trustProxy,
    ai: { model: 'unused', thinking_budget_tokens: 0, max_suggestions: 1, max_web_searches: 0 },
    uploads: { max_bytes: 1024 },
  };
}

/** Minimal browser stand-in: keeps cookies and, unless told not to, echoes the CSRF token. */
class Client {
  readonly cookies = new Map<string, string>();

  constructor(private readonly base: string) {}

  get token(): string {
    return this.cookies.get('tripsheet_csrf') ?? '';
  }

  async send(
    method: string,
    path: string,
    body?: unknown,
    extra: Record<string, string> = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
      'x-csrf-token': this.token,
      ...extra,
    };
    const res = await fetch(this.base + path, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';')[0] ?? '';
      const at = pair.indexOf('=');
      const name = pair.slice(0, at);
      const value = pair.slice(at + 1);
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    return res;
  }
}

let server: Server;
let base: string;
let dataDir: string;

async function start(trustProxy = 0): Promise<void> {
  const db = openDb(':memory:');
  migrate(db);
  const app = buildServer({
    db,
    config: makeConfig(trustProxy),
    dataDir,
    webDir: join(dataDir, 'no-web'),
    sessionSecret: 'x'.repeat(32),
  });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function stop(): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'tripsheet-test-'));
});

afterEach(async () => {
  await stop();
  rmSync(dataDir, { recursive: true, force: true });
});

/** A client that has loaded the app (so it holds a token) and created the account. */
async function signedIn(): Promise<Client> {
  const client = new Client(base);
  await client.send('GET', '/api/auth/me');
  const res = await client.send('POST', '/api/auth/signup', ACCOUNT);
  expect(res.status).toBe(201);
  return client;
}

describe('CSRF protection', () => {
  it('hands out a token on a safe request, even an unauthenticated one', async () => {
    await start();
    const client = new Client(base);
    const res = await client.send('GET', '/api/auth/me');
    expect(res.status).toBe(401);
    expect(client.token).toHaveLength(43);
    expect(client.cookies.has('tripsheet_session')).toBe(true);
  });

  it('keeps the health check free of cookies', async () => {
    await start();
    const res = await fetch(`${base}/api/health`);
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it('rejects an unsafe request with a missing or wrong token', async () => {
    await start();
    const client = await signedIn();
    for (const token of ['', 'nope', 'A'.repeat(43)]) {
      const res = await client.send('POST', '/api/trips', TRIP, { 'x-csrf-token': token });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { code: string }).code).toBe('csrf');
    }
    const list = await client.send('GET', '/api/trips');
    expect(((await list.json()) as { trips: unknown[] }).trips).toEqual([]);
  });

  it("rejects another session's token", async () => {
    await start();
    const client = await signedIn();
    const stranger = new Client(base);
    await stranger.send('GET', '/api/auth/me');
    const res = await client.send('POST', '/api/trips', TRIP, { 'x-csrf-token': stranger.token });
    expect(res.status).toBe(403);
  });

  it('rejects a request that has no session at all', async () => {
    await start();
    const res = await new Client(base).send('POST', '/api/auth/login', ACCOUNT);
    expect(res.status).toBe(403);
  });

  it('accepts the matching token on every unsafe method', async () => {
    await start();
    const client = await signedIn();
    const created = await client.send('POST', '/api/trips', TRIP);
    expect(created.status).toBe(201);
    const { trip } = (await created.json()) as { trip: { id: number } };
    expect((await client.send('PATCH', `/api/trips/${trip.id}`, { name: 'B' })).status).toBe(200);
    expect((await client.send('DELETE', `/api/trips/${trip.id}`)).status).toBe(200);
  });

  it('rotates the token on sign-up, sign-out and sign-in', async () => {
    await start();
    const client = new Client(base);
    await client.send('GET', '/api/auth/me');
    const anonymous = client.token;

    await client.send('POST', '/api/auth/signup', ACCOUNT);
    const afterSignup = client.token;
    expect(afterSignup).not.toBe(anonymous);
    const stale = await client.send('POST', '/api/trips', TRIP, { 'x-csrf-token': anonymous });
    expect(stale.status).toBe(403);

    expect((await client.send('POST', '/api/auth/logout')).status).toBe(200);
    expect(client.token).not.toBe(afterSignup);
    expect((await client.send('GET', '/api/auth/me')).status).toBe(401);

    // The token issued by sign-out is usable straight away.
    expect((await client.send('POST', '/api/auth/login', ACCOUNT)).status).toBe(200);
    expect((await client.send('POST', '/api/trips', TRIP)).status).toBe(201);
  });
});

describe('rate limiting', () => {
  it('applies the request limit to API and non-API paths alike', async () => {
    await start();
    for (const path of ['/api/health', '/anything']) {
      const res = await fetch(base + path);
      expect(res.headers.get('ratelimit-policy')).toContain('q=1000');
    }
  });

  it('blocks sign-in after repeated failures', async () => {
    await start();
    const client = await signedIn();
    const wrong = { email: ACCOUNT.email, password: 'wrong' };
    for (let i = 0; i < 20; i++) {
      expect((await client.send('POST', '/api/auth/login', wrong)).status).toBe(401);
    }
    expect((await client.send('POST', '/api/auth/login', wrong)).status).toBe(429);
    expect((await client.send('POST', '/api/auth/login', ACCOUNT)).status).toBe(429);
  });

  it('does not count successful sign-ins', async () => {
    await start();
    const client = await signedIn();
    for (let i = 0; i < 25; i++) {
      expect((await client.send('POST', '/api/auth/login', ACCOUNT)).status).toBe(200);
    }
  });

  it('separates clients behind a trusted proxy', async () => {
    await start(1);
    const client = new Client(base);
    await client.send('GET', '/api/auth/me');
    const wrong = { email: ACCOUNT.email, password: 'wrong' };
    const from = (ip: string): Promise<Response> =>
      client.send('POST', '/api/auth/login', wrong, { 'x-forwarded-for': ip });

    for (let i = 0; i < 20; i++) await from('192.0.2.1');
    expect((await from('192.0.2.1')).status).toBe(429);
    expect((await from('192.0.2.2')).status).toBe(401);
  });
});
