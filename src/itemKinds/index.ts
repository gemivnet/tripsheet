import { z } from 'zod';
import { ITEM_KINDS, type ItemKind } from '../types.js';
import { tzForIata } from './iataTz.js';
import { normalizeAirlineCode, formatFlightNumber } from './airlines.js';

/**
 * Per-kind item schemas. Each `ItemKindDef` declares a Zod schema for
 * the kind's optional structured attributes (stored in
 * `items.attributes_json`), the form metadata so the React form can
 * render itself, and an optional `derive` function that backfills
 * top-level fields (tz, start_time, location, hours, …) from the
 * richer attribute fields when the user hasn't set them explicitly.
 *
 * Adding a new kind:
 *   1. Add the kind to ItemKind in src/types.ts
 *   2. Define a ItemKindDef here and register it in `KINDS`
 *   3. Optionally extend the IATA table in iataTz.ts
 * No DB migration is needed — attributes live in JSON.
 */

export type FieldType = 'text' | 'time' | 'date' | 'number' | 'iata' | 'tz' | 'select';

export interface FieldDef {
  name: string;
  label: string;
  type: FieldType;
  placeholder?: string;
  options?: string[];
  // When set, the form shows a hint that this field is auto-derived
  // from another (so the user knows to fill the source instead).
  derivesFrom?: string;
}

export interface DerivedFields {
  tz?: string | null;
  end_tz?: string | null;
  day_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  title?: string | null;
  location?: string | null;
  hours?: string | null;
  cost?: string | null;
  confirmation?: string | null;
}

export interface ItemKindDef {
  /** The canonical ItemKind this definition extends. */
  kind: ItemKind;
  /** Discriminator for kinds that share an ItemKind but render different forms. */
  subtype: string;
  /** Display label for the form heading. */
  label: string;
  /** A short hint shown beneath the heading. */
  hint?: string;
  /**
   * If true, the generic "Time" field at the top of the editor is hidden
   * because this kind owns its own time input(s). Avoids redundant
   * top-level + per-kind time fields (e.g. flight has departure_time).
   */
  ownsTime?: boolean;
  /**
   * If true, the generic "Title" field is hidden in the editor and the
   * derived title from the kind's structured fields wins on save. Use
   * for kinds where the structured attributes fully determine the
   * canonical name (flight: "ANA NH109 · ORD → LAX"; check-in:
   * property name; meal: "Dinner · Joe's").
   */
  derivesTitle?: boolean;
  /**
   * If true, the generic "Location" field is hidden in the editor and
   * the derived location from the kind's structured fields wins on
   * save. Use for kinds where address/venue/operator IS the location.
   */
  derivesLocation?: boolean;
  /** Form fields, in render order. */
  fields: FieldDef[];
  /** Zod schema validating the attributes blob. All fields optional. */
  attrs: z.ZodType<Record<string, unknown>>;
  /**
   * Optional canonicalization pass over the attributes blob. Runs after
   * Zod parsing and before `derive()`. Use to fold known free-text
   * synonyms onto a canonical form (e.g. airline name → IATA code,
   * "AA2364" → "AA 2364"). Must be idempotent.
   */
  normalizeAttrs?: (attrs: Record<string, unknown>) => Record<string, unknown>;
  /**
   * Compute base-item fields from attributes. Returned fields are
   * applied to the item only when the corresponding base field is
   * empty — user authoring always wins over derivation.
   *
   * `base` carries the item's current top-level fields so that kinds
   * which don't own their time (e.g. activity) can still derive
   * `end_time` from `base.start_time + attrs.duration_min`.
   */
  derive?: (attrs: Record<string, unknown>, base?: { start_time?: string | null }) => DerivedFields;
}

// ─── flight ─────────────────────────────────────────────────────────────────

const FlightAttrs = z
  .object({
    /** Discriminator. 'flight' (default) uses IATA airport codes for tz
     * derivation; 'train' / 'drive' use free-text city/station strings
     * since IATA doesn't apply. */
    transit_mode: z.enum(['flight', 'train', 'drive']).optional(),
    airline: z.string().max(100).optional(),
    flight_number: z.string().max(20).optional(),
    cabin: z.enum(['economy', 'premium_economy', 'business', 'first']).optional(),
    departure_airport: z.string().max(4).optional(), // IATA (flight only)
    departure_place: z.string().max(120).optional(), // station / address (train, drive)
    departure_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    departure_time: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
    arrival_airport: z.string().max(4).optional(),
    arrival_place: z.string().max(120).optional(),
    arrival_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    arrival_time: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
    seat: z.string().max(10).optional(),
    // confirmation kept in schema for backcompat (old data), but the base
    // item confirmation column is canonical — see derive() below.
    confirmation: z.string().max(40).optional(),
    booked_under_name: z.string().max(120).optional(),
  })
  .partial();

