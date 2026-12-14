import { describe, it, expect } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PROBE = fileURLToPath(new URL('./fixtures/date-arithmetic-probe.ts', import.meta.url));

interface ProbeResult {
  offsetMinutes: number;
  serverSteps: string[];
  webSteps: string[];
  shiftedRange: [string, string];
  shiftedDays: string[];
  trimmedStart: string;
  enumerated: string[];
}

/** Run the probe with the process (and so every Date) in `zone`. */
function probe(zone: string): ProbeResult {
  const out = execFileSync(process.execPath, ['--import', 'tsx', PROBE], {
    env: { ...process.env, TZ: zone },
    encoding: 'utf-8',
  });
  return JSON.parse(out) as ProbeResult;
}

const EXPECTED_STEPS = [
  '2030-01-11',
  '2030-01-09',
  '2030-02-01',
  '2030-02-28',
  '2032-02-29',
  '2031-01-01',
  '2030-03-10',
  '2030-11-04',
  '2030-04-07',
  '2030-09-28',
];

// UTC+14 and UTC+13 (southern summer) are where local noon is already the previous UTC
// day, which is what broke the old local-noon-then-toISOString arithmetic.
describe.each([
  ['Pacific/Kiritimati', -840],
  ['Pacific/Auckland', -780],
  ['UTC', 0],
  ['America/Denver', 420],
  ['Pacific/Honolulu', 600],
])('calendar-date arithmetic with TZ=%s', (zone, offset) => {
  const r = probe(zone);

  it('really runs in that zone', () => {
    expect(r.offsetMinutes).toBe(offset);
  });

  it('steps whole days, across month, year, leap and DST boundaries', () => {
    expect(r.serverSteps).toEqual(EXPECTED_STEPS);
    expect(r.webSteps).toEqual(EXPECTED_STEPS);
  });

  it('deleteDay shift mode moves later items and the end date back by one', () => {
    expect(r.shiftedRange).toEqual(['2030-01-10', '2030-01-13']);
    expect(r.shiftedDays).toEqual(['2030-01-12']);
  });

  it('deleteDay leave mode on the first day advances the start by one', () => {
    expect(r.trimmedStart).toBe('2030-01-11');
  });

  it("enumerates the trip's days from start to end", () => {
    expect(r.enumerated).toEqual(['2030-01-30', '2030-01-31', '2030-02-01', '2030-02-02']);
  });
});
