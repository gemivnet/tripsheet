import { useEffect, useState } from 'react';
import { api, type ReferenceDoc, type Trip } from '../api.js';
import {
  Button,
  Confirm,
  EmptyState,
  Field,
  PageHeader,
  Panel,
  Skeleton,
  Tag,
  notify,
} from 'stylesheet/react';
import { UploadDrawer } from '../components/RightPane.js';

export function TripsPage({
  onOpen,
}: {
  onOpen: (idOrSlug: number | string) => void;
}): JSX.Element {
  const [trips, setTrips] = useState<Trip[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [docs, setDocs] = useState<ReferenceDoc[]>([]);
  const [uploadOpen, setUploadOpen] = useState(false);

  const refreshTrips = async (): Promise<void> => {
    const r = await api.listTrips();
    setTrips(r.trips);
  };
  const refreshDocs = async (): Promise<void> => {
    const r = await api.listDocs({ library: true });
    setDocs(r.docs);
  };

  useEffect(() => {
    void refreshTrips().finally(() => setLoading(false));
    void refreshDocs();
  }, []);

  // Poll while any doc is still parsing. When a parse completes that
  // built a new trip (derived_trip_id), refresh the trips list too so
  // the new trip card appears without a manual reload.
  useEffect(() => {
    if (!docs.some((d) => d.parse_status === 'pending' || d.parse_status === 'running')) return;
    const t = setInterval(() => {
      void (async () => {
        const before = docs;
        await refreshDocs();
        const r = await api.listDocs({ library: true });
        const newlyDerived = r.docs.some(
          (d) =>
            d.derived_trip_id != null &&
            !before.find((b) => b.id === d.id && b.derived_trip_id != null),
        );
        if (newlyDerived) await refreshTrips();
      })();
    }, 2500);
    return () => clearInterval(t);
  }, [docs]);

  const upload = (
    <Button size="sm" icon="upload" onClick={() => setUploadOpen(true)}>
      Upload PDF
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Your trips"
        actions={
          !creating && trips.length > 0 ? (
            <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
              New trip
            </Button>
          ) : undefined
        }
      />

      {loading ? (
        <div className="ss-stack" role="status">
          <span className="ss-sr">Loading…</span>
          <Skeleton height={44} />
          <Skeleton height={44} />
        </div>
      ) : trips.length === 0 ? (
        !creating && (
          <EmptyState
            action={
              <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
                Plan your first trip
              </Button>
            }
          >
            No trips yet. Start with a name, dates, and where you&apos;re headed.
          </EmptyState>
        )
      ) : (
        <Panel>
          <ul className="ss-rows ts-list">
            {trips.map((t) => (
              <TripRow
                key={t.id}
                trip={t}
                onOpen={() => onOpen(t.slug ?? t.id)}
                onDeleted={refreshTrips}
              />
            ))}
          </ul>
        </Panel>
      )}

      {creating && (
        <div className="ts-section">
          <NewTripForm
            onCancel={() => setCreating(false)}
            onCreated={(t) => {
              setTrips((prev) => [t, ...prev]);
              setCreating(false);
              onOpen(t.slug ?? t.id);
            }}
          />
        </div>
      )}

      <div className="ts-section">
        {docs.length === 0 ? (
          <>
            <div className="ss-panel-head">
              <h2 className="ss-panel-title">Reference library</h2>
              {upload}
            </div>
            <p className="ss-muted">
              Upload past itineraries or travel journals — the AI will use them as priors for
              suggestions on every trip.
            </p>
          </>
        ) : (
          <Panel title="Reference library" actions={upload}>
            <ul className="ss-rows ts-list ts-docs">
              {docs.map((d) => (
                <DocRow key={d.id} doc={d} onReparsed={refreshDocs} onOpenTrip={onOpen} />
              ))}
            </ul>
          </Panel>
        )}
      </div>

      {uploadOpen && (
        <UploadDrawer
          tripId={null}
          onClose={() => setUploadOpen(false)}
          onUploaded={() => {
            setUploadOpen(false);
            void refreshDocs();
          }}
        />
      )}
    </>
  );
}

/** A link that opens inside the SPA, and still opens in a new tab when asked to. */
function TripLink({
  to,
  onOpen,
  className,
  children,
}: {
  to: number | string;
  onOpen: () => void;
  className: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <a
      href={`/t/${to}`}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        onOpen();
      }}
    >
      {children}
    </a>
  );
}

function TripRow({
  trip,
  onOpen,
  onDeleted,
}: {
  trip: Trip;
  onOpen: () => void;
  onDeleted: () => Promise<void>;
}): JSX.Element {
  const remove = async (): Promise<void> => {
    try {
      await api.deleteTrip(trip.id);
      await onDeleted();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not delete this trip.', { tone: 'bad' });
    }
  };
  return (
    <li>
      <span className="grow">
        <TripLink to={trip.slug ?? trip.id} onOpen={onOpen} className="ts-rowlink">
          {trip.name}
        </TripLink>
        <span className="sub">
          {trip.start_date} → {trip.end_date}
          {trip.destination ? ` · ${trip.destination}` : ''}
        </span>
      </span>
      <span className="ss-row ts-rowactions">
        <Confirm
          size="sm"
          question={`Delete ${trip.name} and all its items?`}
          action="Delete"
          onConfirm={() => void remove()}
        >
          Delete
        </Confirm>
      </span>
    </li>
  );
}