/**
 * Undo what an earlier normalizeAttrs stored, so the boot backfill repairs old
 * items ("retroactive by default"). Each pattern is one the old code produced
 * and a person would not type into the airline field:
 * - the operator repeated in the number: airline "Some Air", number "Some Air 12";
 * - a carrier read from the first three characters: "AA2364" stored as airline
 *   "AA2" + "2364", a bare "2364" as airline "236" + "2364".
 */
function repairFlightNumber(a: { airline?: string; flight_number?: string }): void {
  dropOperatorPrefix(a);
  const { airline, flight_number: num } = a;
  if (!airline || !num || !/^\d+$/.test(num)) return;
  if (/^[A-Z]{2}\d$/i.test(airline) && num.startsWith(airline[2])) {
    a.airline = airline.slice(0, 2).toUpperCase();
  } else if (/^\d{1,3}$/.test(airline) && num.startsWith(airline)) {
    delete a.airline;
  }
}

function dropOperatorPrefix(a: { airline?: string; flight_number?: string }): void {
  const operator = a.airline?.trim();
  if (operator && a.flight_number?.startsWith(`${operator} `)) {
    a.flight_number = a.flight_number.slice(operator.length + 1).trim();
  }
}

const flight: ItemKindDef = {
  kind: 'transit',
  subtype: 'flight',
  label: 'Transit',
  ownsTime: true,
  derivesTitle: true,
  derivesLocation: true,
  hint: 'Departure date/time drive the timeline position. For flights, time zones auto-fill from IATA codes.',
  fields: [
    { name: 'transit_mode', label: 'Mode', type: 'select', options: ['flight', 'train', 'drive'] },
    {
      name: 'airline',
      label: 'Operator',
      type: 'text',
      placeholder: 'Airline / rail line / rental co.',
    },
    { name: 'flight_number', label: 'Number', type: 'text', placeholder: 'Flight or train number' },
    {
      name: 'cabin',
      label: 'Cabin',
      type: 'select',
      options: ['economy', 'premium_economy', 'business', 'first'],
    },
    {
      name: 'departure_airport',
      label: 'From (IATA)',
      type: 'iata',
      placeholder: 'flight only — e.g. LAX',
    },
    {
      name: 'departure_place',
      label: 'From',
      type: 'text',
      placeholder: 'station / address (train + drive)',
    },
    { name: 'departure_date', label: 'Departure date', type: 'date' },
    { name: 'departure_time', label: 'Departure time', type: 'time' },
    {
      name: 'arrival_airport',
      label: 'To (IATA)',
      type: 'iata',
      placeholder: 'flight only — e.g. NRT',
    },
    {
      name: 'arrival_place',
      label: 'To',
      type: 'text',
      placeholder: 'station / address (train + drive)',
    },
    { name: 'arrival_date', label: 'Arrival date', type: 'date' },
    { name: 'arrival_time', label: 'Arrival time', type: 'time' },
    { name: 'seat', label: 'Seat', type: 'text', placeholder: 'e.g. 32A' },
    {
      name: 'booked_under_name',
      label: 'Booked under',
      type: 'text',
      placeholder: "Whose name's on the ticket",
    },
    // Confirmation # is the base item field — shown in top-level form, not duplicated here.
  ],
  attrs: FlightAttrs,
  normalizeAttrs(attrs) {
    const a = { ...attrs } as z.infer<typeof FlightAttrs>;
    // Airline codes and "XX 1234" numbers are flight things. On a train or a
    // drive the operator is free text ("Delta" there is not DL).
    if ((a.transit_mode ?? 'flight') === 'flight') {
      repairFlightNumber(a);
      // Fold airline (free text) → IATA code, and split flight_number into
      // carrier + digits so display is uniform however the user typed it.
      const code = normalizeAirlineCode(a.airline ?? null);
      if (code) a.airline = code;
      const formatted = formatFlightNumber(a.airline ?? null, a.flight_number ?? null);
      // Only a "XX 1234" result is split back into the two fields. Anything else
      // (an operator name that is not a code) leaves the number as typed: storing
      // the formatted "Some Airline 12" doubled the name in every display.
      const m = formatted ? /^([A-Z0-9]{2,3})\s+(\d+)$/i.exec(formatted) : null;
      if (m) {
        a.airline = a.airline ?? m[1];
        a.flight_number = m[2];
      }
    } else {
      // Same doubling for trains and drives ("Rail Co" + "Rail Co 171").
      dropOperatorPrefix(a);
    }
    // Uppercase IATA airport codes.
    if (a.departure_airport) a.departure_airport = a.departure_airport.toUpperCase();
    if (a.arrival_airport) a.arrival_airport = a.arrival_airport.toUpperCase();
    return a;
  },
  derive(attrs) {
    const a = attrs as z.infer<typeof FlightAttrs>;
    const mode = a.transit_mode ?? 'flight';
    // For flights, prefer IATA codes for tz + display. For trains/drives,
    // use the free-text place fields since IATA doesn't apply.
    const isFlight = mode === 'flight';
    const tz = isFlight ? tzForIata(a.departure_airport ?? null) : null;
    const end_tz = isFlight ? tzForIata(a.arrival_airport ?? null) : null;
    const fromLabel =
      (isFlight ? a.departure_airport : a.departure_place) ?? a.departure_place ?? null;
    const toLabel = (isFlight ? a.arrival_airport : a.arrival_place) ?? a.arrival_place ?? null;
    const route = fromLabel && toLabel ? `${fromLabel} → ${toLabel}` : null;
    let title: string | null;
    if (isFlight) {
      const flightCode = formatFlightNumber(a.airline ?? null, a.flight_number ?? null);
      if (route && flightCode) title = `${flightCode} · ${route}`;
      else if (route) title = route;
      else title = flightCode || null;
    } else {
      const operator = a.airline?.trim() || (mode === 'train' ? 'Train' : 'Drive');
      const number = a.flight_number?.trim();
      const head = number ? `${operator} ${number}` : operator;
      title = route ? `${head} · ${route}` : head;
    }
    return {
      tz,
      end_tz,
      day_date: a.departure_date ?? null,
      start_time: a.departure_time ?? null,
      end_time: a.arrival_time ?? null,
      title,
      location: route,
      // Bridge: old items may have stored confirmation inside attributes_json.
      confirmation: a.confirmation ?? null,
    };
  },
};

