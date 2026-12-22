import { describe, it, expect } from '@jest/globals';
import { buildPdfHtml } from '../../src/routes/pdfTemplate.js';

const TRIP = {
  name: 'Destination A <draft>',
  start_date: '2030-01-10',
  end_date: '2030-01-12',
  destination: 'Springfield',
  goals: 'Eat "well" & rest.',
};

let nextId = 1;
function item(over: Record<string, unknown>) {
  return {
    id: nextId++,
    kind: 'activity',
    title: 'Untitled',
    day_date: '2030-01-10',
    start_time: null,
    end_time: null,
    location: null,
    hours: null,
    cost: null,
    notes: null,
    confirmation: null,
    attributes_json: '{}',
    sort_order: 0,
    ...over,
  } as Parameters<typeof buildPdfHtml>[1][number];
}

const sections = (html: string): string[] => html.split('<section class="day"').slice(1);

describe('buildPdfHtml', () => {
  it('escapes everything that comes from the trip and its items', () => {
    const html = buildPdfHtml(
      TRIP,
      [item({ title: '<script>alert(1)</script>', notes: 'Tom & "Jerry"' })],
      'per-day',
    );
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('<title>Destination A &lt;draft&gt;</title>');
    expect(html).toContain('Eat &quot;well&quot; &amp; rest.');
    expect(html).toContain('Tom &amp; &quot;Jerry&quot;');
  });

  it('lists every trip day, open days included, plus stray item dates', () => {
    const html = buildPdfHtml(
      TRIP,
      [
        item({ day_date: '2030-01-11', title: 'Museum' }),
        item({ day_date: '2030-01-14', title: 'After the trip' }),
      ],
      'condensed',
    );
    const days = sections(html);
    expect(days).toHaveLength(4);
    expect(days[0]).toContain('(open day)');
    expect(days[0]).toContain('Thursday, January 10');
    expect(days[1]).toContain('Museum');
    expect(days[3]).toContain('After the trip');
    expect(html).not.toContain('break-after: page');
  });

  it('breaks pages per day only in per-day mode', () => {
    expect(buildPdfHtml(TRIP, [], 'per-day')).toContain('break-after: page');
  });

  it('orders a day by sort order, then time, then id', () => {
    const html = buildPdfHtml(
      TRIP,
      [
        item({ title: 'Late', start_time: '20:00', sort_order: 0 }),
        item({ title: 'Early', start_time: '08:00', sort_order: 0 }),
        item({ title: 'Pinned last', start_time: '06:00', sort_order: 5 }),
      ],
      'condensed',
    );
    const at = (s: string) => html.indexOf(s);
    expect(at('Early')).toBeLessThan(at('Late'));
    expect(at('Late')).toBeLessThan(at('Pinned last'));
  });

  it('renders kind-specific lines', () => {
    const html = buildPdfHtml(
      TRIP,
      [
        item({
          kind: 'transit',
          title: 'Flight',
          start_time: '18:00',
          end_time: '06:30',
          confirmation: 'ABC123',
          attributes_json: JSON.stringify({
            airline: 'XX',
            flight_number: '42',
            departure_airport: 'JFK',
            arrival_airport: 'LHR',
            seat: '12A',
          }),
        }),
        item({
          kind: 'checkin',
          title: 'Check-in',
          start_time: '15:00',
          attributes_json: JSON.stringify({ property_name: 'A hotel', room_type: 'Twin' }),
        }),
        item({
          kind: 'meal',
          title: 'Meal',
          attributes_json: JSON.stringify({ meal_type: 'dinner', venue_name: 'A restaurant' }),
        }),
      ],
      'condensed',
    );
    expect(html).toContain('XX 42');
    expect(html).toContain('JFK → LHR · seat 12A · conf ABC123');
    expect(html).toContain('18:00–06:30');
    expect(html).toContain('Check-in · A hotel');
    expect(html).toContain('from 15:00');
    expect(html).toContain('Dinner · A restaurant');
  });

  it('keeps the route of a train that also has a confirmation', () => {
    const html = buildPdfHtml(
      TRIP,
      [
        item({
          kind: 'transit',
          confirmation: 'TEST01',
          attributes_json: JSON.stringify({
            transit_mode: 'train',
            airline: 'Rail Co',
            departure_place: 'Springfield',
            arrival_place: 'Shelbyville',
          }),
        }),
      ],
      'condensed',
    );
    expect(html).toContain('Springfield → Shelbyville · conf TEST01');
  });

  it('lists untimed items after the timed ones', () => {
    const html = buildPdfHtml(
      TRIP,
      [item({ title: 'Anytime' }), item({ title: 'Morning', start_time: '08:00' })],
      'condensed',
    );
    expect(html.indexOf('Morning')).toBeLessThan(html.indexOf('Anytime'));
  });
});
