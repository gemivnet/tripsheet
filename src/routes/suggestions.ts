import { Router } from 'express';
import { z } from 'zod';
import type { DB } from '../db/index.js';
import type { ItemRow, SuggestionRow } from '../types.js';
import { requireAuth, authed } from '../auth/middleware.js';
import { writeAudit } from '../audit.js';
import {
  createItem,
  ItemBody,
  ItemPatch,
  parseAttrs,
  syncOwnedAttrs,
  updateItem,
} from './trips.js';
import { normalizeItemKind } from '../itemKinds/index.js';

const SuggestionPatch = z.object({
  payload: z.record(z.string(), z.unknown()).optional(),
  rationale: z.string().max(4000).optional(),
});

export function suggestionsRouter(db: DB): Router {
  const router = Router();
  router.use(requireAuth(db));

  const listPending = db.prepare<[number], SuggestionRow>(
    `SELECT * FROM suggestions WHERE trip_id = ? AND status = 'pending' ORDER BY created_at DESC, id DESC`,
  );
  const getSuggestion = db.prepare<[number], SuggestionRow>(
    'SELECT * FROM suggestions WHERE id = ?',
  );

  router.get('/trips/:tripId', (req, res) => {
    const tripId = Number(req.params.tripId);
    res.json({ suggestions: listPending.all(tripId) });
  });

  router.post('/:id/accept', (req, res) => {
    const id = Number(req.params.id);
    const s = getSuggestion.get(id);
    if (!s) {
      res.status(404).json({ error: 'Suggestion not found' });
      return;
    }
    if (s.status !== 'pending') {
      res.status(409).json({ error: `Already ${s.status}` });
      return;
    }
    const checked = checkPayload(s);
    if (!checked.ok) {
      // The card stays pending, so it can be edited and accepted again, or dismissed.
      res
        .status(422)
        .json({ error: 'Suggestion is not a valid item change', issues: checked.issues });
      return;
    }
    const userId = authed(req).user.id;
    const result = applySuggestion(db, s, userId, checked.payload);
    res.json(result);
  });

  router.patch('/:id', (req, res) => {
    const id = Number(req.params.id);
    const s = getSuggestion.get(id);
    if (!s) {
      res.status(404).json({ error: 'Suggestion not found' });
      return;
    }
    if (s.status !== 'pending') {
      res.status(409).json({ error: `Cannot edit ${s.status} suggestion` });
      return;
    }
    const parsed = SuggestionPatch.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid patch', issues: parsed.error.issues });
      return;
    }
    const userId = authed(req).user.id;
    const nextPayload = parsed.data.payload ? JSON.stringify(parsed.data.payload) : s.payload_json;
    const nextRationale = parsed.data.rationale ?? s.rationale;
    db.transaction(() => {
      db.prepare(`UPDATE suggestions SET payload_json = ?, rationale = ? WHERE id = ?`).run(
        nextPayload,
        nextRationale,
        id,
      );
      writeAudit(db, {
        user_id: userId,
        entity: 'suggestion',
        entity_id: id,
        action: 'update',
        diff: {
          before: { payload_json: s.payload_json, rationale: s.rationale },
          after: { payload_json: nextPayload, rationale: nextRationale },
        },
      });
    })();
    const updated = getSuggestion.get(id)!;
    res.json({ suggestion: updated });
  });

  router.post('/:id/reject', (req, res) => {
    const id = Number(req.params.id);
    const s = getSuggestion.get(id);
    if (!s) {
      res.status(404).json({ error: 'Suggestion not found' });
      return;
    }
    if (s.status !== 'pending') {
      res.status(409).json({ error: `Already ${s.status}` });
      return;
    }
    const userId = authed(req).user.id;
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(
        `UPDATE suggestions SET status = 'rejected', decided_by = ?, decided_at = ? WHERE id = ?`,
      ).run(userId, now, id);
      writeAudit(db, {
        user_id: userId,
        entity: 'suggestion',
        entity_id: id,
        action: 'reject',
      });
    })();
    res.json({ ok: true });
  });

  return router;
}

/**
 * Apply an accepted suggestion: mutate the itinerary according to its kind,
 * then flip the suggestion's status. All DB writes (itinerary mutation +
 * suggestion update + audit entries) run in a single transaction so a
 * partial application is impossible.
 */
export interface AcceptResult {
  ok: true;
  item?: ItemRow;
  removed_item_id?: number;
}

type CheckedPayload =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; issues: z.core.$ZodIssue[] };

