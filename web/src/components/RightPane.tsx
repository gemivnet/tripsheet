import { useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  type Comment,
  type Item,
  type ItemKind,
  type ReferenceDoc,
  type Suggestion,
} from '../api.js';
import type { EditorState, RightTab } from './editor-state.js';
import {
  Avatar,
  KIND_META,
  Modal,
  Svg,
  cssVars,
  TYPE_PICKS,
  pickForItem,
  TypeDot,
  TypePill,
} from './shared.js';
import { KindAttributes } from './KindAttributes.js';
import { useToast } from './Toast.js';
import { PreviewTab } from './PreviewTab.js';
import { Icon } from 'stylesheet/react';

const TABS: { id: RightTab; icon: string }[] = [
  {
    id: 'event',
    icon: 'M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z',
  },
  { id: 'comments', icon: 'M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z' },
  { id: 'ai', icon: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5' },
  {
    id: 'preview',
    icon: 'M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z M12 9a3 3 0 100 6 3 3 0 000-6z',
  },
  {
    id: 'pdf',
    icon: 'M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8l-6-6zM14 2v6h6M16 13H8M16 17H8',
  },
];

export function RightPane({ state }: { state: EditorState }): JSX.Element {
  const { rightTab, setRightTab, selectedItemId, addForDate } = state;
  const labelFor = (id: RightTab): string => {
    if (id === 'event') {
      if (selectedItemId) return 'Edit';
      if (addForDate) return 'Add';
      return 'Event';
    }
    if (id === 'comments') return 'Comments';
    if (id === 'ai') return 'AI';
    if (id === 'preview') return 'Preview';
    return 'PDFs';
  };

  return (
    <div className="ts-column">
      <div className="ss-tabs ts-tabs">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-current={rightTab === t.id ? 'page' : undefined}
            onClick={() => setRightTab(t.id)}
          >
            <Svg d={t.icon} size={15} />
            {labelFor(t.id)}
          </button>
        ))}
      </div>
      <div className="ts-body">
        {rightTab === 'event' && <EventTab state={state} />}
        {rightTab === 'comments' && <CommentsTab state={state} />}
        {rightTab === 'ai' && <AiTab state={state} />}
        {rightTab === 'preview' && <PreviewTab state={state} />}
        {rightTab === 'pdf' && <PdfTab state={state} />}
      </div>
    </div>
  );
}

/**
 * Kinds whose dedicated form fields supersede the generic top-level
 * "Time" input. Mirrors `ownsTime: true` on the server's ItemKindDef
 * registry — duplicated here so we don't need to await the kinds API
 * before deciding to render the field.
 */
function kindOwnsTime(kind: ItemKind): boolean {
  // transit: departure_time drives start_time
  // checkin/checkout: policy_time drives start_time
  return kind === 'transit' || kind === 'checkin' || kind === 'checkout';
}

/** Mirrors `derivesTitle: true` on the server's ItemKindDef registry. */
function kindDerivesTitle(kind: ItemKind): boolean {
  return kind === 'transit' || kind === 'checkin' || kind === 'checkout' || kind === 'meal';
}

/** Mirrors `derivesLocation: true` on the server's ItemKindDef registry. */
function kindDerivesLocation(kind: ItemKind): boolean {
  return (
    kind === 'transit' ||
    kind === 'checkin' ||
    kind === 'checkout' ||
    kind === 'meal' ||
    kind === 'reservation' ||
    kind === 'activity' ||
    kind === 'package'
  );
}

// ─── Event tab (edit / add) ──────────────────────────────────────────────────

interface FormState {
  start_time: string;
  end_time: string;
  title: string;
  location: string;
  kind: ItemKind;
  notes: string;
  confirmation: string; // empty string = no reservation/booking code
  attributes: Record<string, unknown>;
}

function blankForm(): FormState {
  return {
    start_time: '',
    end_time: '',
    title: '',
    location: '',
    kind: 'activity',
    notes: '',
    confirmation: '',
    attributes: {},
  };
}

function formFromItem(item: Item): FormState {
  let attributes: Record<string, unknown> = {};
  try {
    attributes = JSON.parse(item.attributes_json) as Record<string, unknown>;
  } catch {
    /* ok */
  }
  // For kinds where the structured form is the canonical source of date/time
  // (transit, checkin, checkout — the ownsTime kinds), historical items and
  // PDF imports may carry day_date/start_time/end_time at the base level
  // without the corresponding structured fields. Mirror them in so the form
  // displays the values it's meant to be the source of truth for. The user's
  // edits flow back through the structured fields, which then re-derive to
  // base on save — keeping the two in sync without parallel inputs.
  if (item.kind === 'transit') {
    if (!attributes.departure_date) attributes.departure_date = item.day_date;
    if (!attributes.departure_time && item.start_time) attributes.departure_time = item.start_time;
    if (!attributes.arrival_time && item.end_time) attributes.arrival_time = item.end_time;
  } else if (item.kind === 'checkin' || item.kind === 'checkout') {
    if (!attributes.policy_time && item.start_time) attributes.policy_time = item.start_time;
  }
  return {
    start_time: item.start_time ?? '',
    end_time: item.end_time ?? '',
    title: item.title,
    location: item.location ?? '',
    kind: item.kind,
    notes: item.notes ?? '',
    confirmation: item.confirmation ?? '',
    attributes,
  };
}

