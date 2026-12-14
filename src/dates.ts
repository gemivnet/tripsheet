/**
 * Shift a calendar date (`YYYY-MM-DD`) by `days`, returning the same format.
 *
 * All arithmetic is in UTC. Building the Date at local noon and then reading it back with
 * `toISOString()` (which is UTC) mixes two clocks: at UTC+13 or beyond, local noon is
 * already the previous UTC day, so every result came out one day early.
 */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
