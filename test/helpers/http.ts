import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDb, openDb, type DB } from '../../src/db/index.js';
import { migrate } from '../../src/db/migrate.js';
import { buildServer } from '../../src/server.js';
import type { Config } from '../../src/config.js';

export const ACCOUNT = {
  email: 'test@example.com',
  display_name: 'Person 1',
  password: 'correct horse',
};

/** Minimal browser stand-in: keeps cookies and echoes the CSRF token. */
export class Client {
  readonly cookies = new Map<string, string>();

  constructor(private readonly base: string) {}

  async send(method: string, path: string, body?: unknown): Promise<Response> {
    const res = await fetch(this.base + path, {
      method,
      headers: {
        'content-type': 'application/json',
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        'x-csrf-token': this.cookies.get('tripsheet_csrf') ?? '',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';')[0] ?? '';
      const at = pair.indexOf('=');
      const value = pair.slice(at + 1);
      if (value) this.cookies.set(pair.slice(0, at), value);
      else this.cookies.delete(pair.slice(0, at));
    }
    return res;
  }

  /** POST a multipart form, as the upload dialog does. */
  async upload(path: string, form: FormData): Promise<Response> {
    return fetch(this.base + path, {
      method: 'POST',
      headers: {
        cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        'x-csrf-token': this.cookies.get('tripsheet_csrf') ?? '',
      },
      body: form,
    });
  }

  /** Send and parse the JSON reply, failing loudly on an unexpected status. */
  async json<T>(method: string, path: string, body?: unknown, status = 200): Promise<T> {
    const res = await this.send(method, path, body);
    const text = await res.text();
    if (res.status !== status) {
      throw new Error(`${method} ${path}: expected ${status}, got ${res.status}: ${text}`);
    }
    return JSON.parse(text) as T;
  }
}

export interface TestApp {
  db: DB;
  dataDir: string;
  client: Client;
  stop: () => Promise<void>;
}

/** Start the real app on an in-memory DB and return a signed-in client. */
export async function startApp(): Promise<TestApp> {
  const dataDir = mkdtempSync(join(tmpdir(), 'tripsheet-test-'));
  const db = openDb(':memory:');
  migrate(db);
  const config: Config = {
    port: 0,
    allowed_emails: [ACCOUNT.email],
    trust_proxy: 0,
    ai: { model: 'unused', thinking_budget_tokens: 0, max_suggestions: 1, max_web_searches: 0 },
    uploads: { max_bytes: 1024 },
  };
  const app = buildServer({
    db,
    config,
    dataDir,
    webDir: join(dataDir, 'no-web'),
    sessionSecret: 'x'.repeat(32),
  });
  const server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const client = new Client(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  await client.send('GET', '/api/auth/me');
  await client.json('POST', '/api/auth/signup', ACCOUNT, 201);
  return {
    db,
    dataDir,
    client,
    stop: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      closeDb();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
