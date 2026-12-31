import { useEffect, useRef, useState } from 'react';
import type { Item, Participant } from '../api.js';
import { Avatar, Svg, TypeDot, TypePill, cssVars, type Day } from './shared.js';
import { Banner, Button, Confirm, Icon, IconButton, Tag, notify } from 'stylesheet/react';
import { AppDialog } from './frame.js';
import type { EditorState } from './editor-state.js';
import { dropIndex } from './reorder.js';

export function Timeline({ state }: { state: EditorState }): JSX.Element {
  const { days, scrollTargetId, addDay, participants, participantFilter, setParticipantFilter } =
    state;
  const containerRef = useRef<HTMLDivElement>(null);
  const filteredTo = participants.find((p) => p.id === participantFilter) ?? null;

  useEffect(() => {
    if (!scrollTargetId || !containerRef.current) return;
    const el = containerRef.current.querySelector(`[data-item-id="${scrollTargetId}"]`);
    if (!(el instanceof HTMLElement)) return;
    const mid = containerRef.current.clientHeight / 2;
    containerRef.current.scrollTop = el.offsetTop - mid + el.clientHeight / 2;
  }, [scrollTargetId]);

  return (
    <div ref={containerRef} className="ts-timeline">
      {filteredTo && (
        <div className="ts-banner">
          <Banner
            tone="info"
            action={
              <Button size="sm" onClick={() => setParticipantFilter(null)}>
                Show everyone
              </Button>
            }
          >
            Showing {filteredTo.display_name}&apos;s items and the ones for everyone.
          </Banner>
        </div>
      )}
      {days.map((d, i) => (
        <DaySection key={d.date} day={d} dayIndex={i} state={state} />
      ))}
      <div className="ss-row ts-centered">
        <Button icon="plus" onClick={() => void addDay()}>
          Add Day
        </Button>
      </div>
      <DuplicateOverlay state={state} />
    </div>
  );
}