/**
 * Validate a card's payload with the same schemas the item routes use. Cards are
 * written by a model, and accepting one used to hand the raw payload to
 * createItem/updateItem: a kind like "dinner" was stored as is, a number landed
 * in a time column, and a missing day_date or kind was a 500. Kind labels are
 * mapped the way the PDF import maps them before checking.
 */
export function checkPayload(suggestion: SuggestionRow): CheckedPayload {
  if (
    suggestion.kind === 'add_item' ||
    suggestion.kind === 'modify_item' ||
    suggestion.kind === 'move_item'
  ) {
    let raw: unknown;
    try {
      raw = JSON.parse(suggestion.payload_json);
    } catch {
      raw = null;
    }
    if (raw && typeof raw === 'object' && typeof (raw as { kind?: unknown }).kind === 'string') {
      raw = { ...raw, kind: normalizeItemKind((raw as { kind: string }).kind) };
    }
    const parsed = (suggestion.kind === 'add_item' ? ItemBody : ItemPatch).safeParse(raw);
    return parsed.success
      ? { ok: true, payload: parsed.data }
      : { ok: false, issues: parsed.error.issues };
  }
  return { ok: true, payload: {} };
}

export function applySuggestion(
  db: DB,
  suggestion: SuggestionRow,
  userId: number,
  payload: Record<string, unknown>,
): AcceptResult {
  const now = new Date().toISOString();

  // The target id comes from the model. Only ever touch an item on the card's own
  // trip: a wrong id used to edit or delete an item on another trip.
  const targetOnTrip = (itemId: number): ItemRow | undefined =>
    db
      .prepare<[number, number], ItemRow>('SELECT * FROM items WHERE id = ? AND trip_id = ?')
      .get(itemId, suggestion.trip_id);

  const tx = db.transaction((): AcceptResult => {
    let newItem: ItemRow | undefined;
    let removedId: number | undefined;
    switch (suggestion.kind) {
      case 'add_item': {
        newItem = createItem(
          db,
          suggestion.trip_id,
          payload as Parameters<typeof createItem>[2],
          userId,
        );
        break;
      }
      case 'modify_item':
      case 'move_item': {
        // Same DB effect: patch an existing item with the payload fields.
        // The distinction is semantic (modify = field edit, move = reschedule)
        // and is preserved only in the audit log + UI rendering.
        if (!suggestion.target_item_id) break;
        const before = targetOnTrip(suggestion.target_item_id);
        if (before) {
          // A card lists only what changes, while updateItem takes the attributes as a full
          // replacement: a card setting a seat used to wipe the rest of the flight.
          // A day or time on the same card goes into the stored details first, or the old
          // ones there would win over it.
          const sameKind = payload.kind === undefined || payload.kind === before.kind;
          const patch =
            payload.attributes && sameKind
              ? {
                  ...payload,
                  attributes: {
                    ...parseAttrs(
                      syncOwnedAttrs(before, { ...before, ...(payload as Partial<ItemRow>) }),
                    ),
                    ...(payload.attributes as Record<string, unknown>),
                  },
                }
              : payload;
          newItem = updateItem(db, suggestion.target_item_id, patch, userId, before);
        }
        break;
      }
      case 'remove_item': {
        if (!suggestion.target_item_id) break;
        const before = targetOnTrip(suggestion.target_item_id);
        if (before) {
          db.prepare('DELETE FROM items WHERE id = ?').run(suggestion.target_item_id);
          writeAudit(db, {
            user_id: userId,
            entity: 'item',
            entity_id: suggestion.target_item_id,
            action: 'delete',
            diff: { before, via_suggestion: suggestion.id },
          });
          removedId = suggestion.target_item_id;
        }
        break;
      }
      case 'note':
        // no itinerary mutation; accepting just closes the card
        break;
      default:
        // exhaustiveness guard for future SuggestionKind values
        break;
    }

    db.prepare(
      `UPDATE suggestions SET status = 'accepted', decided_by = ?, decided_at = ? WHERE id = ?`,
    ).run(userId, now, suggestion.id);
    writeAudit(db, {
      user_id: userId,
      entity: 'suggestion',
      entity_id: suggestion.id,
      action: 'accept',
      diff: {
        kind: suggestion.kind,
        applied_item_id: newItem?.id ?? null,
        removed_item_id: removedId ?? null,
      },
    });

    return { ok: true, item: newItem, removed_item_id: removedId };
  });

  return tx();
}
