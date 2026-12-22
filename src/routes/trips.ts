import { Router } from 'express';
import { z } from 'zod';
// Type-only: erased at compile time, so puppeteer-core stays a lazy runtime import.
import type { Browser } from 'puppeteer-core';
import type { DB } from '../db/index.js';
import {
  ITEM_KINDS,
  type ItemKind,
  type ItemRow,
  type ReferenceDocRow,
  type TripRow,
} from '../types.js';
import { requireAuth, authed } from '../auth/middleware.js';
import { writeAudit } from '../audit.js';
import { defForKind, safeParseAttrs, KINDS, type DerivedFields } from '../itemKinds/index.js';
import { buildPdfHtml, type PdfMode } from './pdfTemplate.js';
import { reimportTrip } from '../ai/parsePdf.js';
import { generateUniqueTripSlug, looksLikeSlug } from '../slug.js';
import { addDays } from '../dates.js';

const TripBody = z.object({
  name: z.string().min(1).max(200),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  destination: z.string().max(200).nullable().optional(),
  goals: z.string().max(4000).nullable().optional(),
  notes: z.string().max(8000).nullable().optional(),
  default_tz: z.string().max(60).nullable().optional(),
});

const ItemFields = z.object({
  day_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  kind: z.enum(ITEM_KINDS as readonly [string, ...string[]]),
  title: z.string().max(300).optional(),
  start_time: z.string().max(20).nullable().optional(),
  end_time: z.string().max(20).nullable().optional(),
  location: z.string().max(300).nullable().optional(),
  url: z.url().max(1000).nullable().optional(),
  confirmation: z.string().max(200).nullable().optional(),
  hours: z.string().max(300).nullable().optional(),
  cost: z.string().max(60).nullable().optional(),
  notes: z.string().max(4000).nullable().optional(),
  sort_order: z.number().int().optional(),
  source_doc_id: z.number().int().positive().nullable().optional(),
  tz: z.string().max(60).nullable().optional(),
  end_tz: z.string().max(60).nullable().optional(),
  attributes: z.record(z.string(), z.unknown()).optional(),
});

export const ItemBody = ItemFields.extend({
  // Allowed empty so kinds with derivesTitle (flight, checkin, checkout, meal)
  // can be created without the user typing a title — applyDerivation fills it.
  // Falls back to the kind's label if derivation also produces nothing.
  title: z.string().max(300).optional().default(''),
});

// Built from ItemFields, never ItemBody.partial(): since zod 4 a .default() still fires
// inside .partial(), so every PATCH that left the title out (a notes edit, a drag to
// reorder, a time zone change) came through as title '' and blanked the item.
export const ItemPatch = ItemFields.partial();

/** Error text when a trip would end before it starts; such a trip has no days to show. */
const DATES_REVERSED = 'The trip ends before it starts';

type TripBodyT = z.infer<typeof TripBody>;
type ItemBodyT = z.infer<typeof ItemBody>;