function DaySection({
  day,
  dayIndex,
  state,
}: {
  day: Day;
  dayIndex: number;
  state: EditorState;
}): JSX.Element {
  const { openAdd, setRightTab, reorderItemsInDay, moveItemToDay, deleteDay } = state;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dragState, setDragState] = useState<{ draggingId: number | null; overId: number | null }>({
    draggingId: null,
    overId: null,
  });

  const handleDragStart = (itemId: number) => (e: React.DragEvent) => {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('itemId', String(itemId));
    e.dataTransfer.setData('fromDate', day.date);
    setTimeout(() => setDragState((p) => ({ ...p, draggingId: itemId })), 0);
  };
  const handleDragEnd = (): void => setDragState({ draggingId: null, overId: null });
  const handleDragOver = (e: React.DragEvent, overId: number): void => {
    e.preventDefault();
    setDragState((p) => ({ ...p, overId }));
  };
  const handleDrop = (e: React.DragEvent, toIndex: number): void => {
    e.preventDefault();
    const itemId = Number(e.dataTransfer.getData('itemId'));
    const fromDate = e.dataTransfer.getData('fromDate');
    setDragState({ draggingId: null, overId: null });
    // Positions are counted among the items on screen; with some hidden they would land
    // the item in the wrong place on the full day.
    if (state.participantFilter != null) {
      notify('Show everyone to reorder or move items.', { tone: 'bad' });
      return;
    }
    // Arrival shadows are display-only; don't include them in reorder math.
    const realItems = day.items.filter((it) => !it._arrivalShadow && !it._checkInOpen);
    if (fromDate === day.date) {
      const fromIdx = realItems.findIndex((it) => it.id === itemId);
      if (fromIdx !== -1 && fromIdx !== toIndex) {
        if (wouldBreakOrder(realItems, fromIdx, toIndex)) {
          notify("Can't reorder — that would put a timed item out of chronological order.", {
            tone: 'bad',
          });
          return;
        }
        reorderItemsInDay(day.date, fromIdx, toIndex);
      }
    } else {
      moveItemToDay(itemId, day.date, toIndex);
    }
  };

  const dateObj = new Date(day.date + 'T12:00:00');

  return (
    <div className="ts-day" data-day-date={day.date}>
      {/* Sticky day header */}
      <div className="ts-dayhead">
        <div className="ts-datetile">
          <span>{dateObj.getDate()}</span>
          <span>{dateObj.toLocaleDateString('en-US', { month: 'short' })}</span>
        </div>
        <div className="ts-grow">
          <div className="ss-row ts-h3">
            {dateObj.toLocaleDateString('en-US', { weekday: 'long' })}
            {day.dominant_tz && (
              <span title={day.dominant_tz}>
                <Tag>{shortTz(day.dominant_tz)}</Tag>
              </span>
            )}
          </div>
          <div className="ss-muted ss-small">
            {(() => {
              const real = day.items.filter((it) => !it._arrivalShadow && !it._checkInOpen);
              return `Day ${dayIndex + 1} · ${real.length} ${real.length === 1 ? 'item' : 'items'}`;
            })()}
          </div>
        </div>
        <Button
          size="sm"
          icon="plus"
          onClick={() => {
            openAdd(day.date);
            setRightTab('event');
          }}
        >
          Add
        </Button>
        <IconButton
          icon="close"
          label="Delete this day"
          variant="ghost"
          size="sm"
          onClick={() => setConfirmDelete(true)}
        />
      </div>
      {confirmDelete && (
        <DeleteDayPrompt
          day={day}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={async (mode) => {
            setConfirmDelete(false);
            await deleteDay(day.date, mode);
          }}
        />
      )}

      <WarningBanner warnings={day.warnings} dayDate={day.date} tripId={state.trip.id} />

      <div>
        {/*
          "Empty" for the cover-banner gates means no real items — synthetic
          markers (arrival shadows, online check-in pills) don't count.
          A day strictly between a flight's depart and arrive should still
          show "In transit — X continues through this day" even when an
          unrelated check-in marker happens to sit on it.
        */}
        {day.items.filter((it) => !it._arrivalShadow && !it._checkInOpen).length === 0 &&
        day.transit_over ? (
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => handleDrop(e, 0)}
            className="ts-cover"
          >
            <span>
              <strong>In transit</strong> — {day.transit_over.title} continues through this day.
            </span>
          </div>
        ) : day.items.filter((it) => !it._arrivalShadow && !it._checkInOpen).length === 0 &&
          day.package_over ? (
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => handleDrop(e, 0)}
            className="ts-cover"
          >
            <span>
              <strong>{day.package_over.title}</strong> — continues through this day.
            </span>
          </div>
        ) : day.items.length === 0 ? (
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => handleDrop(e, 0)}
            className="ts-cover ts-drop"
          >
            Drop items here or add one
          </div>
        ) : (
          (() => {
            // Group items into rows. Items whose participant sets don't
            // overlap can go side-by-side in the same row.
            const rows = groupIntoParallelRows(day.items);
            return rows.map((row, rowIdx) => {
              // For gap/anytime divider: compare against last item in prev row
              const prevRowLastItem =
                rowIdx > 0 ? rows[rowIdx - 1][rows[rowIdx - 1].length - 1] : null;
              const firstItem = row[0];
              const showAnytimeDivider =
                !!prevRowLastItem && !!prevRowLastItem.start_time && !firstItem?.start_time;
              // Online check-in markers aren't real schedule entries — skip
              // gap math against them. Arrival shadows ARE real (the user
              // has landed and is waiting), so layovers between an arrival
              // and the next flight should still surface as "X between".
              const eitherIsCheckInMarker = !!(
                prevRowLastItem?._checkInOpen || firstItem?._checkInOpen
              );
              const gap =
                !eitherIsCheckInMarker &&
                prevRowLastItem &&
                firstItem?.start_time &&
                (prevRowLastItem.end_time || prevRowLastItem.start_time)
                  ? gapMinutes(prevRowLastItem, firstItem)
                  : null;
              const isParallel = row.length > 1;
              return (
                <div key={row.map((it) => it.id).join('-')}>
                  {showAnytimeDivider && <AnytimeDivider />}
                  {gap != null && gap >= 30 && (
                    <GapPill
                      minutes={gap}
                      label={`${prevRowLastItem!.title} → ${firstItem.title}`}
                    />
                  )}
                  {isParallel ? (
                    <div className="ts-parallel">
                      {row.map((item) => {
                        const idx = dropIndex(day.items, item);
                        return (
                          <div
                            key={item.id}
                            className="ts-cell"
                            onDragOver={(e) => handleDragOver(e, item.id)}
                            onDrop={(e) => handleDrop(e, idx)}
                          >
                            {dragState.overId === item.id && dragState.draggingId !== item.id && (
                              <div className="ts-dropline" />
                            )}
                            <ItemCard
                              item={item}
                              dayTz={day.dominant_tz}
                              state={state}
                              isDragging={dragState.draggingId === item.id}
                              dragHandlers={{
                                onDragStart: handleDragStart(item.id),
                                onDragEnd: handleDragEnd,
                              }}
                            />
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    row.map((item) => {
                      const idx = dropIndex(day.items, item);
                      return (
                        <div
                          key={item.id}
                          className="ts-cell"
                          onDragOver={(e) => handleDragOver(e, item.id)}
                          onDrop={(e) => handleDrop(e, idx)}
                        >
                          {dragState.overId === item.id && dragState.draggingId !== item.id && (
                            <div className="ts-dropline" />
                          )}
                          <ItemCard
                            item={item}
                            dayTz={day.dominant_tz}
                            state={state}
                            isDragging={dragState.draggingId === item.id}
                            dragHandlers={{
                              onDragStart: handleDragStart(item.id),
                              onDragEnd: handleDragEnd,
                            }}
                          />
                        </div>
                      );
                    })
                  )}
                </div>
              );
            });
          })()
        )}
      </div>
      {day.lodging && (
        <LodgingFooter lodging={day.lodging} onClick={() => state.selectItem(day.lodging!.id)} />
      )}
    </div>
  );
}

/**
 * Soft footer shown at the bottom of each day indicating where the user
 * is sleeping that night. Reads from `day.lodging` which is computed
 * from active checkin/checkout pairs and packages-with-lodging across
 * the whole trip — so the user doesn't have to repeat themselves on
 * every day.
 */
function LodgingFooter({ lodging, onClick }: { lodging: Item; onClick: () => void }): JSX.Element {
  let attrs: Record<string, unknown> = {};
  try {
    attrs = JSON.parse(lodging.attributes_json) as Record<string, unknown>;
  } catch {
    /* ok */
  }
  const property =
    (attrs.property_name as string | undefined) ??
    (attrs.operator as string | undefined) ??
    lodging.location ??
    lodging.title;
  return (
    <div onClick={onClick} className="ts-lodging">
      <span>
        <span className="ts-strong">Tonight</span> · {property}
      </span>
    </div>
  );
}

function DeleteDayPrompt({
  day,
  onCancel,
  onConfirm,
}: {
  day: Day;
  onCancel: () => void;
  onConfirm: (mode: 'shift' | 'leave') => void | Promise<void>;
}): JSX.Element {
  const count = day.items.filter((it) => !it._arrivalShadow && !it._checkInOpen).length;
  return (
    <AppDialog
      title={`Delete ${day.label}?`}
      onClose={onCancel}
      actions={
        <>
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant="danger" onClick={() => void onConfirm('leave')}>
            Delete, leave gap
          </Button>
          <Button variant="delete" onClick={() => void onConfirm('shift')}>
            Delete &amp; shift later days back
          </Button>
        </>
      }
    >
      <p>
        {count > 0
          ? `${count} item${count === 1 ? '' : 's'} will be removed.`
          : 'This day has no items.'}
      </p>
    </AppDialog>
  );
}

/**
 * Checkin/checkout times are flexible boundaries, not appointments.
 * checkin = "earliest you can arrive" (from); checkout = "latest you
 * can leave" (by). Render the time with a leading prefix so the
 * boundary semantic is visible at a glance.
 */
/**
 * A transit (or any item) spans into the next day if its attributes
 * include `arrival_day_offset > 0`, OR if its end_time is earlier than
 * its start_time (a wrap-around clock value typical for overnight
 * flights).
 */
function shortTz(tz: string): string {
  // Strip the IANA region prefix and tidy underscores: "Australia/Sydney" → "Sydney".
  const slash = tz.lastIndexOf('/');
  return (slash >= 0 ? tz.slice(slash + 1) : tz).replace(/_/g, ' ');
}

/**
 * Groups a flat list of items into display rows. Two items go in the
 * same row when they both have explicit participant subsets that don't
 * overlap — this surfaces "Joe flies while the rest do X" as parallel
 * columns rather than sequential blocks.
 *
 * Items without participant restrictions (participant_ids empty / null)
 * always get their own row.
 */
function groupIntoParallelRows(items: Item[]): Item[][] {
  const rows: Item[][] = [];
  for (const item of items) {
    const ids = item.participant_ids;
    const hasRestriction = ids && ids.length > 0;
    if (!hasRestriction) {
      rows.push([item]);
      continue;
    }
    // Find the last row that only has restricted items with non-overlapping sets
    const lastRow = rows[rows.length - 1];
    if (
      lastRow?.every((it) => {
        const otherIds = it.participant_ids;
        if (!otherIds || otherIds.length === 0) return false;
        return !otherIds.some((id) => ids.includes(id));
      })
    ) {
      lastRow.push(item);
    } else {
      rows.push([item]);
    }
  }
  return rows;
}

/**
 * Returns true if moving day.items[fromIdx] to toIdx would violate time order.
 * Only timed items are constrained — untimed items can go anywhere.
 */
function wouldBreakOrder(items: Item[], fromIdx: number, toIdx: number): boolean {
  const reordered = items.slice();
  const [moved] = reordered.splice(fromIdx, 1);
  reordered.splice(toIdx, 0, moved);
  // Check that all consecutive timed items are non-decreasing.
  let lastTime: string | null = null;
  for (const it of reordered) {
    if (!it.start_time) continue;
    if (lastTime && it.start_time < lastTime) return true;
    lastTime = it.start_time;
  }
  return false;
}

/**
 * Days the item's end falls *after* its start, in calendar-day units.
 * 0 → same day, 1 → +1d, 2 → +2d, etc. Used to render "+Nd" hints next
 * to wrap-around end times so a Thursday→Saturday flight reads as +2d
 * instead of +1d.
 */
function dayOffset(item: Item): number {
  try {
    const a = JSON.parse(item.attributes_json) as {
      departure_date?: string;
      arrival_date?: string;
      arrival_day_offset?: number;
    };
    if (a.departure_date && a.arrival_date) {
      const dep = new Date(a.departure_date + 'T12:00:00Z').getTime();
      const arr = new Date(a.arrival_date + 'T12:00:00Z').getTime();
      return Math.max(0, Math.round((arr - dep) / 86_400_000));
    }
    if (a.arrival_day_offset != null) return Math.max(0, a.arrival_day_offset);
  } catch {
    /* fall through */
  }
  if (item.start_time && item.end_time && item.end_time < item.start_time) return 1;
  return 0;
}

/**
 * Minutes the item is expected to occupy. Counts wrap-around as +24h.
 * For multi-day items, adds 24h × arrival_day_offset.
 */
/**
 * Smart per-kind display: derive a primary label + secondary line from
 * the item's structured attributes when present. Falls back to title /
 * location when attributes are empty so older items still render.
 */
function smartDisplay(item: Item): { primary: string; secondary: string | null } {
  let attrs: Record<string, unknown> = {};
  try {
    attrs = JSON.parse(item.attributes_json) as Record<string, unknown>;
  } catch {
    /* ok */
  }
  const get = (k: string): string | null => {
    const v = attrs[k];
    return v == null || v === '' ? null : String(v);
  };

  if (item.kind === 'transit') {
    const mode = get('transit_mode') ?? 'flight';
    const airline = get('airline');
    const flight = get('flight_number');
    const dep = get('departure_airport') ?? get('departure_place');
    const arr = get('arrival_airport') ?? get('arrival_place');
    const seat = get('seat');
    const cabin = get('cabin');
    const operator = [airline, flight].filter(Boolean).join(' ').trim();
    const route = dep && arr ? `${dep} → ${arr}` : null;
    if (item._arrivalShadow) {
      const primary = `Arrives · ${operator || item.title}`;
      const tail = [arr ? `into ${arr}` : null, cabin].filter(Boolean).join(' · ');
      return { primary, secondary: tail || item.location };
    }
    if (item._checkInOpen) {
      return {
        primary: `Online check-in opens · ${operator || item.title}`,
        secondary: route,
      };
    }
    const primary = operator || item.title;
    const modeWord = mode === 'train' ? 'Train' : mode === 'drive' ? 'Drive' : null;
    const tail = [
      modeWord && !operator ? modeWord : null,
      route,
      mode === 'flight' ? cabin : null,
      seat ? `seat ${seat}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    return { primary, secondary: tail || item.location };
  }

  if (item.kind === 'checkin' || item.kind === 'checkout') {
    const property = get('property_name');
    const room = get('room_type');
    const party = get('party_size');
    const primary = property
      ? `${item.kind === 'checkin' ? 'Check-in' : 'Check-out'} · ${property}`
      : item.title;
    const tail = [room, party ? `party of ${party}` : null].filter(Boolean).join(' · ');
    return { primary, secondary: tail || get('address') || item.location };
  }

  if (item.kind === 'meal') {
    const mealType = get('meal_type');
    const venue = get('venue_name');
    const cuisine = get('cuisine');
    const party = get('party_size');
    const price = get('price_level');
    const mealLabel = mealType ? mealType[0].toUpperCase() + mealType.slice(1) : 'Meal';
    const primary = venue ? `${mealLabel} · ${venue}` : mealLabel;
    const tail = [cuisine, party ? `party of ${party}` : null, price].filter(Boolean).join(' · ');
    return { primary, secondary: tail || get('address') || item.location };
  }

  if (item.kind === 'reservation') {
    const venue = get('venue_name');
    const party = get('party_size');
    const cat = get('category');
    const price = get('price_level');
    const primary = venue ?? item.title;
    const tail = [cat, party ? `party of ${party}` : null, price].filter(Boolean).join(' · ');
    return { primary, secondary: tail || get('address') || item.location };
  }

  if (item.kind === 'package') {
    const operator = get('operator');
    const includesLodging = get('includes_lodging') === 'yes';
    const includesMeals = get('includes_meals');
    const endDate = get('end_date');
    const primary = item.title;
    const tail = [
      operator,
      endDate ? `through ${endDate}` : null,
      includesLodging ? 'lodging' : null,
      includesMeals === 'yes' ? 'all meals' : includesMeals === 'some' ? 'some meals' : null,
    ]
      .filter(Boolean)
      .join(' · ');
    return { primary, secondary: tail || item.location };
  }

  if (item.kind === 'activity') {
    const venue = get('venue_name');
    const ticket = get('ticket_required');
    const price = get('price');
    const dur = get('duration_min');
    const primary = venue ?? item.title;
    const tail = [ticket === 'yes' ? 'ticket' : null, price, dur ? `${dur} min` : null]
      .filter(Boolean)
      .join(' · ');
    return { primary, secondary: tail || get('address') || item.location };
  }

  return { primary: item.title, secondary: item.location };
}

function formatDuration(min: number): string {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h >= 24) {
    const d = Math.floor(h / 24);
    const rh = h % 24;
    return rh > 0 ? `${d}d ${rh}h` : `${d}d`;
  }
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function durationMinutes(item: Item): number | null {
  if (!item.start_time || !item.end_time) return null;
  let extraDays = 0;
  try {
    const a = JSON.parse(item.attributes_json) as {
      departure_date?: string;
      arrival_date?: string;
      arrival_day_offset?: number;
    };
    if (a.departure_date && a.arrival_date) {
      const dep = new Date(a.departure_date + 'T12:00:00Z').getTime();
      const arr = new Date(a.arrival_date + 'T12:00:00Z').getTime();
      extraDays = Math.max(0, Math.round((arr - dep) / 86_400_000));
    } else {
      extraDays = Math.max(0, a.arrival_day_offset ?? 0);
    }
  } catch {
    /* keep 0 */
  }

  // tz-aware: treat departure clock in `tz`, arrival clock in `end_tz`,
  // converting both to UTC instants. Required for any cross-zone flight
  // (a 16:30 CT → 19:03 PT flight is 4h33m elapsed, NOT 2h33m).
  if (item.tz && item.end_tz && item.day_date) {
    const startUtc = wallClockToUtc(item.day_date, item.start_time, item.tz);
    const endDate = addDaysIso(item.day_date, extraDays);
    const endUtc = wallClockToUtc(endDate, item.end_time, item.end_tz);
    let diff = Math.round((endUtc - startUtc) / 60000);
    if (diff < 0 && extraDays === 0) diff += 24 * 60;
    // Negative even after the +1d offset means the source data is
    // self-contradictory (e.g. arrival_date set to +1d when it should
    // be +2d). Refuse to display a misleading negative duration —
    // detectFlightTimingErrors surfaces it as a day warning instead.
    if (diff < 0) return null;
    return diff;
  }

  // tz-less fallback: clock subtraction with wraparound.
  const [h1, m1] = item.start_time.split(':').map(Number);
  const [h2, m2] = item.end_time.split(':').map(Number);
  let mins = h2 * 60 + m2 - (h1 * 60 + m1);
  if (mins < 0) mins += 24 * 60;
  const total = mins + extraDays * 24 * 60;
  return total < 0 ? null : total;
}

function utcOffsetMinutes(date: Date, tz: string): number {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = fmt.formatToParts(date);
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return Math.round((asUtc - date.getTime()) / 60000);
}

function wallClockToUtc(date: string, time: string, tz: string): number {
  const naive = new Date(`${date}T${time}:00Z`).getTime();
  let off = utcOffsetMinutes(new Date(naive), tz);
  const utc = naive - off * 60000;
  off = utcOffsetMinutes(new Date(utc), tz);
  return naive - off * 60000;
}

function addDaysIso(date: string, days: number): string {
  const d = new Date(date + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function flexPrefix(item: Item): string {
  if (!item.start_time) return '';
  if (item.kind === 'checkin') return 'from ';
  if (item.kind === 'checkout') return 'by ';
  return '';
}
function flexLabel(item: Item): string | null {
  if (item.kind === 'checkin') return 'Earliest possible arrival';
  if (item.kind === 'checkout') return 'Latest possible departure';
  return null;
}

function minutesBetween(a: string, b: string): number {
  const [h1, m1] = a.split(':').map(Number);
  const [h2, m2] = b.split(':').map(Number);
  return h2 * 60 + m2 - (h1 * 60 + m1);
}

/**
 * Gap from `prev`'s end (or its start if it's an instant event) to
 * `next`'s start. Honors time zones when both items declare them — a
 * flight that lands at DXB 06:00 (Asia/Dubai) followed by a SYD lunch
 * at 13:00 (Australia/Sydney) shouldn't read as "7h between" if the
 * Dubai arrival was actually closer to the lunch in real elapsed time.
 */
function gapMinutes(prev: Item, next: Item): number {
  const prevEndTime = prev.end_time ?? prev.start_time!;
  const prevEndTz = (prev.end_time ? prev.end_tz : prev.tz) ?? prev.tz ?? null;
  const prevEndDate =
    prev.end_time && prev.end_time < (prev.start_time ?? '')
      ? addDaysIso(prev.day_date, 1)
      : prev.day_date;
  if (prevEndTz && next.tz) {
    const a = wallClockToUtc(prevEndDate, prevEndTime, prevEndTz);
    const b = wallClockToUtc(next.day_date, next.start_time!, next.tz);
    return Math.round((b - a) / 60000);
  }
  return minutesBetween(prevEndTime, next.start_time!);
}

function GapPill({ minutes, label }: { minutes: number; label: string }): JSX.Element {
  const text =
    minutes >= 60
      ? `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ''}`
      : `${minutes}m`;
  return (
    <div title={label} className="ts-gap">
      <span>{text} between</span>
    </div>
  );
}

function AnytimeDivider(): JSX.Element {
  return (
    <div className="ts-rule">
      <span>Anytime</span>
    </div>
  );
}

/**
 * Per-day warning banner. Dismissals are persisted in localStorage
 * keyed by trip id + day date + a fingerprint of the warning set, so
 * closing a warning sticks across reloads. Re-appears when the
 * underlying warnings change (new warning text → different fingerprint
 * → fresh banner) so we don't accidentally hide new problems.
 */
function WarningBanner({
  warnings,
  dayDate,
  tripId,
}: {
  warnings: string[];
  dayDate: string;
  tripId: number;
}): JSX.Element | null {
  const fingerprint = warnings.join('|');
  const storageKey = `tripsheet:warn-dismiss:${tripId}:${dayDate}`;
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(storageKey) === fingerprint;
    } catch {
      return false;
    }
  });
  // If the warning set changes (e.g. a new issue surfaces), reset dismissal.
  useEffect(() => {
    try {
      setDismissed(localStorage.getItem(storageKey) === fingerprint);
    } catch {
      setDismissed(false);
    }
  }, [storageKey, fingerprint]);

  if (warnings.length === 0 || dismissed) return null;
  return (
    <div className="ts-banner">
      <Banner
        tone="warn"
        action={
          <IconButton
            icon="close"
            label="Dismiss"
            variant="ghost"
            size="sm"
            onClick={() => {
              try {
                localStorage.setItem(storageKey, fingerprint);
              } catch {
                /* ok */
              }
              setDismissed(true);
            }}
          />
        }
      >
        {warnings.map((w, i) => (
          <span key={i} className="ss-small ts-line">
            {i === 0 ? '' : '· '}
            {w}
          </span>
        ))}
      </Banner>
    </div>
  );
}

function ItemCard({
  item,
  dayTz,
  state,
  isDragging,
  dragHandlers,
}: {
  item: Item;
  dayTz: string | null;
  state: EditorState;
  isDragging: boolean;
  dragHandlers: { onDragStart: (e: React.DragEvent) => void; onDragEnd: () => void };
}): JSX.Element {
  // Online check-in markers are read-only derived entries — clicking opens
  // the parent flight.
  if (item._checkInOpen) {
    const { primary } = smartDisplay(item);
    return (
      <div onClick={() => state.selectItem(item._parentItemId ?? item.id)} className="ts-checkin">
        <span className="ts-strong">{item.start_time}</span>
        <span className="ts-ellipsis">{primary}</span>
      </div>
    );
  }

  // Arrival shadows are read-only markers — clicking opens the original item.
  if (item._arrivalShadow) {
    const { primary, secondary } = smartDisplay(item);
    return (
      <div onClick={() => state.selectItem(item.id)} className="ts-shadow">
        <div className="ss-row ts-nowrap ts-top">
          <span className="ts-time">
            {item.start_time ?? '—'}
            {item.tz && item.tz !== dayTz && <span>{shortTz(item.tz)}</span>}
          </span>
          <div className="ts-grow">
            <div className="ts-title">
              <TypeDot kind={item.kind} />
              <span>{primary}</span>
            </div>
            {secondary && <div className="ts-sub">{secondary}</div>}
          </div>
        </div>
      </div>
    );
  }

  const {
    selectedItemId,
    selectItem,
    updateItem,
    deleteItem,
    duplicateItem,
    duplicatingId,
    flyingItemId,
    commentCounts,
    participants,
  } = state;
  const isSelected = selectedItemId === item.id;
  const isFlying = flyingItemId === item.id;
  const isDimTarget = duplicatingId === item.id;
  const commentCount = commentCounts[item.id] ?? 0;
  const confirmed = !!item.confirmation;
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const duration = durationMinutes(item);
  // Card height grows ~6px per 15 minutes of duration, capped so an
  // overnight flight doesn't dominate the day. Untimed/instant items
  // stay at the base height.
  const heightBoost = duration ? Math.min(160, Math.round(duration / 15) * 6) : 0;

  return (
    <div
      data-item-id={item.id}
      data-kind={item.kind}
      className={[
        'ss-panel ts-card',
        duration ? 'ts-long' : '',
        isSelected ? 'ts-selected' : '',
        isDimTarget ? 'ts-moving' : '',
        isDragging ? 'ts-dragging' : '',
        isFlying ? 'ts-flying' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      draggable
      {...dragHandlers}
      onClick={() => selectItem(isSelected ? null : item.id)}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuPos({ x: e.clientX, y: e.clientY });
      }}
      style={{ minHeight: 44 + heightBoost }}
    >
      {isDimTarget && (
        <div className="ts-badge">
          <Tag tone="info">Move me</Tag>
        </div>
      )}

      <div className="ss-row ts-nowrap ts-top">
        <div>
          <span
            title={[flexLabel(item), item.tz].filter(Boolean).join(' · ') || undefined}
            className="ts-time"
          >
            {flexPrefix(item)}
            {item.start_time ?? '—'}
            {item.tz && item.tz !== dayTz && <span>{shortTz(item.tz)}</span>}
            {item.end_time && item.end_time !== item.start_time && (
              <span>
                –{item.end_time}
                {(() => {
                  const n = dayOffset(item);
                  return n > 0 ? ` +${n}d` : '';
                })()}
                {item.end_tz && item.end_tz !== item.tz && <span>{shortTz(item.end_tz)}</span>}
              </span>
            )}
          </span>
        </div>

        <div className="ts-grow">
          {(() => {
            const { primary, secondary } = smartDisplay(item);
            return (
              <>
                <div className="ts-title">
                  <TypeDot kind={item.kind} />
                  <span className="ts-grow ts-ellipsis">{primary}</span>
                </div>
                {secondary && <div className="ts-sub ts-ellipsis">{secondary}</div>}
              </>
            );
          })()}
        </div>

        <div className="ss-row ts-nowrap">
          {!confirmed && <div title="Unconfirmed" className="ts-unconfirmed" />}
          {commentCount > 0 && (
            <span className="ts-count-comments">
              <Svg d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" size={12} />
              {commentCount}
            </span>
          )}
          {item.source_doc_id != null && (
            <a
              href={`/api/uploads/${item.source_doc_id}/file`}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              title="Open the source PDF this item came from"
              className="ts-iconlink"
            >
              <Svg
                d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"
                size={14}
              />
            </a>
          )}
          <Avatar name={item.created_by_name} userId={item.created_by} size={24} />
        </div>
      </div>

      {(duration != null || (item.participant_ids && item.participant_ids.length > 0)) && (
        <div className="ts-meta">
          {(duration != null || item.end_time) && (
            <div className="ss-row ts-strong">
              {duration != null && <span>{formatDuration(duration)}</span>}
              {item.end_time && (
                <span className="ss-muted">
                  {duration != null ? '· ' : ''}ends {item.end_time}
                  {(() => {
                    const n = dayOffset(item);
                    return n > 0 ? ` (+${n}d)` : '';
                  })()}
                </span>
              )}
            </div>
          )}
          <ParticipantDots item={item} participants={participants} />
        </div>
      )}

      {isSelected && (
        <div className="ts-actions" onClick={(e) => e.stopPropagation()}>
          <TypePill kind={item.kind} />
          <div className="ts-grow" />
          <Button
            size="sm"
            variant="ghost"
            icon="check"
            className={confirmed ? 'ts-good' : undefined}
            title={confirmed ? 'Mark unconfirmed' : 'Mark confirmed'}
            onClick={() =>
              void updateItem(item.id, { confirmation: confirmed ? null : 'confirmed' })
            }
          >
            {confirmed ? 'Confirmed' : 'Unconfirmed'}
          </Button>
          <IconButton
            icon="copy"
            label="Duplicate"
            variant="ghost"
            size="sm"
            onClick={() => void duplicateItem(item.id)}
          />
          <Confirm
            size="sm"
            question={`Delete ${smartDisplay(item).primary}?`}
            action="Delete"
            onConfirm={() => void deleteItem(item.id)}
          >
            <Icon name="trash" size={14} />
            <span className="ss-sr">Delete this item</span>
          </Confirm>
        </div>
      )}

      {menuPos && (
        <ItemContextMenu
          x={menuPos.x}
          y={menuPos.y}
          onClose={() => setMenuPos(null)}
          onCopy={() => {
            void navigator.clipboard.writeText(itemAsText(item));
            setMenuPos(null);
          }}
          onDelete={() => {
            void deleteItem(item.id);
            setMenuPos(null);
          }}
        />
      )}
    </div>
  );
}

/** Small colored name-initial dots for the subset of participants on this item. */
function ParticipantDots({
  item,
  participants,
}: {
  item: Item;
  participants: Participant[];
}): JSX.Element | null {
  const ids = item.participant_ids;
  if (!ids || ids.length === 0) return null;
  const attending = participants.filter((p) => ids.includes(p.id));
  if (attending.length === 0) return null;
  return (
    <div className="ss-row">
      {attending.map((p) => {
        const hue = p.color_hue ?? 200;
        const initials = p.display_name
          .split(/\s+/)
          .map((w) => w[0])
          .join('')
          .slice(0, 2)
          .toUpperCase();
        return (
          <div
            key={p.id}
            title={p.display_name}
            className="ts-person"
            style={cssVars({ '--hue': hue, '--size': '20px' })}
          >
            {initials}
          </div>
        );
      })}
    </div>
  );
}

function ItemContextMenu({
  x,
  y,
  onClose,
  onCopy,
  onDelete,
}: {
  x: number;
  y: number;
  onClose: () => void;
  onCopy: () => void;
  onDelete: () => void;
}): JSX.Element {
  const [confirmingDel, setConfirmingDel] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // The design system's Menu hangs under its own button; this one opens where the pointer is.
  useEffect(() => {
    const before = document.activeElement;
    menuRef.current?.querySelector('button')?.focus();
    return () => {
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = [...(menuRef.current?.querySelectorAll('button') ?? [])];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    all[(at + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
  };

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="ts-catcher"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={menuRef}
        role="menu"
        aria-label="Item"
        className="ss-pop-box ss-menu ts-context"
        style={{ top: y, left: Math.min(x, window.innerWidth - 220) }}
        onKeyDown={onKeyDown}
      >
        <button type="button" role="menuitem" onClick={onCopy} className="ss-menu-item">
          Copy as text
        </button>
        <button
          type="button"
          role="menuitem"
          data-tone="bad"
          onClick={confirmingDel ? onDelete : () => setConfirmingDel(true)}
          className="ss-menu-item"
        >
          {confirmingDel ? 'Click again to delete' : 'Delete'}
        </button>
      </div>
    </div>
  );
}

function itemAsText(item: Item): string {
  const lines: string[] = [];
  const time = item.start_time
    ? item.end_time && item.end_time !== item.start_time
      ? `${item.start_time}–${item.end_time}`
      : item.start_time
    : '';
  lines.push(`${time ? time + ' · ' : ''}${item.title}`);
  if (item.location) lines.push(`  ${item.location}`);
  let attrs: Record<string, unknown> = {};
  try {
    attrs = JSON.parse(item.attributes_json) as Record<string, unknown>;
  } catch {
    /* ok */
  }
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === '') continue;
    lines.push(`  ${k}: ${String(v)}`);
  }
  if (item.confirmation) lines.push(`  confirmation: ${item.confirmation}`);
  if (item.url) lines.push(`  ${item.url}`);
  if (item.notes) lines.push(`  notes: ${item.notes}`);
  return lines.join('\n');
}

function DuplicateOverlay({ state }: { state: EditorState }): JSX.Element | null {
  const { duplicatingId, confirmDuplicate, cancelDuplicate } = state;
  if (!duplicatingId) return null;
  return (
    <>
      <div className="ts-scrim" />
      <div className="ss-panel ts-movebar">
        <Svg d="M5 12h14M12 5l7 7-7 7" />
        <span className="ss-muted">Drag to reposition, then</span>
        <Button size="sm" variant="primary" onClick={confirmDuplicate}>
          Confirm
        </Button>
        <Button size="sm" onClick={() => void cancelDuplicate()}>
          Cancel
        </Button>
      </div>
    </>
  );
}