// ─── lodging (checkin / checkout) ───────────────────────────────────────────

const LodgingAttrs = z
  .object({
    property_name: z.string().max(200).optional(),
    address: z.string().max(300).optional(),
    room_type: z.string().max(100).optional(),
    party_size: z.number().int().min(1).max(20).optional(),
    policy_time: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
    confirmation: z.string().max(40).optional(),
    rate: z.string().max(40).optional(), // free text — currencies + caveats
    cancellation: z.string().max(200).optional(),
    booked_under_name: z.string().max(120).optional(),
  })
  .partial();

function buildLodging(kind: 'checkin' | 'checkout', label: string, hint: string): ItemKindDef {
  return {
    kind,
    subtype: 'lodging',
    label,
    hint,
    // policy_time drives the item's timeline position (ownsTime), so the
    // generic "Time" field is hidden to avoid showing the same value twice.
    ownsTime: true,
    derivesTitle: true,
    derivesLocation: true,
    fields: [
      {
        name: 'property_name',
        label: 'Property',
        type: 'text',
        placeholder: 'Hotel / rental name',
      },
      { name: 'address', label: 'Address', type: 'text' },
      { name: 'room_type', label: 'Room', type: 'text', placeholder: 'e.g. King with view' },
      { name: 'party_size', label: 'Party size', type: 'number' },
      {
        name: 'policy_time',
        label: kind === 'checkin' ? 'Earliest check-in' : 'Latest check-out',
        type: 'time',
      },
      { name: 'rate', label: 'Nightly rate', type: 'text' },
      // Confirmation # is the base item field — shown in top-level form, not duplicated here.
      {
        name: 'booked_under_name',
        label: 'Booked under',
        type: 'text',
        placeholder: "Whose name's on the reservation",
      },
      {
        name: 'cancellation',
        label: 'Cancellation',
        type: 'text',
        placeholder: 'e.g. Free until 48h before',
      },
    ],
    attrs: LodgingAttrs,
    derive(attrs) {
      const a = attrs as z.infer<typeof LodgingAttrs>;
      const property = a.property_name ?? a.address ?? null;
      const action = kind === 'checkin' ? 'Check-in' : 'Check-out';
      return {
        // No property: no derived title, so one that came with the item (an AI card, a PDF
        // import) is kept. An empty title still falls back to the kind's label on save.
        title: property ? `${action} · ${property}` : null,
        location: property,
        start_time: a.policy_time ?? null,
        cost: a.rate ?? null,
        // Bridge: old items may have stored confirmation inside attributes_json.
        confirmation: a.confirmation ?? null,
      };
    },
  };
}
const checkin = buildLodging(
  'checkin',
  'Check-in',
  'Check-in time sets the earliest arrival on the timeline.',
);
const checkout = buildLodging(
  'checkout',
  'Check-out',
  'Check-out time sets the latest departure on the timeline.',
);