export function tripsRouter(db: DB, uploadDir?: string): Router {
  const router = Router();
  router.use(requireAuth(db));

  const listTrips = db.prepare<[], TripRow>('SELECT * FROM trips ORDER BY start_date DESC');
  const getTrip = db.prepare<[number], TripRow>('SELECT * FROM trips WHERE id = ?');
  const getTripBySlug = db.prepare<[string], TripRow>('SELECT * FROM trips WHERE slug = ?');
  /**
   * Resolve `:id` route param. Numeric → look up by id. URL-safe slug
   * shape → look up by slug. Returns null when neither matches so the
   * caller can 404. Centralized here so /:id and /:id/* both accept a
   * slug equivalently.
   */
  const resolveTrip = (param: string): TripRow | null => {
    if (looksLikeSlug(param)) {
      const bySlug = getTripBySlug.get(param);
      if (bySlug) return bySlug;
    }
    const n = Number(param);
    if (Number.isFinite(n)) return getTrip.get(n) ?? null;
    return null;
  };
  const listItems = db.prepare<
    [number],
    ItemRow & { created_by_name: string | null; participant_ids_csv: string | null }
  >(
    `SELECT i.*,
            u.display_name AS created_by_name,
            (SELECT GROUP_CONCAT(participant_id) FROM item_participants WHERE item_id = i.id) AS participant_ids_csv
       FROM items i
       LEFT JOIN users u ON u.id = i.created_by
      WHERE i.trip_id = ?
      ORDER BY i.day_date, i.sort_order, i.id`,
  );
  const getItem = db.prepare<[number], ItemRow>('SELECT * FROM items WHERE id = ?');

  router.get('/', (_req, res) => {
    res.json({ trips: listTrips.all() });
  });

  router.get('/item-kinds', (_req, res) => {
    res.json({
      kinds: KINDS.map((k) => ({
        kind: k.kind,
        subtype: k.subtype,
        label: k.label,
        hint: k.hint ?? null,
        ownsTime: !!k.ownsTime,
        derivesTitle: !!k.derivesTitle,
        derivesLocation: !!k.derivesLocation,
        fields: k.fields,
      })),
    });
  });

  router.post('/', (req, res) => {
    const parsed = TripBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid trip payload', issues: parsed.error.issues });
      return;
    }
    if (parsed.data.end_date < parsed.data.start_date) {
      res.status(400).json({ error: DATES_REVERSED });
      return;
    }
    const userId = authed(req).user.id;
    const result = createTrip(db, parsed.data, userId);
    res.status(201).json({ trip: result });
  });

  router.get('/:id', (req, res) => {
    const trip = resolveTrip(req.params.id);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }
    const { id } = trip;
    const rawItems = listItems.all(id);
    const items = rawItems.map((r) => ({
      ...r,
      participant_ids: r.participant_ids_csv ? r.participant_ids_csv.split(',').map(Number) : [],
    }));
    const participants = db
      .prepare('SELECT * FROM participants WHERE trip_id = ? ORDER BY id')
      .all(id);
    res.json({ trip, items, participants });
  });

  router.get('/:id/export/pdf', (req, res) => {
    const trip = resolveTrip(req.params.id);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }
    const { id } = trip;
    const mode: PdfMode = req.query.mode === 'condensed' ? 'condensed' : 'per-day';
    const rawItems = listItems.all(id);

    void (async () => {
      // Declared out here so the finally can always close it: any throw after launch
      // (setContent, page.pdf) otherwise leaks a headless Chromium process per request.
      let browser: Browser | undefined;
      try {
        const { default: puppeteer } = await import('puppeteer-core');
        const executablePath =
          process.env.CHROMIUM_PATH ??
          (process.platform === 'darwin'
            ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
            : '/usr/bin/chromium-browser');

        const html = buildPdfHtml(trip, rawItems, mode);
        browser = await puppeteer.launch({
          executablePath,
          args: ['--no-sandbox', '--disable-setuid-sandbox'],
          headless: true,
        });
        const page = await browser.newPage();
        // The template is self-contained (inline CSS, no remote fonts or images), so
        // `load` is the whole wait. puppeteer 25 dropped the network-idle options here.
        await page.setContent(html, { waitUntil: 'load' });
        const pdf = await page.pdf({
          format: 'A4',
          printBackground: true,
          margin: { top: '0', right: '0', bottom: '0', left: '0' },
        });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', pdfDisposition(trip.name));
        res.send(pdf);
      } catch (err) {
        console.error('[PDF export]', err);
        res.status(500).json({ error: 'PDF generation failed' });
      } finally {
        await browser?.close().catch(() => {});
      }
    })();
  });

  router.post('/:id/reimport', (req, res) => {
    const trip = resolveTrip(req.params.id);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }
    if (!uploadDir) {
      res.status(500).json({ error: 'Upload directory not configured' });
      return;
    }
    const docId = Number(req.body?.doc_id);
    if (!Number.isFinite(docId)) {
      res.status(400).json({ error: 'doc_id is required' });
      return;
    }
    const doc = db
      .prepare<[number], ReferenceDocRow>('SELECT * FROM reference_docs WHERE id = ?')
      .get(docId);
    if (!doc) {
      res.status(404).json({ error: 'Doc not found' });
      return;
    }

    const userId = authed(req).user.id;
    void (async () => {
      try {
        const summary = await reimportTrip(db, trip, doc, uploadDir, userId);
        res.json({ ok: true, ...summary });
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error('[reimport]', msg);
        res.status(500).json({ error: 'Reimport failed', detail: msg });
      }
    })();
  });

  router.patch('/:id', (req, res) => {
    const trip = resolveTrip(req.params.id);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }
    const parsed = TripBody.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid patch', issues: parsed.error.issues });
      return;
    }
    const { start_date, end_date } = parsed.data;
    if (
      (start_date !== undefined || end_date !== undefined) &&
      (end_date ?? trip.end_date) < (start_date ?? trip.start_date)
    ) {
      res.status(400).json({ error: DATES_REVERSED });
      return;
    }
    const userId = authed(req).user.id;
    const updated = updateTrip(db, trip.id, parsed.data, userId, trip);
    res.json({ trip: updated });
  });

  router.delete('/:id/days/:date', (req, res) => {
    const { date } = req.params;
    const mode = req.query.mode === 'leave' ? 'leave' : 'shift';
    const trip = resolveTrip(req.params.id);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      res.status(400).json({ error: 'Invalid date' });
      return;
    }
    if (date < trip.start_date || date > trip.end_date) {
      res.status(400).json({ error: 'Date is outside the trip range' });
      return;
    }
    const userId = authed(req).user.id;
    const result = deleteDay(db, trip, date, mode, userId);
    res.json(result);
  });

  router.delete('/:id', (req, res) => {
    const trip = resolveTrip(req.params.id);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }
    const userId = authed(req).user.id;
    db.transaction(() => {
      db.prepare('DELETE FROM trips WHERE id = ?').run(trip.id);
      writeAudit(db, {
        user_id: userId,
        entity: 'trip',
        entity_id: trip.id,
        action: 'delete',
        diff: { before: trip },
      });
    })();
    res.json({ ok: true });
  });

  router.post('/:id/items', (req, res) => {
    const trip = resolveTrip(req.params.id);
    if (!trip) {
      res.status(404).json({ error: 'Trip not found' });
      return;
    }
    const parsed = ItemBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid item payload', issues: parsed.error.issues });
      return;
    }
    const userId = authed(req).user.id;
    const item = createItem(db, trip.id, parsed.data, userId);
    res.status(201).json({ item });
  });

  router.patch('/:id/items/:itemId', (req, res) => {
    const itemId = Number(req.params.itemId);
    const before = getItem.get(itemId);
    if (!before) {
      res.status(404).json({ error: 'Item not found' });
      return;
    }
    const parsed = ItemPatch.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid patch', issues: parsed.error.issues });
      return;
    }
    const userId = authed(req).user.id;
    const updated = updateItem(db, itemId, parsed.data, userId, before);
    res.json({ item: updated });
  });

  router.delete('/:id/items/:itemId', (req, res) => {
    const itemId = Number(req.params.itemId);
    const before = getItem.get(itemId);
    if (!before) {
      res.status(404).json({ error: 'Item not found' });
      return;
    }
    const userId = authed(req).user.id;
    db.transaction(() => {
      db.prepare('DELETE FROM items WHERE id = ?').run(itemId);
      writeAudit(db, {
        user_id: userId,
        entity: 'item',
        entity_id: itemId,
        action: 'delete',
        diff: { before },
      });
    })();
    res.json({ ok: true });
  });

  return router;
}

