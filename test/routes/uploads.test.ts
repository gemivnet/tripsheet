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

  it("deleting a doc drops only that doc's pending import cards", async () => {
    const userId = app.db.prepare<[], { id: number }>('SELECT id FROM users').get()!.id;
    const trip = app.db
      .prepare(
        `INSERT INTO trips (name, start_date, end_date, created_at, updated_at)
         VALUES ('Destination A', '2030-01-01', '2030-01-02', 'now', 'now')`,
      )
      .run();
    const tripId = Number(trip.lastInsertRowid);
    const addDoc = (n: number): number =>
      Number(
        app.db
          .prepare(
            `INSERT INTO reference_docs (id, trip_id, title, kind, source_filename, stored_filename, parse_status, uploaded_by, uploaded_at)
             VALUES (?, ?, 'Doc', 'other', 'd.pdf', ?, 'complete', ?, 'now')`,
          )
          .run(n, tripId, `d${n}.pdf`, userId).lastInsertRowid,
      );
    const card = (docId: number, status = 'pending'): void => {
      app.db
        .prepare(
          `INSERT INTO suggestions (trip_id, batch_id, kind, payload_json, rationale, status, created_at)
           VALUES (?, 'b', 'add_item', ?, 'Imported.', ?, 'now')`,
        )
        .run(tripId, JSON.stringify({ title: 'x', source_doc_id: docId }), status);
    };
    for (const n of [1, 12, 100]) addDoc(n);
    card(1);
    card(1, 'accepted');
    card(12);
    card(100);

    await app.client.json('DELETE', '/api/uploads/1');

    const left = app.db
      .prepare<
        [],
        { status: string; doc: number }
      >(`SELECT status, json_extract(payload_json, '$.source_doc_id') AS doc FROM suggestions ORDER BY id`)
      .all();
    expect(left).toEqual([
      { status: 'accepted', doc: 1 },
      { status: 'pending', doc: 12 },
      { status: 'pending', doc: 100 },
    ]);
  });

  it('refuses a trip that does not exist and keeps no file', async () => {
    const res = await app.client.upload(
      '/api/uploads',
      form(
        { title: 'Sample', trip_id: '999' },
        { body: PDF, type: 'application/pdf', name: 'sample.pdf' },
      ),
    );
    expect(res.status).toBe(404);
    expect(stored()).toEqual([]);
  });

  it('keeps a non-ASCII file name intact', async () => {
    const res = await app.client.upload(
      '/api/uploads',
      form({ title: 'Sample' }, { body: PDF, type: 'application/pdf', name: 'café.pdf' }),
    );
    const { doc } = (await res.json()) as { doc: ReferenceDocRow };
    expect(doc.source_filename).toBe('café.pdf');
  });
});