// ─── meal ───────────────────────────────────────────────────────────────────

const MealAttrs = z
  .object({
    meal_type: z
      .enum(['breakfast', 'brunch', 'lunch', 'dinner', 'late-night', 'snack', 'drinks'])
      .optional(),
    venue_name: z.string().max(200).optional(),
    address: z.string().max(300).optional(),
    cuisine: z.string().max(60).optional(),
    party_size: z.number().int().min(1).max(50).optional(),
    price_level: z.enum(['$', '$$', '$$$', '$$$$']).optional(),
    dress_code: z.string().max(60).optional(),
    booked_under_name: z.string().max(120).optional(),
  })
  .partial();

const meal: ItemKindDef = {
  kind: 'meal',
  subtype: 'meal',
  label: 'Meal',
  derivesTitle: true,
  derivesLocation: true,
  hint: 'Breakfast, lunch, dinner, drinks. Time + reservation are both optional.',
  fields: [
    {
      name: 'meal_type',
      label: 'Which meal',
      type: 'select',
      options: ['breakfast', 'brunch', 'lunch', 'dinner', 'late-night', 'snack', 'drinks'],
    },
    { name: 'venue_name', label: 'Venue', type: 'text', placeholder: 'Optional' },
    { name: 'address', label: 'Address', type: 'text' },
    { name: 'cuisine', label: 'Cuisine', type: 'text', placeholder: 'e.g. Italian, ramen' },
    { name: 'party_size', label: 'Party of', type: 'number' },
    { name: 'price_level', label: 'Price', type: 'select', options: ['$', '$$', '$$$', '$$$$'] },
    { name: 'dress_code', label: 'Dress code', type: 'text' },
    {
      name: 'booked_under_name',
      label: 'Booked under',
      type: 'text',
      placeholder: "Whose name's on the reservation",
    },
    // Confirmation # is the base item field — set it if you have a reservation, leave blank otherwise.
  ],
  attrs: MealAttrs,
  derive(attrs) {
    const a = attrs as z.infer<typeof MealAttrs>;
    const mealType = a.meal_type ? a.meal_type[0].toUpperCase() + a.meal_type.slice(1) : null;
    return {
      // Neither field set: no derived title, for the same reason as lodging above.
      title: a.venue_name ? `${mealType ?? 'Meal'} · ${a.venue_name}` : mealType,
      location: a.venue_name ?? a.address ?? null,
    };
  },
};

// ─── reservation (tour / show / spa / non-meal booking) ─────────────────────

const ReservationAttrs = z
  .object({
    venue_name: z.string().max(200).optional(),
    address: z.string().max(300).optional(),
    category: z.string().max(60).optional(), // cuisine, tour type, etc.
    party_size: z.number().int().min(1).max(50).optional(),
    // reservation_number kept in schema for backcompat — base confirmation column is canonical.
    reservation_number: z.string().max(40).optional(),
    opens_at: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
    closes_at: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
    price_level: z.enum(['$', '$$', '$$$', '$$$$']).optional(),
    dress_code: z.string().max(60).optional(),
    booked_under_name: z.string().max(120).optional(),
  })
  .partial();