export function createTrip(db: DB, body: TripBodyT, userId: number): TripRow {
  const now = new Date().toISOString();
  const tx = db.transaction((): TripRow => {
    const slug = generateUniqueTripSlug(db);
    const info = db
      .prepare(
        'INSERT INTO trips (slug, name, start_date, end_date, destination, goals, notes, default_tz, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        slug,
        body.name,
        body.start_date,
        body.end_date,
        body.destination ?? null,
        body.goals ?? null,
        body.notes ?? null,
        body.default_tz ?? null,
        now,
        now,
      );
    const id = Number(info.lastInsertRowid);
    const row = db.prepare<[number], TripRow>('SELECT * FROM trips WHERE id = ?').get(id)!;
    writeAudit(db, {
      user_id: userId,
      entity: 'trip',
      entity_id: id,
      action: 'create',
      diff: { after: row },
    });
    return row;
  });
  return tx();
}

export function updateTrip(
  db: DB,
  id: number,
  patch: Partial<TripBodyT>,
  userId: number,
  before: TripRow,
): TripRow {
  const tx = db.transaction((): TripRow => {
    const next = {
      ...before,
      ...patch,
      updated_at: new Date().toISOString(),
    };
    db.prepare(
      'UPDATE trips SET name = ?, start_date = ?, end_date = ?, destination = ?, goals = ?, notes = ?, default_tz = ?, updated_at = ? WHERE id = ?',
    ).run(
      next.name,
      next.start_date,
      next.end_date,
      next.destination,
      next.goals,
      next.notes,
      next.default_tz,
      next.updated_at,
      id,
    );
    const after = db.prepare<[number], TripRow>('SELECT * FROM trips WHERE id = ?').get(id)!;
    writeAudit(db, {
      user_id: userId,
      entity: 'trip',
      entity_id: id,
      action: 'update',
      diff: { before, after },
    });
    return after;
  });
  return tx();
}

