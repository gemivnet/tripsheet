import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AuditLogRow, ReferenceDocRow } from '../../src/types.js';
import { startApp } from '../helpers/http.js';

// Without a key the parse is never queued, so nothing here can reach a model.
delete process.env.ANTHROPIC_API_KEY;

type TestApp = Awaited<ReturnType<typeof startApp>>;
let app: TestApp;

beforeEach(async () => {
  app = await startApp(); // upload limit: 1024 bytes
});

afterEach(async () => {
  await app.stop();
});

const PDF = '%PDF-1.4\n% placeholder\n';

function form(
  fields: Record<string, string>,
  file?: { body: string; type: string; name: string },
): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  if (file) f.set('file', new Blob([file.body], { type: file.type }), file.name);
  return f;
}

const stored = (): string[] => readdirSync(join(app.dataDir, 'uploads'));

describe('uploads', () => {
  it('stores a PDF, lists it, serves it and deletes it', async () => {
    const res = await app.client.upload(
      '/api/uploads',
      form({ title: 'Sample' }, { body: PDF, type: 'application/pdf', name: 'sample.pdf' }),
    );
    expect(res.status).toBe(201);
    const { doc } = (await res.json()) as { doc: ReferenceDocRow };
    expect(doc).toMatchObject({ title: 'Sample', trip_id: null, parse_status: 'pending' });
    expect(stored()).toEqual([doc.stored_filename]);

    const { docs } = await app.client.json<{ docs: ReferenceDocRow[] }>(
      'GET',
      '/api/uploads?scope=library',
    );
    expect(docs.map((d) => d.id)).toEqual([doc.id]);
    const file = await app.client.send('GET', `/api/uploads/${doc.id}/file`);
    expect(file.headers.get('content-type')).toBe('application/pdf');
    expect(await file.text()).toBe(PDF);

    await app.client.json('DELETE', `/api/uploads/${doc.id}`);
    expect(stored()).toEqual([]);
    expect((await app.client.send('GET', `/api/uploads/${doc.id}`)).status).toBe(404);
    const audit = app.db
      .prepare<[], AuditLogRow>(`SELECT * FROM audit_log WHERE entity = 'doc'`)
      .all()
      .map((r) => r.action);
    expect(audit).toEqual(['create', 'delete']);
  });

  it('refuses a file that is not a PDF with a clear 415', async () => {
    const res = await app.client.upload(
      '/api/uploads',
      form({ title: 'Notes' }, { body: 'hello', type: 'text/plain', name: 'notes.txt' }),
    );
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'Only PDF uploads are accepted' });
    expect(stored()).toEqual([]);
  });

  it('refuses a PDF over the size limit with a clear 413 and keeps nothing', async () => {
    const res = await app.client.upload(
      '/api/uploads',
      form(
        { title: 'Big' },
        { body: PDF + 'x'.repeat(2048), type: 'application/pdf', name: 'big.pdf' },
      ),
    );
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: string }).error).toMatch(/upload limit/);
    expect(stored()).toEqual([]);
  });

  it('removes the stored file when the metadata is invalid', async () => {
    const res = await app.client.upload(
      '/api/uploads',
      form({ title: '' }, { body: PDF, type: 'application/pdf', name: 'untitled.pdf' }),
    );
    expect(res.status).toBe(400);
    expect(stored()).toEqual([]);
    expect(app.db.prepare('SELECT * FROM reference_docs').all()).toEqual([]);
  });

  it('needs a file', async () => {
    const res = await app.client.upload('/api/uploads', form({ title: 'Nothing' }));
    expect(res.status).toBe(400);
  });
});
