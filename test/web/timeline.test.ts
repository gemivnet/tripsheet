import { describe, it, expect } from '@jest/globals';
import type { Item } from '../../web/src/api.js';
import { formatDetail } from '../../web/src/components/PreviewTab.js';
import { dropIndex, reorderDay } from '../../web/src/components/reorder.js';
import { buildDays } from '../../web/src/components/shared.js';

const TRIP = { start_date: '2030-01-10', end_date: '2030-01-14' };

function item(id: number, over: Partial<Item>): Item {
  return {
    id,
    trip_id: 1,
    day_date: '2030-01-12',
    kind: 'activity',
    title: `Item ${id}`,
    start_time: null,
    end_time: null,
    location: null,
    confirmation: null,
    sort_order: 0,
    tz: null,
    end_tz: null,
    attributes_json: '{}',
    ...over,
  } as Item;
}

const shown = (items: Item[]): number[] =>
  buildDays(TRIP, items)
    .find((d) => d.date === '2030-01-12')!
    .items.map((i) => i.id);

describe('dragging an item within a day', () => {
  // Entered evening first, so the stored order differs from the displayed (by time) one.
  const items = [item(1, { start_time: '20:00' }), item(2, { start_time: '08:00' }), item(3, {})];

  it('moves the item that was dragged and leaves the others in place', () => {
    expect(shown(items)).toEqual([2, 1, 3]);
    const order = reorderDay(items, '2030-01-12', 2, 0);
    expect(shown(items.map((i) => ({ ...i, sort_order: order.get(i.id)! })))).toEqual([3, 2, 1]);
  });
});

describe('dropping onto a day with an arrival marker', () => {
  it('does not count the marker', () => {
    const marker = item(9, { _arrivalShadow: true });
    const [x, y] = [item(1, {}), item(2, {})];
    expect([x, y].map((t) => dropIndex([marker, x, y], t))).toEqual([0, 1]);
  });
});

describe('where the night is spent', () => {
  const hotel = (id: number, kind: 'checkin' | 'checkout', location: string, day_date: string) =>
    item(id, { kind, location, day_date });

  it('shows the new hotel on a day that changes hotels, whichever was entered first', () => {
    const items = [
      hotel(1, 'checkin', 'Hotel A', '2030-01-10'),
      hotel(2, 'checkin', 'Hotel B', '2030-01-12'),
      hotel(3, 'checkout', 'Hotel A', '2030-01-12'),
    ];
    expect(buildDays(TRIP, items).map((d) => d.lodging?.location ?? null)).toEqual([
      'Hotel A',
      'Hotel A',
      'Hotel B',
      'Hotel B',
      'Hotel B',
    ]);
  });

  it('keeps the new hotel when two rooms of the old one check out', () => {
    const items = [
      hotel(1, 'checkin', 'Hotel A', '2030-01-10'),
      hotel(2, 'checkin', 'Hotel B', '2030-01-12'),
      hotel(3, 'checkout', 'Hotel A', '2030-01-12'),
      hotel(4, 'checkout', 'Hotel A', '2030-01-12'),
    ];
    const nights = (list: Item[]) => buildDays(TRIP, list).map((d) => d.lodging?.location ?? null);
    const expected = ['Hotel A', 'Hotel A', 'Hotel B', 'Hotel B', 'Hotel B'];
    expect(nights(items)).toEqual(expected);
    // The first stay was never entered.
    expect(nights(items.slice(1)).slice(2)).toEqual(expected.slice(2));
    // Two rooms at the new hotel.
    const second = hotel(5, 'checkin', 'Hotel B', '2030-01-12');
    expect(nights([...items, second])).toEqual(expected);
  });

  it('shows nothing after a check-in and check-out at the same place on one day', () => {
    const items = [
      hotel(1, 'checkin', 'Hotel A', '2030-01-12'),
      hotel(2, 'checkout', 'Hotel A', '2030-01-12'),
    ];
    expect(buildDays(TRIP, items).every((d) => d.lodging === null)).toBe(true);
  });
});

describe('print preview', () => {
  it('shows the route of a train and the confirmation of every booking', () => {
    const train = item(1, {
      kind: 'transit',
      confirmation: 'TEST01',
      attributes_json: JSON.stringify({
        transit_mode: 'train',
        airline: 'Rail Co',
        departure_place: 'Springfield',
        arrival_place: 'Shelbyville',
      }),
    });
    expect(formatDetail(train).secondary).toBe('Springfield → Shelbyville · conf TEST01');
    const checkin = item(2, { kind: 'checkin', confirmation: 'TEST02' });
    expect(formatDetail(checkin).secondary).toBe('conf TEST02');
    const show = item(3, { kind: 'reservation', confirmation: 'TEST03' });
    expect(formatDetail(show).secondary).toBe('res # TEST03');
  });
});