const reservation: ItemKindDef = {
  kind: 'reservation',
  subtype: 'reservation',
  label: 'Reservation',
  derivesLocation: true,
  hint: 'Tours, shows, spa, non-meal bookings. For meals, use the Meal kind instead.',
  fields: [
    { name: 'venue_name', label: 'Venue', type: 'text' },
    { name: 'address', label: 'Address', type: 'text' },
    {
      name: 'category',
      label: 'Category',
      type: 'text',
      placeholder: 'e.g. Italian, walking tour',
    },
    { name: 'party_size', label: 'Party of', type: 'number' },
    { name: 'opens_at', label: 'Venue opens', type: 'time' },
    { name: 'closes_at', label: 'Venue closes', type: 'time' },
    { name: 'price_level', label: 'Price', type: 'select', options: ['$', '$$', '$$$', '$$$$'] },
    { name: 'dress_code', label: 'Dress code', type: 'text' },
    {
      name: 'booked_under_name',
      label: 'Booked under',
      type: 'text',
      placeholder: "Whose name's on the reservation",
    },
    // Confirmation # is the base item field — shown in top-level form, not duplicated here.
  ],
  attrs: ReservationAttrs,
  derive(attrs) {
    const a = attrs as z.infer<typeof ReservationAttrs>;
    const hours = a.opens_at && a.closes_at ? `${a.opens_at}–${a.closes_at}` : null;
    return {
      location: a.venue_name ?? a.address ?? null,
      hours,
      // Bridge: old items may have stored reservation_number inside attributes_json.
      confirmation: a.reservation_number ?? null,
    };
  },
};

// ─── activity ───────────────────────────────────────────────────────────────

const ActivityAttrs = z
  .object({
    venue_name: z.string().max(200).optional(),
    address: z.string().max(300).optional(),
    opens_at: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
    closes_at: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
    // 'yes' | 'no', not boolean: the form field below is a select over those two strings,
    // parse-pdf.md asks the model for the same, and Timeline.tsx compares === 'yes'. As a
    // boolean this never validated, which took the whole attributes object down with it.
    ticket_required: z.enum(['yes', 'no']).optional(),
    price: z.string().max(40).optional(),
    duration_min: z.number().int().min(1).max(1440).optional(),
  })
  .partial();

const activity: ItemKindDef = {
  kind: 'activity',
  subtype: 'activity',
  label: 'Activity',
  derivesLocation: true,
  hint: 'Duration auto-fills end time. Opens/Closes are venue hours, not your visit time.',
  fields: [
    { name: 'venue_name', label: 'Place', type: 'text' },
    { name: 'address', label: 'Address', type: 'text' },
    { name: 'opens_at', label: 'Venue opens', type: 'time' },
    { name: 'closes_at', label: 'Venue closes', type: 'time' },
    { name: 'ticket_required', label: 'Ticket required', type: 'select', options: ['no', 'yes'] },
    { name: 'price', label: 'Price', type: 'text' },
    { name: 'duration_min', label: 'Duration (min)', type: 'number', placeholder: 'e.g. 90' },
  ],
  attrs: ActivityAttrs,
  derive(attrs, base) {
    const a = attrs as z.infer<typeof ActivityAttrs>;
    const hours = a.opens_at && a.closes_at ? `${a.opens_at}–${a.closes_at}` : null;
    // Compute end_time from start_time + duration_min when both are available.
    let end_time: string | null = null;
    const startTime = base?.start_time ?? null;
    // An imported start time can be any text ("morning"), which would compute NaN:NaN.
    if (startTime && /^\d{1,2}:\d{2}$/.test(startTime) && a.duration_min && a.duration_min > 0) {
      const [h, m] = startTime.split(':').map(Number);
      const totalMin = h * 60 + m + a.duration_min;
      end_time = `${String(Math.floor(totalMin / 60) % 24).padStart(2, '0')}:${String(totalMin % 60).padStart(2, '0')}`;
    }
    return {
      location: a.venue_name ?? a.address ?? null,
      hours,
      cost: a.price ?? null,
      ...(end_time ? { end_time } : {}),
    };
  },
};

// ─── package (multi-day all-inclusive: tour, cruise, retreat, resort) ───────

const PackageAttrs = z
  .object({
    operator: z.string().max(200).optional(), // tour company / resort / cruise line
    end_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    end_time: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .optional(),
    includes_lodging: z.enum(['yes', 'no']).optional(),
    includes_meals: z.enum(['yes', 'no', 'some']).optional(),
    meal_plan: z.string().max(200).optional(), // free-form: "All meals included", "Breakfast only", etc.
    price: z.string().max(40).optional(),
    cancellation: z.string().max(200).optional(),
    booked_under_name: z.string().max(120).optional(),
  })
  .partial();

