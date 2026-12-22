import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { DB } from '../db/index.js';
import type { Config } from '../config.js';
import type { ReferenceDocRow, ReferenceItemRow } from '../types.js';
import { requireAuth, authed } from '../auth/middleware.js';
import { writeAudit } from '../audit.js';
import { queueParse } from '../ai/parsePdf.js';

const UploadMeta = z.object({
  title: z.string().min(1).max(200),
  trip_id: z.coerce.number().int().positive().nullable().optional(),
});

/** A file that is not a PDF, refused by the upload filter. */
class NotPdfError extends Error {
  constructor() {
    super('Only PDF uploads are accepted');
    this.name = 'NotPdfError';
  }
}

export function uploadsRouter(db: DB, config: Config, dataDir: string): Router {
  const uploadDir = join(dataDir, 'uploads');
  mkdirSync(uploadDir, { recursive: true });

  const storage = multer.diskStorage({
    destination: uploadDir,
    filename: (_req, file, cb) => {
      const ext = extname(file.originalname).toLowerCase() || '.pdf';
      cb(null, `${randomUUID()}${ext}`);
    },
  });
  // Browsers send the file name as UTF-8; multer reads it as latin1 unless told. The option
  // is documented by multer but missing from its type package.
  const charset = { defParamCharset: 'utf8' };
  const upload = multer({
    ...charset,
    storage,
    limits: { fileSize: config.uploads.max_bytes },
    fileFilter: (_req, file, cb) => {
      if (file.mimetype !== 'application/pdf') {
        cb(new NotPdfError());
        return;
      }
      cb(null, true);
    },
  });

  /**
   * multer reports a rejected or oversized file by passing an error to next(), which
   * Express turned into a bare 500 page that the upload dialog then showed as raw HTML.
   * Answer those two with JSON and a status that says what went wrong.
   */
  const receiveFile: RequestHandler = (req, res, next) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (err instanceof NotPdfError) {
        res.status(415).json({ error: err.message });
        return;
      }
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        const mb = Math.floor(config.uploads.max_bytes / (1024 * 1024));
        res.status(413).json({ error: `PDF is larger than the ${mb} MB upload limit` });
        return;
      }
      next(err);
    });
  };

  /**
   * Delete a file multer just stored. `req.file` comes off the request, so the path is
   * rebuilt inside the upload directory and anything that would land outside it is left
   * alone rather than trusted.
   */
  const removeStored = (filename: string): void => {
    const root = resolve(uploadDir);
    const target = resolve(root, filename);
    if (!target.startsWith(root + sep)) return;
    rmSync(target, { force: true });
  };

  const router = Router();
  router.use(requireAuth(db));

  // `scope=library` → only trip_id IS NULL
  // `scope=trip&trip_id=N` → only trip_id = N
  // no params → every doc
  router.get('/', (req, res) => {
    const scope = typeof req.query.scope === 'string' ? req.query.scope : null;
    if (scope === 'library') {
      const docs = db
        .prepare<
          [],
          ReferenceDocRow
        >(`SELECT * FROM reference_docs WHERE trip_id IS NULL ORDER BY uploaded_at DESC`)
        .all();
      res.json({ docs });
      return;
    }
    if (scope === 'trip') {
      const tripId = Number(req.query.trip_id);
      if (!Number.isFinite(tripId) || tripId <= 0) {
        res.status(400).json({ error: 'trip_id query param required when scope=trip' });
        return;
      }
      const docs = db
        .prepare<
          [number],
          ReferenceDocRow
        >(`SELECT * FROM reference_docs WHERE trip_id = ? ORDER BY uploaded_at DESC`)
        .all(tripId);
      res.json({ docs });
      return;
    }
    const docs = db
      .prepare<[], ReferenceDocRow>('SELECT * FROM reference_docs ORDER BY uploaded_at DESC')
      .all();
    res.json({ docs });
  });

  router.get('/:id/file', (req, res) => {
    const id = Number(req.params.id);
    const doc = db
      .prepare<[number], ReferenceDocRow>('SELECT * FROM reference_docs WHERE id = ?')
      .get(id);
    if (!doc) {
      res.status(404).json({ error: 'Doc not found' });
      return;
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${encodeURIComponent(doc.source_filename)}"`,
    );
    // sendFile requires an absolute path unless `root` is given; uploadDir is relative in
    // local dev, which threw. `root` also confines the send to that directory.
    res.sendFile(doc.stored_filename, { root: resolve(uploadDir) });
  });

  router.get('/:id', (req, res) => {
    const id = Number(req.params.id);
    const doc = db
      .prepare<[number], ReferenceDocRow>('SELECT * FROM reference_docs WHERE id = ?')
      .get(id);
    if (!doc) {
      res.status(404).json({ error: 'Doc not found' });
      return;
    }
    const items = db
      .prepare<
        [number],
        ReferenceItemRow
      >('SELECT * FROM reference_items WHERE doc_id = ? ORDER BY day_offset, id')
      .all(id);
    res.json({ doc, items });
  });

  router.post('/', receiveFile, (req, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'No file uploaded' });
      return;
    }
    const parsed = UploadMeta.safeParse(req.body);
    if (!parsed.success) {
      // multer has already written the file. Left there, the boot scan would find an
      // untracked PDF on the next restart and import it into the library after all.
      removeStored(req.file.filename);
      res.status(400).json({ error: 'Invalid upload metadata', issues: parsed.error.issues });
      return;
    }
    // An unknown trip would fail the foreign key as a bare 500 and leave the file behind.
    if (
      parsed.data.trip_id != null &&
      !db.prepare('SELECT 1 FROM trips WHERE id = ?').get(parsed.data.trip_id)
    ) {
      removeStored(req.file.filename);
      res.status(404).json({ error: 'Trip not found' });
      return;
    }
    const userId = authed(req).user.id;
    const now = new Date().toISOString();
    const doc = db.transaction((): ReferenceDocRow => {
      const info = db
        .prepare(
          `INSERT INTO reference_docs (trip_id, title, kind, source_filename, stored_filename, parse_status, uploaded_by, uploaded_at)
           VALUES (?, ?, 'other', ?, ?, 'pending', ?, ?)`,
        )
        .run(
          parsed.data.trip_id ?? null,
          parsed.data.title,
          req.file!.originalname,
          req.file!.filename,
          userId,
          now,
        );
      const id = Number(info.lastInsertRowid);
      const row = db
        .prepare<[number], ReferenceDocRow>('SELECT * FROM reference_docs WHERE id = ?')
        .get(id)!;
      writeAudit(db, {
        user_id: userId,
        entity: 'doc',
        entity_id: id,
        action: 'create',
        diff: { after: { id: row.id, title: row.title, trip_id: row.trip_id } },
      });
      return row;
    })();

    queueParse(db, doc, uploadDir);
    res.status(201).json({ doc });
  });

  /**
   * Hard-delete a reference doc: drop its parsed_items, unlink any
   * items that pointed at it (set source_doc_id = NULL), drop the
   * suggestions still in the swipe deck, remove the row, and rm the
   * file from disk. If a parse is still running, the worker's eventual
   * UPDATE will silently no-op once the row is gone.
   */
  router.delete('/:id', (req, res) => {
    const id = Number(req.params.id);
    const doc = db
      .prepare<[number], ReferenceDocRow>('SELECT * FROM reference_docs WHERE id = ?')
      .get(id);
    if (!doc) {
      res.status(404).json({ error: 'Doc not found' });
      return;
    }
    const userId = authed(req).user.id;
    db.transaction(() => {
      db.prepare('DELETE FROM reference_items WHERE doc_id = ?').run(id);
      db.prepare(`UPDATE items SET source_doc_id = NULL WHERE source_doc_id = ?`).run(id);
      // json_extract, not LIKE: '%"source_doc_id":1%' also matched docs 10-19, 100-199 and
      // so on, so deleting one doc threw away other documents' pending import cards.
      db.prepare(
        `DELETE FROM suggestions
          WHERE status = 'pending'
            AND json_valid(payload_json)
            AND json_extract(payload_json, '$.source_doc_id') = ?`,
      ).run(id);
      db.prepare('DELETE FROM reference_docs WHERE id = ?').run(id);
      writeAudit(db, {
        user_id: userId,
        entity: 'doc',
        entity_id: id,
        action: 'delete',
        diff: { before: { id: doc.id, title: doc.title, trip_id: doc.trip_id } },
      });
    })();
    try {
      rmSync(join(uploadDir, doc.stored_filename));
    } catch {
      /* already gone */
    }
    res.json({ ok: true });
  });

  return router;
}