/**
 * Remove a single day from a trip. Two modes:
 *  - `shift` (default): delete the day's items, then move every later
 *    day back by one (day_date := day_date - 1) and shrink end_date by
 *    one. Use when the day was a "we don't want this day at all" extra.
 *  - `leave`: just delete the day's items; trip range unchanged. Use
 *    when the day was a typo or the user wants an empty placeholder.
 *
 * Special-cases the start day (advance start_date by one in `shift`
 * mode) and the end day (always shrink end_date). The only day of a trip
 * is emptied but kept, since a trip cannot end before it starts. All writes
 * happen in one transaction so the trip can never be left mid-shift.
 */
export function deleteDay(
  db: DB,
  trip: TripRow,
  date: string,
  mode: 'shift' | 'leave',
  userId: number,
): { ok: true; trip: TripRow; deleted_items: number; shifted_items: number } {
  return db.transaction(() => {
    const dayItems = db
      .prepare<[number, string], ItemRow>('SELECT * FROM items WHERE trip_id = ? AND day_date = ?')
      .all(trip.id, date);

    db.prepare('DELETE FROM items WHERE trip_id = ? AND day_date = ?').run(trip.id, date);
    for (const it of dayItems) {
      writeAudit(db, {
        user_id: userId,
        entity: 'item',
        entity_id: it.id,
        action: 'delete',
        diff: { before: it, via: 'delete_day' },
      });
    }

    let shifted = 0;
    let nextStart = trip.start_date;
    let nextEnd = trip.end_date;
    const onlyDay = trip.start_date === trip.end_date;
    if (mode === 'shift') {
      const later = db
        .prepare<[number], ItemRow>('SELECT * FROM items WHERE trip_id = ? ORDER BY day_date')
        .all(trip.id);
      const updateDay = db.prepare(
        'UPDATE items SET day_date = ?, attributes_json = ?, updated_at = ? WHERE id = ?',
      );
      const now = new Date().toISOString();
      for (const it of later) {
        // Dates kept in the attributes slide too, including the end of a stay or tour that
        // began before the deleted day.
        // A tour whose last day is the deleted one now ends the day before. An item that
        // moves takes all its dates along, also an arrival that is a day earlier than the
        // departure (a flight over the date line).
        const moves = it.day_date > date;
        const attrsJson = mapAttrDates(it.kind, it.attributes_json, (d) =>
          moves || d > date || (d === date && it.kind === 'package') ? addDays(d, -1) : d,
        );
        if (!moves && attrsJson === it.attributes_json) continue;
        updateDay.run(moves ? addDays(it.day_date, -1) : it.day_date, attrsJson, now, it.id);
        if (moves) shifted += 1;
      }
      // Shift mode always shortens at the END, whichever day was removed. Every later item
      // has just slid back one day, so advancing start_date instead would move the whole
      // trip out from under its own items: the item that landed on the old first day would
      // fall outside the range entirely and vanish from the day-enumerated timeline.
      if (!onlyDay) nextEnd = addDays(trip.end_date, -1);
    } else if (onlyDay) {
      // keep the one day, now empty
    } else if (date === trip.end_date) {
      nextEnd = addDays(trip.end_date, -1);
    } else if (date === trip.start_date) {
      nextStart = addDays(trip.start_date, 1);
    }

    let nextTrip = trip;
    if (nextStart !== trip.start_date || nextEnd !== trip.end_date) {
      nextTrip = updateTrip(
        db,
        trip.id,
        { start_date: nextStart, end_date: nextEnd },
        userId,
        trip,
      );
    }

    writeAudit(db, {
      user_id: userId,
      entity: 'trip',
      entity_id: trip.id,
      action: 'update',
      diff: { delete_day: date, mode, deleted_items: dayItems.length, shifted_items: shifted },
    });

    return {
      ok: true as const,
      trip: nextTrip,
      deleted_items: dayItems.length,
      shifted_items: shifted,
    };
  })();
}