const packageDef: ItemKindDef = {
  kind: 'package',
  subtype: 'package',
  label: 'Multi-day package',
  derivesLocation: true,
  hint: 'Tours, cruises, all-inclusive resorts, retreats. Spans multiple days; can include lodging and meals.',
  fields: [
    {
      name: 'operator',
      label: 'Operator',
      type: 'text',
      placeholder: 'Tour company / resort / cruise line',
    },
    { name: 'end_date', label: 'End date', type: 'date' },
    { name: 'end_time', label: 'End time', type: 'time' },
    {
      name: 'includes_lodging',
      label: 'Lodging included?',
      type: 'select',
      options: ['yes', 'no'],
    },
    {
      name: 'includes_meals',
      label: 'Meals included?',
      type: 'select',
      options: ['yes', 'no', 'some'],
    },
    {
      name: 'meal_plan',
      label: 'Meal plan',
      type: 'text',
      placeholder: 'e.g. All meals · Breakfast only',
    },
    { name: 'price', label: 'Price', type: 'text' },
    {
      name: 'booked_under_name',
      label: 'Booked under',
      type: 'text',
      placeholder: "Whose name's on the booking",
    },
    { name: 'cancellation', label: 'Cancellation', type: 'text' },
  ],
  attrs: PackageAttrs,
  derive(attrs) {
    const a = attrs as z.infer<typeof PackageAttrs>;
    return {
      location: a.operator ?? null,
      end_time: a.end_time ?? null,
    };
  },
};

// ─── option / note (no extra fields beyond the common base) ─────────────────

const optionDef: ItemKindDef = {
  kind: 'option',
  subtype: 'option',
  label: 'Option',
  hint: 'A "we could do this" idea, untimed and unbooked.',
  fields: [],
  attrs: z.object({}).strict(),
};
const noteDef: ItemKindDef = {
  kind: 'note',
  subtype: 'note',
  label: 'Note',
  hint: 'A reminder, journal entry, or context for the day.',
  fields: [],
  attrs: z.object({}).strict(),
};

// ─── registry ───────────────────────────────────────────────────────────────

export const KINDS: ItemKindDef[] = [
  flight,
  checkin,
  checkout,
  meal,
  reservation,
  activity,
  packageDef,
  optionDef,
  noteDef,
];

const BY_KIND: Record<string, ItemKindDef> = Object.fromEntries(KINDS.map((k) => [k.kind, k]));

export function defForKind(kind: ItemKind): ItemKindDef {
  return BY_KIND[kind] ?? noteDef;
}

/**
 * Validate an attributes blob against its kind's schema. On failure
 * returns `{}` (lenient — bad attrs shouldn't block the user from
 * saving the rest of the item); the strict schema is used at the
 * routes layer to surface validation issues to the UI.
 */
export function safeParseAttrs(kind: ItemKind, raw: unknown): Record<string, unknown> {
  const def = defForKind(kind);
  const result = def.attrs.safeParse(raw ?? {});
  if (result.success) return result.data;

  // One bad field must not destroy the rest. The editor resubmits every attribute on any
  // change, so returning {} here wiped venue_name, address, opens_at, closes_at, price and
  // duration_min whenever a single value failed to validate -- silently, behind a 200.
  // Every per-kind schema is a .partial() object, so salvage field by field instead.
  const { shape } = def.attrs as unknown as { shape?: Record<string, z.ZodType> };
  if (!shape) return {};
  const source = (raw ?? {}) as Record<string, unknown>;
  const salvaged: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(shape)) {
    if (source[key] === undefined) continue;
    const one = schema.safeParse(source[key]);
    if (one.success) salvaged[key] = one.data;
  }
  return salvaged;
}

/**
 * Map a model-written kind label ("dinner", "hotel", "flight", "Tour") onto the
 * app's canonical set. Anything unrecognised becomes an activity. Shared by the
 * PDF import and by accepting AI suggestion cards, which come from the same models.
 */
export function normalizeItemKind(raw: string): string {
  const lower = raw.toLowerCase();
  if ((ITEM_KINDS as readonly string[]).includes(lower)) return lower;
  // Map common parse-time labels back onto the app's canonical set.
  if (lower === 'lodging' || lower === 'hotel' || lower === 'stay') return 'checkin';
  if (['flight', 'train', 'drive', 'transfer'].includes(lower)) return 'transit';
  if (
    [
      'restaurant',
      'dining',
      'breakfast',
      'brunch',
      'lunch',
      'dinner',
      'drinks',
      'bar',
      'cafe',
      'snack',
    ].includes(lower)
  ) {
    return 'meal';
  }
  if (['tour', 'cruise', 'retreat', 'resort', 'all-inclusive', 'all_inclusive'].includes(lower)) {
    return 'package';
  }
  return 'activity';
}