function DocRow({
  doc,
  onReparsed,
  onOpenTrip,
}: {
  doc: ReferenceDoc;
  onReparsed: () => Promise<void>;
  onOpenTrip?: (idOrSlug: number | string) => void;
}): JSX.Element {
  const [reparsing, setReparsing] = useState(false);
  const canReparse = doc.parse_status !== 'running' || isStale(doc.uploaded_at);

  const remove = async (): Promise<void> => {
    try {
      await api.deleteDoc(doc.id);
      await onReparsed();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not delete this PDF.', { tone: 'bad' });
    }
  };

  const reparse = async (): Promise<void> => {
    setReparsing(true);
    try {
      await api.reparseDoc(doc.id);
      await onReparsed();
    } catch {
      // Keep UI state clean on failure; status will show via badge once
      // the next poll comes in.
    } finally {
      setReparsing(false);
    }
  };

  return (
    <li>
      <span className="grow">
        {doc.title}
        <span className="sub">
          {kindLabel(doc.kind)} · {new Date(doc.uploaded_at).toLocaleDateString()}
          {doc.parsed_summary ? ` · ${truncate(doc.parsed_summary, 90)}` : ''}
        </span>
        {doc.derived_trip_id != null && onOpenTrip && (
          <TripLink
            to={doc.derived_trip_id}
            onOpen={() => onOpenTrip(doc.derived_trip_id!)}
            className="ss-link ss-small ts-textlink"
          >
            → Open the trip built from this PDF
          </TripLink>
        )}
        {doc.parse_status === 'error' && doc.parse_error && (
          <span className="sub ts-bad-text">{truncate(doc.parse_error, 180)}</span>
        )}
      </span>
      <DocStatusBadge status={doc.parse_status} />
      <span className="ss-row ts-rowactions">
        {canReparse && (
          <Button
            size="sm"
            onClick={() => void reparse()}
            disabled={reparsing}
            title={doc.parse_status === 'complete' ? 'Reparse this PDF' : 'Retry parsing'}
          >
            {reparsing ? '…' : doc.parse_status === 'complete' ? 'Reparse' : 'Retry'}
          </Button>
        )}
        <Confirm
          size="sm"
          question={`Delete ${doc.title}, its parsed items and pending suggestions?`}
          action="Delete"
          onConfirm={() => void remove()}
        >
          Delete
        </Confirm>
      </span>
    </li>
  );
}

// A doc stuck in `running` for >5 min is almost certainly a crashed
// parse from a previous server session. Let the user retry.
function isStale(uploadedAt: string): boolean {
  return Date.now() - new Date(uploadedAt).getTime() > 5 * 60 * 1000;
}

function DocStatusBadge({ status }: { status: ReferenceDoc['parse_status'] }): JSX.Element {
  if (status === 'complete') return <Tag tone="good">Parsed</Tag>;
  if (status === 'error') {
    return (
      <Tag tone="bad" icon="close">
        Error
      </Tag>
    );
  }
  return <Tag tone="warn">Parsing…</Tag>;
}

function kindLabel(kind: string): string {
  if (kind === 'past_itinerary') return 'Past itinerary';
  if (kind === 'journal') return 'Travel journal';
  if (kind === 'external_itinerary') return 'External itinerary';
  if (kind === 'confirmation') return 'Confirmation';
  if (kind === 'other') return 'Reference';
  return 'Reference';
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}

function NewTripForm({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (trip: Trip) => void;
}): JSX.Element {
  const [name, setName] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [destination, setDestination] = useState('');
  const [goals, setGoals] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.createTrip({
        name,
        start_date: startDate,
        end_date: endDate,
        destination: destination || null,
        goals: goals || null,
      });
      onCreated(res.trip);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="ss-panel ss-stack">
      <h2 className="ss-panel-title">New trip</h2>

      <Field
        label="Name"
        placeholder="e.g. Springfield spring break"
        value={name}
        onChange={(e) => setName(e.target.value)}
        required
      />

      <div className="ts-two">
        <Field
          label="Start date"
          type="date"
          value={startDate}
          onChange={(e) => setStartDate(e.target.value)}
          required
        />
        <Field
          label="End date"
          type="date"
          value={endDate}
          onChange={(e) => setEndDate(e.target.value)}
          required
        />
      </div>

      <Field
        label="Destination"
        placeholder="Where are you headed?"
        value={destination}
        onChange={(e) => setDestination(e.target.value)}
      />

      <Field
        label="Goals"
        multiline
        placeholder="What do you want out of this trip? (helps the AI tailor suggestions)"
        value={goals}
        onChange={(e) => setGoals(e.target.value)}
      />

      {error && (
        <p className="ss-error" role="alert">
          {error}
        </p>
      )}

      <div className="ss-row ts-end">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? '…' : 'Create trip'}
        </Button>
      </div>
    </form>
  );
}