/**
 * Apply per-kind derivation to fill in any base fields the user didn't
 * specify. The user's explicit value always wins; derive only fills
 * holes. Returns a fresh body — does not mutate the input.
 */
function applyDerivation(body: ItemBodyT): ItemBodyT {
  const def = defForKind(body.kind as ItemKind);
  const parsed = safeParseAttrs(body.kind as ItemKind, body.attributes ?? {});
  // Run the per-kind canonicalization pass before deriving so the values
  // we store and the values we display are always the normalized ones
  // (e.g. "Southwest" → "WN", "AA2364" → "AA 2364").
  const attrs = def.normalizeAttrs ? def.normalizeAttrs(parsed) : parsed;
  // Pass start_time so non-ownsTime kinds (e.g. activity) can derive end_time.
  const derived = def.derive ? def.derive(attrs, { start_time: body.start_time }) : {};
  // For kinds whose dedicated form fields are the canonical source of
  // truth (flight: airline + IATA codes; check-in: property name), the
  // derived value WINS over the body — there's only one place to type it.
  const overrideTime = !!def.ownsTime;
  const overrideTitle = !!def.derivesTitle;
  const overrideLocation = !!def.derivesLocation;
  // Title fallback chain: derived (when kind owns it) → user-typed →
  // derived (otherwise) → kind label. Empty strings collapse to nullish
  // so a blank input doesn't beat a real derived value.
  const userTitle = body.title?.trim() ? body.title.trim() : null;
  const derivedTitle = derived.title ?? null;
  const finalTitle = overrideTitle
    ? (derivedTitle ?? userTitle ?? def.label)
    : (userTitle ?? derivedTitle ?? def.label);
  return {
    ...body,
    attributes: attrs,
    title: finalTitle,
    day_date: (overrideTime && derived.day_date) || body.day_date,
    start_time: overrideTime
      ? (derived.start_time ?? body.start_time ?? null)
      : (body.start_time ?? derived.start_time ?? null),
    end_time: overrideTime
      ? (derived.end_time ?? body.end_time ?? null)
      : (body.end_time ?? derived.end_time ?? null),
    location: overrideLocation
      ? (derived.location ?? body.location ?? null)
      : (body.location ?? derived.location ?? null),
    hours: body.hours ?? derived.hours ?? null,
    cost: body.cost ?? derived.cost ?? null,
    tz: body.tz ?? derived.tz ?? null,
    end_tz: body.end_tz ?? derived.end_tz ?? null,
    // Migrate confirmation stored in attrs (old schema) to the base column.
    confirmation: body.confirmation ?? derived.confirmation ?? null,
  };
}

/**
 * Content-Disposition for a trip's PDF. The plain `filename` is ASCII only, so a
 * name with no ASCII letters at all (one written wholly in a non-Latin script) used to come
 * out as ".pdf", a hidden file on macOS and Linux. It now falls back to "trip",
 * and `filename*` carries the real name for browsers that read it (all current ones).
 */
