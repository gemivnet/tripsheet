/**
 * Run by test/dates.test.ts in a child process with TZ set. Jest cannot change the zone
 * of its own process (its process.env is a copy), so the zone-sensitive date code is
 * exercised here and the results printed as JSON.
 */
import { closeDb } from '../../src/db/index.js';
import { addDays } from '../../src/dates.js';
import { createItem, createTrip, deleteDay } from '../../src/routes/trips.js';
import { enumerateDates, addDays as webAddDays } from '../../web/src/components/shared.js';
import { freshDb } from '../helpers/db.js';

const { db, userId } = freshDb();
const trip = createTrip(
  db,
  { name: 'Destination A', start_date: '2030-01-10', end_date: '2030-01-14' },
  userId,
);
createItem(db, trip.id, { day_date: '2030-01-13', kind: 'note', title: 'Later' }, userId);
const shifted = deleteDay(db, trip, '2030-01-11', 'shift', userId);
const shiftedDays = db
  .prepare<[], { day_date: string }>('SELECT day_date FROM items')
  .all()
  .map((r) => r.day_date);
const trimmed = deleteDay(db, shifted.trip, '2030-01-10', 'leave', userId);
closeDb();

const steps = (fn: (d: string, n: number) => string): string[] => [
  fn('2030-01-10', 1),
  fn('2030-01-10', -1),
  fn('2030-01-31', 1),
  fn('2030-03-01', -1),
  fn('2032-02-28', 1),
  fn('2030-12-31', 1),
  // Daylight-saving changes, northern and southern.
  fn('2030-03-09', 1),
  fn('2030-11-03', 1),
  fn('2030-04-06', 1),
  fn('2030-09-29', -1),
];

console.log(
  JSON.stringify({
    offsetMinutes: new Date('2030-01-10T12:00:00Z').getTimezoneOffset(),
    serverSteps: steps(addDays),
    webSteps: steps(webAddDays),
    shiftedRange: [shifted.trip.start_date, shifted.trip.end_date],
    shiftedDays,
    trimmedStart: trimmed.trip.start_date,
    enumerated: enumerateDates('2030-01-30', '2030-02-02'),
  }),
);
