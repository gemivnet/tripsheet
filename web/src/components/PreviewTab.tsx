import { useState } from 'react';
import { Button, Segmented, Toolbar } from 'stylesheet/react';
import type { Item } from '../api.js';
import type { Day } from './shared.js';
import type { EditorState } from './editor-state.js';

type PrintMode = 'condensed' | 'per-day';

/**
 * Pretty-print preview of the trip — what it'd look like as a printable
 * itinerary for sharing or carrying around. Two layouts:
 *  - condensed: one running list, all days on the same page
 *  - per-day:   each day gets its own page break (`page-break-after`)
 *
 * Print is invoked via window.print() after applying a `data-mode`
 * attribute that the @media print rules in styles.css key off of.
 */
export function PreviewTab({ state }: { state: EditorState }): JSX.Element {
  const { trip, days } = state;
  const [mode, setMode] = useState<PrintMode>('per-day');

  const print = (): void => {
    window.open(`/api/trips/${trip.id}/export/pdf?mode=${mode}`, '_blank');
  };

  return (
    <div className="ts-flush">
      <div className="preview-toolbar no-print ts-toolbar">
        <Toolbar
          end={
            <Button variant="primary" size="sm" onClick={print}>
              Print
            </Button>
          }
        >
          <span className="ss-label">Layout:</span>
          <Segmented
            label="Layout"
            options={[
              { value: 'per-day', label: 'Per-day pages' },
              { value: 'condensed', label: 'Condensed' },
            ]}
            value={mode}
            onChange={(m) => setMode(m === 'condensed' ? 'condensed' : 'per-day')}
          />
        </Toolbar>
      </div>

      <div data-mode={mode} className="preview-page ts-preview">
        <header className="ts-block">
          <h1>{trip.name}</h1>
          <div className="ss-muted ss-small">
            {trip.start_date} → {trip.end_date}
            {trip.destination && <> · {trip.destination}</>}
          </div>
          {trip.goals && <div className="ss-well ss-small ts-italic ts-block">{trip.goals}</div>}
        </header>

        {days.map((day, i) => (
          <DaySection key={day.date} day={day} dayIndex={i} mode={mode} />
        ))}
      </div>
    </div>
  );
}

function DaySection({
  day,
  dayIndex,
  mode,
}: {
  day: Day;
  dayIndex: number;
  mode: PrintMode;
}): JSX.Element {
  const dateObj = new Date(day.date + 'T12:00:00');
  return (
    <section
      className="preview-day ts-day"
      data-mode={mode}
      style={{ breakAfter: mode === 'per-day' ? 'page' : undefined }}
    >
      <div className="ss-row ts-preview-head">
        <span className="ts-h2">Day {dayIndex + 1}</span>
        <span className="ss-muted">
          {dateObj.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
        </span>
        <div className="ts-grow" />
        <span className="ss-muted ss-small">
          {day.items.length} {day.items.length === 1 ? 'item' : 'items'}
        </span>
      </div>

      {day.items.length === 0 ? (
        <div className="ss-muted ss-small ts-italic">(open day)</div>
      ) : (
        <div className="ss-stack">
          {day.items.map((item) => (
            <PreviewItem key={item.id} item={item} />
          ))}
        </div>
      )}
    </section>
  );
}

function PreviewItem({ item }: { item: Item }): JSX.Element {
  const time = formatTime(item);
  const detail = formatDetail(item);
  return (
    <div className="ts-preview-item">
      <div className="ss-muted ss-small ts-when">{time}</div>
      <div>
        <div className="ts-strong">{detail.primary}</div>
        {detail.secondary && <div className="ss-muted ss-small">{detail.secondary}</div>}
        {item.notes && <div className="ss-muted ss-small ts-italic">{item.notes}</div>}
      </div>
    </div>
  );
}

function formatTime(item: Item): string {
  if (!item.start_time) return '—';
  if (item.kind === 'checkin') return `from ${item.start_time}`;
  if (item.kind === 'checkout') return `by ${item.start_time}`;
  if (item.end_time && item.end_time !== item.start_time) {
    return `${item.start_time}–${item.end_time}`;
  }
  return item.start_time;
}

export function formatDetail(item: Item): { primary: string; secondary: string | null } {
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
    const airline = get('airline');
    const flight = get('flight_number');
    // Trains and drives store places instead of airport codes.
    const dep = get('departure_airport') ?? get('departure_place');
    const arr = get('arrival_airport') ?? get('arrival_place');
    const seat = get('seat');
    const conf = item.confirmation ?? get('confirmation');
    const primary = [airline, flight].filter(Boolean).join(' ') || item.title;
    const tail = [
      dep && arr ? `${dep} → ${arr}` : null,
      get('cabin'),
      seat ? `seat ${seat}` : null,
      conf ? `conf ${conf}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    return { primary, secondary: tail || item.location };
  }
  if (item.kind === 'checkin' || item.kind === 'checkout') {
    const property = get('property_name');
    const room = get('room_type');
    const conf = item.confirmation ?? get('confirmation');
    return {
      primary: property
        ? `${item.kind === 'checkin' ? 'Check-in' : 'Check-out'} · ${property}`
        : item.title,
      secondary:
        [get('address'), room, conf ? `conf ${conf}` : null].filter(Boolean).join(' · ') ||
        item.location,
    };
  }
  if (item.kind === 'meal') {
    const mealType = get('meal_type');
    const venue = get('venue_name');
    const party = get('party_size');
    const mealLabel = mealType ? mealType[0].toUpperCase() + mealType.slice(1) : 'Meal';
    return {
      primary: venue ? `${mealLabel} · ${venue}` : mealLabel,
      secondary:
        [
          get('cuisine'),
          party ? `party of ${party}` : null,
          item.confirmation ? `res # ${item.confirmation}` : null,
          get('address'),
        ]
          .filter(Boolean)
          .join(' · ') || item.location,
    };
  }

  if (item.kind === 'reservation') {
    const venue = get('venue_name');
    const party = get('party_size');
    const resvNum = item.confirmation ?? get('reservation_number');
    return {
      primary: venue ?? item.title,
      secondary:
        [
          get('category'),
          party ? `party of ${party}` : null,
          resvNum ? `res # ${resvNum}` : null,
          get('address'),
        ]
          .filter(Boolean)
          .join(' · ') || item.location,
    };
  }
  if (item.kind === 'activity') {
    return {
      primary: get('venue_name') ?? item.title,
      secondary:
        [get('address'), item.hours, get('price')].filter(Boolean).join(' · ') || item.location,
    };
  }
  if (item.kind === 'package') {
    return {
      primary: item.title,
      secondary:
        [
          get('operator'),
          get('end_date') ? `through ${get('end_date')}` : null,
          get('includes_lodging') === 'yes' ? 'lodging incl.' : null,
          get('includes_meals') === 'yes' ? 'all meals incl.' : null,
          item.confirmation ? `conf ${item.confirmation}` : null,
        ]
          .filter(Boolean)
          .join(' · ') || item.location,
    };
  }
  return { primary: item.title, secondary: item.location };
}