function datesKey(item: Item): string {
  const a = formFromItem(item).attributes;
  return [item.id, item.day_date, a.departure_date, a.arrival_date, a.end_date].join('|');
}

function EventTab({ state }: { state: EditorState }): JSX.Element {
  const { days, items, selectedItemId, selectItem, updateItem, createItem, addForDate, closeAdd } =
    state;
  const selected = useMemo(
    () => items.find((it) => it.id === selectedItemId) ?? null,
    [items, selectedItemId],
  );
  const isAdding = !selected && !!addForDate;
  const isEditing = !!selected;

  const [form, setForm] = useState<FormState>(blankForm);
  const [addDate, setAddDate] = useState<string>(addForDate ?? days[0]?.date ?? '');

  useEffect(() => {
    if (selected) setForm(formFromItem(selected));
  }, [selectedItemId]);

  // Moving the open item (a drag, a deleted day) changes the dates stored in its details.
  // The form kept the old ones, and leaving any field saved them and moved the item back.
  // Only the dates trigger this, so typing in another field is never overwritten.
  const storedDates = selected ? datesKey(selected) : '';
  useEffect(() => {
    if (selected) setForm((p) => ({ ...p, attributes: formFromItem(selected).attributes }));
  }, [storedDates]);

  // The server fills or moves an end time it derives (an activity's start + duration, a
  // package's end-time attribute). Without this the field kept the value it had when the
  // item was opened, so it stayed blank or stale while the timeline showed the new end.
  useEffect(() => {
    if (selected) setForm((p) => ({ ...p, end_time: selected.end_time ?? '' }));
  }, [selected?.end_time]);

  useEffect(() => {
    if (addForDate) {
      setAddDate(addForDate);
      setForm(blankForm());
    }
  }, [addForDate]);

  function set<K extends keyof FormState>(k: K, v: FormState[K]): void {
    setForm((p) => {
      const next = { ...p, [k]: v };
      // When kind changes in add mode, reset attrs so old kind's fields
      // don't leak into the new kind's payload.
      if (k === 'kind' && !isEditing) next.attributes = {};
      return next;
    });
    if (isEditing && selected) {
      // Form fields with empty strings should hit the API as null so the
      // DB column reflects "no value" rather than an empty string.
      const blankToNull = (raw: unknown): unknown =>
        typeof raw === 'string' && raw === '' ? null : raw;
      if (k === 'attributes') {
        // Attributes are committed by KindAttributes itself (debounced).
        return;
      }
      void updateItem(selected.id, { [k]: blankToNull(v) });
    }
  }

  // Live attribute updates: in edit mode KindAttributes already commits to
  // the API directly. In add mode it just updates form state; saveNew()
  // sends them along with the rest of the new item.
  function setAttrs(next: Record<string, unknown>): void {
    setForm((p) => ({ ...p, attributes: next }));
  }

  async function saveNew(): Promise<void> {
    if (!addDate) return;
    if (!form.title.trim() && !kindDerivesTitle(form.kind)) return;
    const created = await createItem({
      day_date: addDate,
      title: form.title.trim(),
      kind: form.kind,
      start_time: form.start_time || null,
      end_time: form.end_time || null,
      location: form.location || null,
      notes: form.notes || null,
      confirmation: form.confirmation || null,
      attributes: form.attributes,
    } as Partial<Item> & {
      day_date: string;
      title: string;
      kind: ItemKind;
      attributes?: Record<string, unknown>;
    });
    if (created) selectItem(created.id);
    closeAdd();
  }

  if (!isAdding && !isEditing) {
    return (
      <div className="ts-center">
        <Svg
          d="M5 4h14a2 2 0 012 2v14a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2zM16 2v4M8 2v4M3 10h18"
          size={28}
        />
        <div>
          <div className="ts-h3">No item selected</div>
          <div className="ss-muted ss-small">
            Click a timeline item to edit it, or use "+ Add" on any day.
          </div>
        </div>
        {days.length > 0 && (
          <button
            onClick={() => {
              state.openAdd(days[0].date);
            }}
            className="ss-btn"
          >
            <Icon name="plus" />
            New Item
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="ts-scroll">
      <div className="ss-row ts-nowrap ts-block">
        <div className="ts-grow">
          <div className="ts-h3">{isAdding ? 'New Item' : 'Edit Item'}</div>
          {isEditing && selected && (
            <div className="ss-muted ss-small">
              {days.find((d) => d.date === selected.day_date)?.label ?? selected.day_date}
            </div>
          )}
        </div>
        {isEditing && (
          <button
            onClick={() => selectItem(null)}
            aria-label="Close"
            className="ss-btn ss-btn-ghost ts-x"
          >
            <Icon name="close" size={15} />
          </button>
        )}
      </div>

      {isAdding && (
        <div className="ss-field ts-block">
          <label className="ss-label">Day</label>
          <select value={addDate} onChange={(e) => setAddDate(e.target.value)} className="ss-input">
            {days.map((d) => (
              <option key={d.date} value={d.date}>
                {d.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {/*
        Time row: in edit mode for kinds that own their own time (flight,
        checkin, checkout), the kind-specific time fields in the details
        section drive the timeline — hide the generic row to avoid two
        ways to set the same value. In add mode, always show so the user
        can quickly create an item without diving into kind details.
      */}
      {(isAdding || !kindOwnsTime(form.kind)) && (
        <div className="ts-two ts-block">
          <div className="ss-field">
            <label className="ss-label">Start time</label>
            <input
              type="time"
              value={form.start_time}
              onChange={(e) => set('start_time', e.target.value)}
              className="ss-input"
            />
          </div>
          <div className="ss-field">
            <label className="ss-label">End time</label>
            <input
              type="time"
              value={form.end_time}
              onChange={(e) => set('end_time', e.target.value)}
              placeholder={form.kind === 'activity' ? 'auto from duration' : ''}
              className="ss-input"
            />
          </div>
        </div>
      )}

      <div className="ss-field ts-block">
        <label className="ss-label">Confirmation #</label>
        <input
          value={form.confirmation}
          onChange={(e) => set('confirmation', e.target.value)}
          placeholder="Booking code, if you have one — leave blank for unconfirmed"
          className="ss-input"
        />
      </div>

      {!kindDerivesTitle(form.kind) && (
        <div className="ss-field ts-block">
          <label className="ss-label">Title</label>
          <input
            value={form.title}
            onChange={(e) => set('title', e.target.value)}
            placeholder="Item name…"
            className="ss-input ts-strong"
          />
        </div>
      )}

      {!kindDerivesLocation(form.kind) && (
        <div className="ss-field ts-block">
          <label className="ss-label">Location</label>
          <input
            value={form.location}
            onChange={(e) => set('location', e.target.value)}
            placeholder="Where?"
            className="ss-input"
          />
        </div>
      )}

      {isEditing && selected && <TimezoneRow item={selected} updateItem={updateItem} />}

      {isEditing && selected && (
        <KindAttributes
          kind={selected.kind}
          initialAttrs={form.attributes}
          control={{
            mode: 'edit',
            itemId: selected.id,
            updateItem,
          }}
        />
      )}
      {isAdding && (
        <KindAttributes
          kind={form.kind}
          initialAttrs={form.attributes}
          control={{ mode: 'add', onChange: setAttrs }}
        />
      )}

      {isEditing &&
        selected &&
        (state.participants.length > 0 ? (
          <ParticipantPicker
            participants={state.participants}
            attended={selected.participant_ids ?? []}
            onChange={(ids) => void state.setItemParticipants(selected.id, ids)}
          />
        ) : (
          <div className="ss-field ts-block">
            <label className="ss-label">Who's attending?</label>
            <div className="ts-note-box">
              No participants yet. Add them from the ribbon at the top of the trip (the dashed{' '}
              <strong>+</strong> next to the trip header), then come back here to mark who's
              attending this item.
            </div>
          </div>
        ))}

      <div className="ss-field ts-block">
        <label className="ss-label">Type</label>
        <div className="ss-row">
          {(() => {
            // The active type pick has to consider the structured
            // transit_mode attribute too — Flight, Train, and Ground
            // transit all map to kind='transit' but pick distinct chips.
            const active = pickForItem(form.kind, form.attributes);
            return TYPE_PICKS.map((p) => {
              const isActive = p.id === active.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  className="ss-chip"
                  aria-pressed={isActive}
                  onClick={() => {
                    if (p.kind !== form.kind) set('kind', p.kind);
                    // Always set transit_mode when picking a transit
                    // chip; clear it when leaving transit so the attr
                    // doesn't dangle on a non-transit item.
                    const nextAttrs: Record<string, unknown> = { ...form.attributes };
                    if (p.kind === 'transit' && p.transit_mode) {
                      nextAttrs.transit_mode = p.transit_mode;
                    } else if (p.kind !== 'transit') {
                      delete nextAttrs.transit_mode;
                    }
                    setAttrs(nextAttrs);
                    if (isEditing && selected) {
                      void updateItem(selected.id, { attributes: nextAttrs });
                    }
                  }}
                >
                  <TypeDot kind={p.kind} />
                  {p.label}
                </button>
              );
            });
          })()}
        </div>
      </div>

      <div className="ss-field ts-block">
        <label className="ss-label">Notes</label>
        <textarea
          value={form.notes}
          onChange={(e) => set('notes', e.target.value)}
          placeholder="Any details, confirmation numbers, tips…"
          rows={3}
          className="ss-input"
        />
      </div>

      {isAdding &&
        (() => {
          const canSave = !!form.title.trim() || kindDerivesTitle(form.kind);
          return (
            <button
              onClick={() => void saveNew()}
              disabled={!canSave}
              className="ss-btn ss-btn-primary ts-full"
            >
              Add to Timeline
            </button>
          );
        })()}
    </div>
  );
}

function TimezoneRow({
  item,
  updateItem,
}: {
  item: Item;
  updateItem: (id: number, patch: Partial<Item>) => Promise<unknown>;
}): JSX.Element {
  const [busy, setBusy] = useState(false);
  const [tz, setTz] = useState(item.tz ?? '');
  const [endTz, setEndTz] = useState(item.end_tz ?? '');
  const isTransit = item.kind === 'transit';

  useEffect(() => {
    setTz(item.tz ?? '');
    setEndTz(item.end_tz ?? '');
  }, [item.id, item.tz, item.end_tz]);

  const derive = async (): Promise<void> => {
    if (!item.location) return;
    setBusy(true);
    try {
      const r = await api.deriveItemTz(item.id);
      if (r.tz) {
        setTz(r.tz);
        await updateItem(item.id, { tz: r.tz, end_tz: r.end_tz });
        if (r.end_tz) setEndTz(r.end_tz);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ss-field ts-block">
      <label className="ss-label">Time zone{isTransit ? ' (origin → destination)' : ''}</label>
      <div className="ss-row ts-nowrap">
        <input
          value={tz}
          onChange={(e) => setTz(e.target.value)}
          onBlur={() => {
            void updateItem(item.id, { tz: tz || null });
          }}
          placeholder="e.g. Australia/Sydney"
          className="ss-input"
        />
        {isTransit && (
          <input
            value={endTz}
            onChange={(e) => setEndTz(e.target.value)}
            onBlur={() => {
              void updateItem(item.id, { end_tz: endTz || null });
            }}
            placeholder="e.g. Asia/Tokyo"
            className="ss-input"
          />
        )}
        <button
          onClick={() => void derive()}
          disabled={busy || !item.location}
          title={item.location ? 'Derive from location' : 'Add a location first'}
          aria-label="Derive from location"
          className="ss-btn ts-x"
        >
          {busy ? '…' : <Icon name="star" size={15} />}
        </button>
      </div>
    </div>
  );
}

function ParticipantPicker({
  participants,
  attended,
  onChange,
}: {
  participants: { id: number; display_name: string; color_hue: number | null }[];
  attended: number[];
  onChange: (ids: number[]) => void;
}): JSX.Element {
  const isAll = attended.length === 0;
  const toggle = (pid: number): void => {
    const set = new Set(attended);
    if (set.has(pid)) set.delete(pid);
    else set.add(pid);
    // If user re-selects everyone, collapse back to "all" (empty array)
    onChange(set.size === participants.length ? [] : Array.from(set));
  };
  return (
    <div className="ss-field ts-block">
      <label className="ss-label">Who's attending?</label>
      <div className="ss-row">
        <button type="button" className="ss-chip" aria-pressed={isAll} onClick={() => onChange([])}>
          Everyone
        </button>
        {participants.map((p) => {
          const on = attended.includes(p.id);
          const hue = p.color_hue ?? 200;
          return (
            <button
              key={p.id}
              type="button"
              className="ss-chip"
              aria-pressed={on}
              onClick={() => toggle(p.id)}
            >
              <span className="ts-hue" style={cssVars({ '--hue': hue })} />
              {p.display_name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ─── Comments tab ────────────────────────────────────────────────────────────

function CommentsTab({ state }: { state: EditorState }): JSX.Element {
  const { items, selectedItemId, selectItem, scrollToItem, commentCounts, refreshComments } = state;
  const [commentsByItem, setCommentsByItem] = useState<Record<number, Comment[]>>({});
  const [replies, setReplies] = useState<Record<number, string>>({});

  useEffect(() => {
    // Fetch comments for every item that has any.
    const ids = items.filter((it) => (commentCounts[it.id] ?? 0) > 0).map((it) => it.id);
    if (selectedItemId && !ids.includes(selectedItemId)) ids.push(selectedItemId);
    ids.forEach((id) => {
      api
        .listComments(id)
        .then((r) => {
          setCommentsByItem((prev) => ({ ...prev, [id]: r.comments }));
        })
        .catch(() => {
          /* ignore */
        });
    });
  }, [items, selectedItemId, commentCounts]);

  async function postReply(itemId: number): Promise<void> {
    const text = (replies[itemId] ?? '').trim();
    if (!text) return;
    await api.postComment(itemId, text);
    setReplies((p) => ({ ...p, [itemId]: '' }));
    await refreshComments(itemId);
    const r = await api.listComments(itemId);
    setCommentsByItem((p) => ({ ...p, [itemId]: r.comments }));
  }

  const visible = items.filter((it) => (commentCounts[it.id] ?? 0) > 0 || it.id === selectedItemId);

  if (visible.length === 0) {
    return <div className="ts-center">No comments yet — select an item to start a thread.</div>;
  }

  return (
    <div className="ts-scroll">
      {visible.map((item) => {
        const comments = commentsByItem[item.id] ?? [];
        return (
          <div key={item.id} className="ts-block">
            <button
              onClick={() => {
                selectItem(item.id);
                scrollToItem(item.id);
              }}
              title="Jump to item in timeline"
              className="ss-btn ss-btn-ghost ts-full ts-left"
            >
              <TypeDot kind={item.kind} />
              <span className="ts-grow ts-ellipsis ts-strong">{item.title}</span>
              <span className="ss-muted ss-small">
                {item.start_time ?? ''} · {item.day_date}
              </span>
              <Svg d="M5 12h14M12 5l7 7-7 7" size={14} />
            </button>

            {comments.map((c) => (
              <div key={c.id} className="ss-row ts-nowrap ts-top ts-block">
                <Avatar name={c.author_name} userId={c.user_id} size={28} />
                <div className="ts-grow">
                  <div className="ss-row">
                    <span className="ss-small ts-strong">{c.author_name}</span>
                    <span className="ss-muted ss-small">{relativeTime(c.created_at)}</span>
                  </div>
                  <div className="ts-bubble ss-small">{c.body}</div>
                </div>
              </div>
            ))}

            <div className="ss-row ts-nowrap">
              <input
                value={replies[item.id] ?? ''}
                onChange={(e) => setReplies((p) => ({ ...p, [item.id]: e.target.value }))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void postReply(item.id);
                }}
                placeholder="Reply…"
                className="ss-input"
              />
              <button onClick={() => void postReply(item.id)} className="ss-btn">
                Post
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  const diff = Date.now() - then;
  const mins = Math.round(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

const LAYERS = 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5';

// ─── AI tab ──────────────────────────────────────────────────────────────────

function AiTab({ state }: { state: EditorState }): JSX.Element {
  const {
    aiMessages,
    aiSuggestions,
    aiLoading,
    sendAiMessage,
    acceptSuggestion,
    rejectSuggestion,
  } = state;
  const [input, setInput] = useState('');
  const [modifying, setModifying] = useState<Suggestion | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [aiMessages.length, aiLoading, aiSuggestions.length]);

  const send = (): void => {
    if (!input.trim() || aiLoading) return;
    void sendAiMessage(input.trim());
    setInput('');
  };

  const starters = [
    'What are we missing?',
    'Suggest a meal we should add',
    'Find a half-day activity for the gap',
    'Any closures we should worry about?',
  ];

  return (
    <div className="ts-column">
      <div className="ts-scroll ts-grow">
        {aiMessages.length === 0 && aiSuggestions.length === 0 && (
          <div className="ss-empty">
            <div className="ts-ai">
              <Svg d={LAYERS} size={20} />
            </div>
            <div className="ts-h2">Tripsheet AI</div>
            <div className="ss-muted ss-small">
              Accepted suggestions fly straight into your timeline.
            </div>
            <div className="ss-stack ts-full">
              {starters.map((s) => (
                <button
                  key={s}
                  onClick={() => {
                    if (!aiLoading) void sendAiMessage(s);
                  }}
                  disabled={aiLoading}
                  className="ss-btn ts-left"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {aiMessages.map((m, i) => (
          <div key={i} className={m.role === 'user' ? 'ts-chat ts-mine' : 'ts-chat'}>
            {m.role === 'assistant' && (
              <div className="ts-ai">
                <Svg d={LAYERS} size={14} />
              </div>
            )}
            <div className="ts-bubble ss-small">{m.content}</div>
          </div>
        ))}

        {aiLoading && (
          <div className="ts-chat">
            <div className="ts-ai">
              <Svg d={LAYERS} size={14} />
            </div>
            <div className="ts-bubble ts-thinking">
              <span />
              <span />
              <span />
            </div>
          </div>
        )}

        {aiSuggestions.length > 0 && (
          <div>
            <div className="ts-rule">
              {aiSuggestions.length} suggestion{aiSuggestions.length !== 1 ? 's' : ''}
            </div>
            {aiSuggestions.map((s) => (
              <SuggestionCard
                key={s.id}
                suggestion={s}
                items={state.items}
                days={state.days}
                onAccept={(sugg) => void acceptSuggestion(sugg).catch(() => undefined)}
                onModify={setModifying}
                onReject={(id) => void rejectSuggestion(id)}
              />
            ))}
          </div>
        )}

        <div ref={endRef} />
      </div>

      <div className="ts-composer">
        <div className="ss-row ts-nowrap">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') send();
            }}
            placeholder="Ask about your trip…"
            className="ss-input"
          />
          <button
            type="button"
            onClick={send}
            aria-label="Send"
            disabled={aiLoading || !input.trim()}
            className="ss-btn ss-btn-primary ss-btn-icon"
          >
            <Svg d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" />
          </button>
        </div>
      </div>

      {modifying && (
        <ModifyModal
          state={state}
          suggestion={modifying}
          onClose={() => setModifying(null)}
          onSave={async (payload) => {
            await state.patchSuggestion(modifying.id, { payload });
            await state.acceptSuggestion({ ...modifying, payload_json: JSON.stringify(payload) });
            setModifying(null);
          }}
        />
      )}
    </div>
  );
}

// ─── Suggestion cards + modify modal ─────────────────────────────────────────

function parsePayload(s: Suggestion): Record<string, unknown> {
  try {
    return JSON.parse(s.payload_json) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const KIND_LABEL: Record<Suggestion['kind'], string> = {
  add_item: 'Add',
  modify_item: 'Edit',
  remove_item: 'Remove',
  move_item: 'Move',
  note: 'Note',
};

function SuggestionCard({
  suggestion,
  items,
  days,
  onAccept,
  onModify,
  onReject,
}: {
  suggestion: Suggestion;
  items: Item[];
  days: { date: string; label: string }[];
  onAccept: (s: Suggestion) => void;
  onModify: (s: Suggestion) => void;
  onReject: (id: number) => void;
}): JSX.Element {
  const payload = parsePayload(suggestion);
  const target = suggestion.target_item_id
    ? (items.find((it) => it.id === suggestion.target_item_id) ?? null)
    : null;
  const [flying, setFlying] = useState<'idle' | 'accept' | 'reject'>('idle');

  const accept = (): void => {
    setFlying('accept');
    setTimeout(() => onAccept(suggestion), 280);
  };
  const reject = (): void => {
    setFlying('reject');
    setTimeout(() => onReject(suggestion.id), 240);
  };

  // The trailing `&& suggestion.kind !== 'add_item'` that used to be here could never be
  // false: the first clause already short-circuits for add_item. Behaviour is unchanged.
  const acceptable = suggestion.kind === 'add_item' || suggestion.kind === 'note' || !!target;
  const modifiable =
    suggestion.kind === 'add_item' ||
    suggestion.kind === 'modify_item' ||
    suggestion.kind === 'move_item';

  return (
    <div className={`ss-panel ts-suggestion${flying === 'idle' ? '' : ` ts-${flying}`}`}>
      <div className="ss-row ts-block">
        <span className="ss-tag">{KIND_LABEL[suggestion.kind]}</span>
        {suggestion.kind === 'add_item' &&
          typeof payload.kind === 'string' &&
          payload.kind in KIND_META && <TypePill kind={payload.kind as ItemKind} />}
        {target && <TypePill kind={target.kind} />}
      </div>

      <SuggestionBody kind={suggestion.kind} payload={payload} target={target} days={days} />

      <div className="ts-note-box ss-stack">{suggestion.rationale}</div>

      <div className="ss-row ts-nowrap">
        <button onClick={reject} className="ss-btn ss-btn-sm ss-btn-ghost ts-grow">
          Skip
        </button>
        {modifiable && (
          <button onClick={() => onModify(suggestion)} className="ss-btn ss-btn-sm ts-grow">
            Edit
          </button>
        )}
        <button
          onClick={accept}
          disabled={!acceptable}
          className="ss-btn ss-btn-sm ss-btn-primary ts-grow"
        >
          {suggestion.kind === 'remove_item'
            ? 'Remove'
            : suggestion.kind === 'move_item'
              ? 'Move'
              : suggestion.kind === 'modify_item'
                ? 'Apply'
                : suggestion.kind === 'note'
                  ? 'Got it'
                  : 'Add'}
        </button>
      </div>
    </div>
  );
}

function SuggestionBody({
  kind,
  payload,
  target,
  days,
}: {
  kind: Suggestion['kind'];
  payload: Record<string, unknown>;
  target: Item | null;
  days: { date: string; label: string }[];
}): JSX.Element {
  const str = (k: string): string => (typeof payload[k] === 'string' ? payload[k] : '');

  if (kind === 'add_item') {
    const title = String(payload.title ?? '(untitled)');
    return (
      <div>
        <div className="ts-strong">{title}</div>
        {str('location') && <div className="ss-muted ss-small">{str('location')}</div>}
        {(str('start_time') || str('day_date')) && (
          <div className="ss-muted ss-small">
            {dayLabel(str('day_date'), days)}
            {str('start_time') ? ` · ${str('start_time')}` : ''}
          </div>
        )}
        {str('notes') && <div className="ss-small ts-italic">{str('notes')}</div>}
      </div>
    );
  }

  if (kind === 'note') {
    return <div className="ts-strong">{str('title') || 'Note'}</div>;
  }

  if (!target) {
    return (
      <div className="ss-small ts-bad-text">
        Target item not found (id {payload.target_item_id ? String(payload.target_item_id) : '?'}).
      </div>
    );
  }

  if (kind === 'remove_item') {
    return (
      <div>
        <div className="ts-struck ts-strong">{target.title}</div>
        <div className="ss-muted ss-small">
          {target.day_date}
          {target.start_time ? ` · ${target.start_time}` : ''}
          {target.location ? ` · ${target.location}` : ''}
        </div>
      </div>
    );
  }

  if (kind === 'move_item') {
    const toDay = str('day_date') || target.day_date;
    const toTime = str('start_time') || target.start_time || '';
    return (
      <div>
        <div className="ts-strong">{target.title}</div>
        <div className="ss-row ss-small ss-muted">
          <span>
            {target.day_date}
            {target.start_time ? ` · ${target.start_time}` : ''}
          </span>
          <span>→</span>
          <span className="ts-strong">
            {toDay}
            {toTime ? ` · ${toTime}` : ''}
          </span>
        </div>
      </div>
    );
  }

  // modify_item — show a tiny diff of changed fields.
  const diffKeys = Object.keys(payload).filter(
    (k) => k in target && (target as unknown as Record<string, unknown>)[k] !== payload[k],
  );
  return (
    <div>
      <div className="ts-strong">{target.title}</div>
      <div className="ss-small">
        {diffKeys.length === 0 ? (
          <span className="ss-muted">(no visible changes)</span>
        ) : (
          diffKeys.map((k) => (
            <div key={k}>
              <span className="ss-muted">{k}: </span>
              <span className="ts-struck">
                {formatVal((target as unknown as Record<string, unknown>)[k])}
              </span>
              <span className="ss-muted">→</span>
              <span className="ts-strong">{formatVal(payload[k])}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function formatVal(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  return String(v);
}

function dayLabel(date: string, days: { date: string; label: string }[]): string {
  if (!date) return '';
  return days.find((d) => d.date === date)?.label ?? date;
}

function ModifyModal({
  state,
  suggestion,
  onSave,
  onClose,
}: {
  state: EditorState;
  suggestion: Suggestion;
  onSave: (payload: Record<string, unknown>) => Promise<void>;
  onClose: () => void;
}): JSX.Element {
  const { days } = state;
  const [payload, setPayload] = useState<Record<string, unknown>>(() => parsePayload(suggestion));
  const set = (k: string, v: string): void => setPayload((p) => ({ ...p, [k]: v }));
  const dayDate = (typeof payload.day_date === 'string' && payload.day_date) || days[0]?.date || '';
  return (
    <Modal
      title="Edit before adding"
      onClose={onClose}
      actions={
        <>
          <button type="button" onClick={onClose} className="ss-btn">
            Cancel
          </button>
          <button
            type="button"
            // On failure the modal stays open with the edits (a refused accept shows a toast).
            onClick={() => void onSave({ ...payload, day_date: dayDate }).catch(() => undefined)}
            className="ss-btn ss-btn-primary"
          >
            Add
          </button>
        </>
      }
    >
      {(['title', 'location', 'start_time', 'notes'] as const).map((k) => (
        <div key={k} className="ss-field">
          <label className="ss-label">
            {k === 'start_time' ? 'Time' : k[0].toUpperCase() + k.slice(1)}
          </label>
          <input
            value={(payload[k] as string) ?? ''}
            onChange={(e) => set(k, e.target.value)}
            type={k === 'start_time' ? 'time' : 'text'}
            className="ss-input"
          />
        </div>
      ))}
      <div className="ss-field">
        <label className="ss-label">Add to Day</label>
        <select
          value={dayDate}
          onChange={(e) => set('day_date', e.target.value)}
          className="ss-input"
        >
          {days.map((d) => (
            <option key={d.date} value={d.date}>
              {d.label}
            </option>
          ))}
        </select>
      </div>
    </Modal>
  );
}

// ─── PDF preview tab ─────────────────────────────────────────────────────────

function PdfTab({ state }: { state: EditorState }): JSX.Element {
  const { docs, refreshDocs } = state;
  const [selected, setSelected] = useState<ReferenceDoc | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);

  useEffect(() => {
    if (docs.length === 0) {
      setSelected(null);
      return;
    }
    if (!selected || !docs.some((d) => d.id === selected.id)) {
      const firstComplete = docs.find((d) => d.parse_status === 'complete') ?? docs[0];
      setSelected(firstComplete);
    } else {
      // Keep the selected doc's parse_status fresh.
      const updated = docs.find((d) => d.id === selected.id);
      if (updated && updated !== selected) setSelected(updated);
    }
  }, [docs]);

  // Poll docs that are still parsing, until they flip to complete/error.
  useEffect(() => {
    if (!docs.some((d) => d.parse_status === 'pending' || d.parse_status === 'running')) return;
    const t = setInterval(() => {
      void refreshDocs();
    }, 2500);
    return () => clearInterval(t);
  }, [docs, refreshDocs]);

  return (
    <div className="ts-column">
      <div className="ts-docbar">
        <div className="ts-chips">
          {docs.map((d) => (
            <button
              key={d.id}
              type="button"
              className="ss-chip"
              aria-pressed={selected?.id === d.id}
              onClick={() => setSelected(d)}
              title={d.parse_status === 'error' && d.parse_error ? d.parse_error : d.title}
            >
              {d.title}
              <ParseBadge status={d.parse_status} />
            </button>
          ))}
        </div>
        {selected?.parse_status === 'complete' && <ReimportButton state={state} doc={selected} />}
        {selected && (
          <DocDeleteButton
            doc={selected}
            onDeleted={() => {
              setSelected(null);
              void refreshDocs();
            }}
          />
        )}
        <button onClick={() => setUploadOpen(true)} className="ss-btn ss-btn-sm">
          <Icon name="plus" size={15} />
          Upload
        </button>
      </div>
      {selected ? (
        selected.parse_status === 'complete' ||
        selected.parse_status === 'running' ||
        selected.parse_status === 'pending' ? (
          <iframe
            key={selected.id}
            src={api.docFileUrl(selected.id)}
            title={selected.title}
            className="ts-frame"
          />
        ) : (
          <div className="ts-center ts-bad-text">
            Parse failed: {selected.parse_error ?? 'unknown error'}
          </div>
        )
      ) : (
        <div className="ts-center">
          Upload a past itinerary or travel journal to reference it while planning.
        </div>
      )}
      {uploadOpen && (
        <UploadDrawer
          tripId={state.trip.id}
          onClose={() => setUploadOpen(false)}
          onUploaded={(doc) => {
            setUploadOpen(false);
            setSelected(doc);
            void refreshDocs();
          }}
        />
      )}
    </div>
  );
}

function ReimportButton({ state, doc }: { state: EditorState; doc: ReferenceDoc }): JSX.Element {
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const itemCount = state.items.length;
  return (
    <button
      title={
        confirming
          ? `Click again — this deletes all ${itemCount} item${itemCount === 1 ? '' : 's'} and rebuilds from "${doc.title}"`
          : `Reimport from "${doc.title}" (rebuilds the trip from scratch)`
      }
      className={confirming ? 'ss-btn ss-btn-sm ss-btn-delete' : 'ss-btn ss-btn-sm'}
      disabled={busy}
      onClick={() => {
        void (async () => {
          if (!confirming) {
            setConfirming(true);
            setTimeout(() => setConfirming(false), 4000);
            return;
          }
          setBusy(true);
          try {
            const r = await api.reimportTrip(state.trip.id, doc.id);
            await state.reloadTrip();
            toast.success(`Reimport complete — ${r.deleted} deleted, ${r.created} created.`);
          } catch (e) {
            toast.error(`Reimport failed — ${e instanceof Error ? e.message : String(e)}`);
          } finally {
            setBusy(false);
            setConfirming(false);
          }
        })();
      }}
    >
      {busy ? 'Working…' : confirming ? 'Confirm reimport' : 'Reimport'}
    </button>
  );
}

function DocDeleteButton({
  doc,
  onDeleted,
}: {
  doc: ReferenceDoc;
  onDeleted: () => void;
}): JSX.Element {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <button
      title={
        confirming
          ? 'Click again to confirm — PDF, parsed items, and any pending suggestions will be removed'
          : `Delete "${doc.title}"`
      }
      aria-label={confirming ? 'Confirm delete' : 'Delete PDF'}
      className={
        confirming ? 'ss-btn ss-btn-sm ss-btn-delete ts-x' : 'ss-btn ss-btn-sm ss-btn-danger ts-x'
      }
      disabled={busy}
      onClick={() => {
        void (async () => {
          if (!confirming) {
            setConfirming(true);
            setTimeout(() => setConfirming(false), 3000);
            return;
          }
          setBusy(true);
          try {
            await api.deleteDoc(doc.id);
            onDeleted();
          } finally {
            setBusy(false);
            setConfirming(false);
          }
        })();
      }}
    >
      <Icon name="close" size={14} />
    </button>
  );
}

function ParseBadge({ status }: { status: ReferenceDoc['parse_status'] }): JSX.Element | null {
  if (status === 'complete') return null;
  if (status === 'error') return <span className="ss-tag ss-bad">Error</span>;
  return <span className="ss-tag ss-warn">Parsing…</span>;
}

export function UploadDrawer({
  tripId,
  onClose,
  onUploaded,
}: {
  tripId: number | null;
  onClose: () => void;
  onUploaded: (doc: ReferenceDoc) => void;
}): JSX.Element {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (): Promise<void> => {
    if (!file || !title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.set('file', file);
      form.set('title', title.trim());
      if (tripId != null) form.set('trip_id', String(tripId));
      const { doc } = await api.uploadDoc(form);
      onUploaded(doc);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Upload reference PDF"
      onClose={onClose}
      actions={
        <>
          <button type="button" onClick={onClose} disabled={busy} className="ss-btn">
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={busy || !file || !title.trim()}
            className="ss-btn ss-btn-primary"
          >
            {busy ? 'Uploading…' : 'Upload'}
          </button>
        </>
      }
    >
      <div className="ss-field ts-block">
        <label className="ss-label">File</label>
        <input
          type="file"
          accept="application/pdf"
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            setFile(f);
            if (f && !title) setTitle(f.name.replace(/\.pdf$/i, ''));
          }}
          className="ts-file"
        />
      </div>

      <div className="ss-field ts-block">
        <label className="ss-label">Title</label>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Give it a name you'll recognize later"
          className="ss-input"
        />
      </div>

      <div className="ts-note-box ts-block">
        {tripId == null ? (
          <>
            Drop in any travel document. We'll figure out what it is —
            <strong> itineraries become trips automatically</strong>, journals and notes go into
            your reference library to inform future AI suggestions.
          </>
        ) : (
          <>
            Drop in a confirmation, an itinerary, or any travel doc.
            <strong> Confirmations attach to matching items on this trip</strong>; itinerary lines
            you don't already have appear as swipe-deck suggestions.
          </>
        )}
      </div>

      {error && <div className="ss-small ts-bad-text ts-block">{error}</div>}
    </Modal>
  );
}