export function pdfDisposition(tripName: string): string {
  const ascii =
    tripName
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '-')
      .slice(0, 60) || 'trip';
  // Drop what no filename can hold on Windows, plus control characters. Cut by code
  // point, not UTF-16 unit: half an emoji makes encodeURIComponent throw.
  const full =
    Array.from(
      // eslint-disable-next-line no-control-regex
      tripName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').trim(),
    )
      .slice(0, 120)
      .join('') || ascii;
  const encoded = encodeURIComponent(`${full}.pdf`).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}.pdf"; filename*=UTF-8''${encoded}`;
}

export function createItem(db: DB, tripId: number, body: ItemBodyT, userId: number): ItemRow {
  const merged = applyDerivation(body);
  merged.attributes = fillTimeAttrs(merged.kind as ItemKind, merged.attributes ?? {}, merged);
  const now = new Date().toISOString();
  const tx = db.transaction((): ItemRow => {
    const info = db
      .prepare(
        `INSERT INTO items (trip_id, day_date, kind, title, start_time, end_time, location, url, confirmation, hours, cost, notes, sort_order, created_by, source_doc_id, tz, end_tz, attributes_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        tripId,
        merged.day_date,
        merged.kind,
        merged.title,
        merged.start_time ?? null,
        merged.end_time ?? null,
        merged.location ?? null,
        merged.url ?? null,
        merged.confirmation ?? null,
        merged.hours ?? null,
        merged.cost ?? null,
        merged.notes ?? null,
        merged.sort_order ?? 0,
        userId,
        merged.source_doc_id ?? null,
        merged.tz ?? null,
        merged.end_tz ?? null,
        JSON.stringify(merged.attributes ?? {}),
        now,
        now,
      );
    const id = Number(info.lastInsertRowid);
    const row = db.prepare<[number], ItemRow>('SELECT * FROM items WHERE id = ?').get(id)!;
    writeAudit(db, {
      user_id: userId,
      entity: 'item',
      entity_id: id,
      action: 'create',
      diff: { after: row },
    });
    return row;
  });
  return tx();
}

/** An item's stored attributes; malformed ones read as empty. */
export function parseAttrs(json: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** What an activity's end used to be stored as when its start time was not HH:MM. */
export const BROKEN_TIME = 'NaN:NaN';

/** Attributes holding calendar dates of the item itself. */
const DATE_ATTRS: Partial<Record<ItemKind, string[]>> = {
  transit: ['departure_date', 'arrival_date'],
  package: ['end_date'],
};

/** Attributes that own the item's start and end time (the `ownsTime` kinds). */
const TIME_ATTRS: Partial<Record<ItemKind, { start: string; end?: string }>> = {
  transit: { start: 'departure_time', end: 'arrival_time' },
  checkin: { start: 'policy_time' },
  checkout: { start: 'policy_time' },
};

/**
 * Store the item's own times in the attributes that own them when those are empty (a time
 * typed in the Add form). The editor shows the time in the attribute's field, and clearing
 * that field could not be told apart from one that was never set.
 */
export function fillTimeAttrs(
  kind: ItemKind,
  attrs: Record<string, unknown>,
  times: { start_time?: string | null; end_time?: string | null },
): Record<string, unknown> {
  const owned = TIME_ATTRS[kind];
  if (!owned) return attrs;
  const out = { ...attrs };
  const fill = (key: string | undefined, time: string | null | undefined): void => {
    if (key && !out[key] && time && /^\d{2}:\d{2}$/.test(time)) out[key] = time;
  };
  fill(owned.start, times.start_time);
  fill(owned.end, times.end_time);
  return out;
}

/** Apply `fn` to every date an item stores in its attributes; other content is untouched. */
function mapAttrDates(kind: ItemKind, json: string, fn: (date: string) => string): string {
  const attrs = parseAttrs(json);
  let changed = false;
  for (const key of DATE_ATTRS[kind] ?? []) {
    const value = attrs[key];
    // An impossible date passes the attribute schema, which only checks its shape.
    if (typeof value !== 'string' || !Number.isFinite(Date.parse(`${value}T12:00:00Z`))) continue;
    const next = fn(value);
    if (next !== value) {
      attrs[key] = next;
      changed = true;
    }
  }
  return changed ? JSON.stringify(attrs) : json;
}

/**
 * Carry a change of day or time made on the item itself (a drag to another day, an AI card)
 * into the attributes that own those values. Without this the item kept its old dates
 * inside, and the next attribute edit or the derivation pass on boot moved it back.
 */
export function syncOwnedAttrs(before: ItemRow, next: ItemRow): string {
  let json = before.attributes_json;
  if (next.day_date !== before.day_date) {
    const day = (d: string): number => Date.parse(`${d}T12:00:00Z`) / 86_400_000;
    const moved = Math.round(day(next.day_date) - day(before.day_date));
    // day_date is only checked for its shape, so an impossible date gives no distance.
    if (Number.isFinite(moved)) json = mapAttrDates(next.kind, json, (d) => addDays(d, moved));
  }
  const owned = TIME_ATTRS[next.kind];
  if (!owned) return json;
  const attrs = parseAttrs(json);
  let changed = false;
  const carry = (key: string | undefined, was: string | null, now: string | null): void => {
    if (!key || was === now) return;
    // Text that is not HH:MM cannot live in the attribute; the item's own column keeps it.
    // (undefined drops the key when the attributes are written back.)
    const value = now && /^\d{2}:\d{2}$/.test(now) ? now : undefined;
    if (attrs[key] === value) return;
    attrs[key] = value;
    changed = true;
  };
  carry(owned.start, before.start_time, next.start_time);
  carry(owned.end, before.end_time, next.end_time);
  return changed ? JSON.stringify(attrs) : json;
}

/** What a kind derives from an item's stored attributes. */
function derivedFrom(kind: ItemKind, json: string, start: string | null): DerivedFields {
  return (
    defForKind(kind).derive?.(safeParseAttrs(kind, parseAttrs(json)), { start_time: start }) ?? {}
  );
}

/**
 * An end time a kind computes from other fields (an activity's start + duration, a
 * package's end-time attribute) has to follow those fields. updateItem only filled an
 * empty end time, so moving a 90-minute activity from 10:00 to 13:00 left it ending
 * at 11:30, which the timeline reads as running past midnight, and a new duration or
 * package end time never showed. When the stored end is the one the kind derived from
 * the previous state, recompute it from the new state; an end the user typed stays.
 */
function followDerivedEnd(before: ItemRow, next: ItemRow, nextAttrsJson: string): string | null {
  const def = defForKind(next.kind);
  if (!def.derive || def.ownsTime) return next.end_time;
  if (!before.end_time) {
    // An old start that was not HH:MM ("morning") gave no end to follow, so the first real
    // start fills it. Otherwise an empty end was left empty on purpose and stays so.
    const unusableStart = !!before.start_time && !/^\d{1,2}:\d{2}$/.test(before.start_time);
    return unusableStart
      ? (derivedFrom(next.kind, nextAttrsJson, next.start_time).end_time ?? null)
      : next.end_time;
  }
  const derivedEnd = (
    kind: ItemKind,
    attrsJson: string,
    start: string | null,
  ): string | null | undefined => derivedFrom(kind, attrsJson, start).end_time;
  if (derivedEnd(before.kind, before.attributes_json, before.start_time) !== before.end_time) {
    return next.end_time;
  }
  return derivedEnd(next.kind, nextAttrsJson, next.start_time) ?? next.end_time;
}

export function updateItem(
  db: DB,
  id: number,
  patch: Partial<ItemBodyT>,
  userId: number,
  before: ItemRow,
): ItemRow {
  const tx = db.transaction((): ItemRow => {
    // An end time once computed from a start that was not HH:MM; it counts as none.
    if (before.end_time === BROKEN_TIME) before = { ...before, end_time: null };
    const next: ItemRow = {
      ...before,
      ...(patch as Partial<ItemRow>),
      updated_at: new Date().toISOString(),
    };
    // For PATCH, derive only when attributes were touched — otherwise
    // the user's pre-existing top-level fields would get clobbered.
    let attrsJson: string;
    if (patch.attributes !== undefined) {
      const merged = applyDerivation({
        ...(next as unknown as ItemBodyT),
        attributes: patch.attributes,
      });
      attrsJson = JSON.stringify(merged.attributes ?? {});
      const def = defForKind(next.kind);
      // For kinds where the structured form is canonical (derivesTitle /
      // derivesLocation / ownsTime), the derived value wins on attribute
      // edits — that's the whole point of those flags. Otherwise fall
      // back to the existing "fill the hole" behavior.
      next.title = def.derivesTitle ? (merged.title ?? next.title) : next.title;
      next.start_time = def.ownsTime
        ? (merged.start_time ?? null)
        : (next.start_time ?? merged.start_time ?? null);
      next.end_time = def.ownsTime
        ? (merged.end_time ?? next.end_time ?? null)
        : (next.end_time ?? merged.end_time ?? null);
      next.day_date = def.ownsTime ? (merged.day_date ?? next.day_date) : next.day_date;
      next.location = def.derivesLocation
        ? (merged.location ?? next.location ?? null)
        : (next.location ?? merged.location ?? null);
      next.hours = next.hours ?? merged.hours ?? null;
      next.cost = next.cost ?? merged.cost ?? null;
      next.tz = next.tz ?? merged.tz ?? null;
      next.end_tz = next.end_tz ?? merged.end_tz ?? null;

      // The lines above only fill holes, so a value the old attributes had produced stayed
      // for good: a flight whose airport changed kept the first airport's time zone. Where
      // the stored value is the one the old attributes derive, take the new one instead; a
      // value the user typed over it stays.
      const was = derivedFrom(before.kind, before.attributes_json, before.start_time);
      const now = derivedFrom(next.kind, attrsJson, next.start_time);
      const follows = (key: 'tz' | 'end_tz' | 'hours' | 'cost' | 'start_time' | 'end_time') =>
        patch[key] === undefined && before[key] != null && before[key] === was[key];
      for (const key of ['tz', 'end_tz', 'hours', 'cost'] as const) {
        if (follows(key)) next[key] = now[key] ?? null;
      }
      if (def.ownsTime) {
        if (follows('start_time')) next.start_time = now.start_time ?? null;
        if (follows('end_time')) next.end_time = now.end_time ?? null;
      }
      if (
        def.derivesTitle &&
        !now.title &&
        patch.title === undefined &&
        before.title === was.title
      ) {
        next.title = def.label;
      }
    } else {
      attrsJson = syncOwnedAttrs(before, next);
    }
    // A new kind replaces the title the old kind had produced; a typed title stays.
    const kindDef = defForKind(next.kind);
    if (next.kind !== before.kind && kindDef.derivesTitle && patch.title === undefined) {
      const old = derivedFrom(before.kind, before.attributes_json, before.start_time).title;
      if (before.title === (old ?? defForKind(before.kind).label)) {
        next.title = derivedFrom(next.kind, attrsJson, next.start_time).title ?? kindDef.label;
      }
    }
    if (patch.end_time === undefined) {
      next.end_time = followDerivedEnd(before, next, attrsJson);
    }
    db.prepare(
      `UPDATE items SET day_date = ?, kind = ?, title = ?, start_time = ?, end_time = ?, location = ?, url = ?, confirmation = ?, hours = ?, cost = ?, notes = ?, sort_order = ?, tz = ?, end_tz = ?, attributes_json = ?, updated_at = ? WHERE id = ?`,
    ).run(
      next.day_date,
      next.kind,
      next.title,
      next.start_time,
      next.end_time,
      next.location,
      next.url,
      next.confirmation,
      next.hours,
      next.cost,
      next.notes,
      next.sort_order,
      next.tz,
      next.end_tz,
      attrsJson,
      next.updated_at,
      id,
    );
    const after = db.prepare<[number], ItemRow>('SELECT * FROM items WHERE id = ?').get(id)!;
    writeAudit(db, {
      user_id: userId,
      entity: 'item',
      entity_id: id,
      action: 'update',
      diff: { before, after },
    });
    return after;
  });
  return tx();
}
