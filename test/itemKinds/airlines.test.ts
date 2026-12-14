import { describe, it, expect } from '@jest/globals';
import {
  normalizeAirlineCode,
  formatFlightNumber,
  checkInWindowHours,
} from '../../src/itemKinds/airlines.js';
import { defForKind } from '../../src/itemKinds/index.js';

/**
 * Smoke tests for the airline normalizer. Pure-function module — no DB,
 * no network — so this also doubles as a "is the test runner wired up
 * at all" sanity check on CI.
 */
describe('normalizeAirlineCode', () => {
  it('folds full names onto IATA codes', () => {
    expect(normalizeAirlineCode('Southwest')).toBe('WN');
    expect(normalizeAirlineCode('southwest airlines')).toBe('WN');
    expect(normalizeAirlineCode('American Airlines')).toBe('AA');
    expect(normalizeAirlineCode('Lufthansa')).toBe('LH');
  });
  it('passes IATA codes through unchanged', () => {
    expect(normalizeAirlineCode('AA')).toBe('AA');
    expect(normalizeAirlineCode('aa')).toBe('AA');
  });
  it('preserves unknown carriers as the user typed them', () => {
    // We never silently drop a name we don't recognise; the user can
    // still see what they entered and add a mapping later.
    expect(normalizeAirlineCode('Some Tiny Airline')).toBe('Some Tiny Airline');
  });
  it('returns null for empty/null input', () => {
    expect(normalizeAirlineCode(null)).toBeNull();
    expect(normalizeAirlineCode('')).toBeNull();
    expect(normalizeAirlineCode('   ')).toBeNull();
  });
});

describe('formatFlightNumber', () => {
  it('reformats glommed numbers to "XX 1234"', () => {
    expect(formatFlightNumber('AA', 'AA2364')).toBe('AA 2364');
    expect(formatFlightNumber('American', 'aa-2364')).toBe('AA 2364');
    expect(formatFlightNumber('Southwest', '1234')).toBe('WN 1234');
  });
  it('keeps already-formatted numbers stable (idempotent)', () => {
    expect(formatFlightNumber('AA', 'AA 2364')).toBe('AA 2364');
  });
  it('returns the digit portion alone when carrier is unknown', () => {
    expect(formatFlightNumber('Some Tiny Airline', '0042')).toBe('Some Tiny Airline 0042');
  });
  it('reads a carrier from the number only when it is a whole designator', () => {
    expect(formatFlightNumber(null, 'AA2364')).toBe('AA 2364');
    expect(formatFlightNumber(null, 'aa-2364')).toBe('AA 2364');
    expect(formatFlightNumber(null, 'U2 123')).toBe('U2 123');
    expect(formatFlightNumber(null, '9W 12')).toBe('9W 12');
    expect(formatFlightNumber(null, 'baw12')).toBe('BAW 12');
    expect(formatFlightNumber(null, '2364')).toBe('2364');
    expect(formatFlightNumber(null, '171')).toBe('171');
    expect(formatFlightNumber(null, 'Flight 12')).toBe('12');
  });
});

describe('checkInWindowHours', () => {
  it('returns the per-carrier window when known', () => {
    // Lufthansa opens at 23h, Singapore at 48h, easyJet super-early.
    expect(checkInWindowHours('LH')).toBe(23);
    expect(checkInWindowHours('SQ')).toBe(48);
    expect(checkInWindowHours('U2')).toBe(30 * 24);
  });
  it('returns null for unknown carriers so the caller can default', () => {
    expect(checkInWindowHours('ZZ')).toBeNull();
    expect(checkInWindowHours(null)).toBeNull();
  });
});

describe('transit normalizeAttrs', () => {
  const transit = defForKind('transit');
  const norm = (a: Record<string, unknown>) => transit.normalizeAttrs!(a);

  it('splits a typed flight number into carrier and digits', () => {
    expect(norm({ flight_number: 'AA2364' })).toEqual({ airline: 'AA', flight_number: '2364' });
    expect(norm({ airline: 'Southwest', flight_number: 'WN 12' })).toEqual({
      airline: 'WN',
      flight_number: '12',
    });
  });

  it('leaves the number as typed when the carrier is not a code', () => {
    expect(norm({ airline: 'Some Tiny Airline', flight_number: '42' })).toEqual({
      airline: 'Some Tiny Airline',
      flight_number: '42',
    });
    expect(norm({ flight_number: '2364' })).toEqual({ flight_number: '2364' });
  });

  it('does not treat a train or drive operator as an airline', () => {
    const train = { transit_mode: 'train', airline: 'Delta', flight_number: '9' };
    expect(norm(train)).toEqual(train);
    const rail = { transit_mode: 'train', airline: 'Rail Co', flight_number: '171' };
    expect(norm(rail)).toEqual(rail);
    expect(transit.derive!(norm(rail), {}).title).toBe('Rail Co 171');
  });

  it.each([
    [
      { airline: 'AA2', flight_number: '2364' },
      { airline: 'AA', flight_number: '2364' },
    ],
    [{ airline: '236', flight_number: '2364' }, { flight_number: '2364' }],
    [
      { airline: 'Some Air', flight_number: 'Some Air 12' },
      { airline: 'Some Air', flight_number: '12' },
    ],
    [
      { transit_mode: 'train', airline: 'Rail Co', flight_number: 'Rail Co 171' },
      { transit_mode: 'train', airline: 'Rail Co', flight_number: '171' },
    ],
  ])('repairs what the old split stored: %j', (stored, repaired) => {
    expect(norm(stored)).toEqual(repaired);
    expect(norm(norm(stored))).toEqual(repaired);
  });
});
