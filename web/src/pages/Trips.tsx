import { useEffect, useState } from 'react';
import { api, type ReferenceDoc, type Trip } from '../api.js';
import { Icon } from 'stylesheet/react';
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

  return (
    <div className="ts-page">
      <div className="ss-pagehead">
        <h1>Your trips</h1>
        {!creating && trips.length > 0 && (
          <button className="ss-btn ss-btn-primary" onClick={() => setCreating(true)}>
            <Icon name="plus" />
            New trip
          </button>
        )}
      </div>

      {loading ? (
        <div className="ss-panel ss-empty">Loading…</div>
      ) : trips.length === 0 && !creating ? (
        <div className="ss-panel ss-empty">
          <h2 className="ts-h2">No trips yet.</h2>
          <p>Start with a name, dates, and where you&apos;re headed.</p>
          <button className="ss-btn ss-btn-primary" onClick={() => setCreating(true)}>
            <Icon name="plus" />
            Plan your first trip
          </button>
        </div>
      ) : (
        <div className="ts-list">
          {trips.map((t) => (
            <TripCard
              key={t.id}
              trip={t}
              onOpen={() => onOpen(t.slug ?? t.id)}
              onDeleted={refreshTrips}
            />
          ))}
        </div>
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
        <div className="ss-pagehead">
          <h2 className="ts-h2">Reference library</h2>
          <button onClick={() => setUploadOpen(true)} className="ss-btn">
            <Icon name="plus" />
            Upload PDF
          </button>
        </div>

        {docs.length === 0 ? (
          <div className="ss-panel ss-empty">
            <p>
              Upload past itineraries or travel journals — the AI will use them as priors for
              suggestions on every trip.
            </p>
          </div>
        ) : (
          <div className="ts-list">
            {docs.map((d) => (
              <DocRow key={d.id} doc={d} onReparsed={refreshDocs} onOpenTrip={onOpen} />
            ))}
          </div>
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
    </div>
  );
}

function TripCard({
  trip,
  onOpen,
  onDeleted,
}: {
  trip: Trip;
  onOpen: () => void;
  onDeleted: () => Promise<void>;
}): JSX.Element {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="ss-panel ts-trip" onClick={() => !confirming && onOpen()}>
      <h3 className="ts-h3">{trip.name}</h3>
      {error !== null && (
        <div role="alert" className="ss-small ts-bad-text">
          {error}
        </div>
      )}
      <div className="ss-small ss-muted">
        {trip.start_date} → {trip.end_date}
        {trip.destination ? ` · ${trip.destination}` : ''}
      </div>
      <button
        title={
          confirming
            ? 'Click again to confirm — trip & all items will be deleted'
            : 'Delete this trip'
        }
        onClick={(e) => {
          // Synchronous, and stays outside the async body on purpose: propagation is
          // decided during dispatch, so this must not depend on when the IIFE runs.
          e.stopPropagation();
          void (async () => {
            if (!confirming) {
              setConfirming(true);
              setTimeout(() => setConfirming(false), 3000);
              return;
            }
            setBusy(true);
            try {
              await api.deleteTrip(trip.id);
              await onDeleted();
            } catch (err) {
              // Previously try/finally with no catch: a failed delete rejected into
              // nothing, the card stayed put, and the user got no indication why.
              setError(err instanceof Error ? err.message : 'Could not delete this trip.');
            } finally {
              setBusy(false);
              setConfirming(false);
            }
          })();
        }}
        disabled={busy}
        aria-label={confirming ? 'Confirm delete' : 'Delete this trip'}
        className={
          confirming ? 'ss-btn ss-btn-sm ss-btn-delete ts-x' : 'ss-btn ss-btn-sm ss-btn-ghost ts-x'
        }
      >
        <Icon name="close" size={14} />
      </button>
    </div>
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
  const [confirmDel, setConfirmDel] = useState(false);
  const [busyDel, setBusyDel] = useState(false);
  const canReparse = doc.parse_status !== 'running' || isStale(doc.uploaded_at);

  const onDelete = async (): Promise<void> => {
    if (!confirmDel) {
      setConfirmDel(true);
      setTimeout(() => setConfirmDel(false), 3000);
      return;
    }
    setBusyDel(true);
    try {
      await api.deleteDoc(doc.id);
      await onReparsed();
    } finally {
      setBusyDel(false);
      setConfirmDel(false);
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
    <div className="ss-panel ts-doc">
      <div className="ts-grow">
        <div className="ts-h3 ts-ellipsis">{doc.title}</div>
        <div className="ss-small ss-muted">
          {kindLabel(doc.kind)} · {new Date(doc.uploaded_at).toLocaleDateString()}
          {doc.parsed_summary ? ` · ${truncate(doc.parsed_summary, 90)}` : ''}
        </div>
        {doc.derived_trip_id != null && onOpenTrip && (
          <button onClick={() => onOpenTrip(doc.derived_trip_id!)} className="ts-textlink">
            → Open the trip built from this PDF
          </button>
        )}
        {doc.parse_status === 'error' && doc.parse_error && (
          <div className="ss-small ts-bad-text">{truncate(doc.parse_error, 180)}</div>
        )}
      </div>
      <DocStatusBadge status={doc.parse_status} />
      {canReparse && (
        <button
          onClick={() => void reparse()}
          disabled={reparsing}
          title={doc.parse_status === 'complete' ? 'Reparse this PDF' : 'Retry parsing'}
          className="ss-btn ss-btn-sm"
        >
          {reparsing ? '…' : doc.parse_status === 'complete' ? 'Reparse' : 'Retry'}
        </button>
      )}
      <button
        onClick={() => void onDelete()}
        disabled={busyDel}
        title={
          confirmDel
            ? 'Click again to confirm — PDF, parsed items, and any pending suggestions will be removed'
            : 'Delete this PDF'
        }
        aria-label={confirmDel ? 'Confirm delete' : 'Delete this PDF'}
        className={
          confirmDel ? 'ss-btn ss-btn-sm ss-btn-delete ts-x' : 'ss-btn ss-btn-sm ss-btn-danger ts-x'
        }
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

// A doc stuck in `running` for >5 min is almost certainly a crashed
// parse from a previous server session. Let the user retry.
function isStale(uploadedAt: string): boolean {
  return Date.now() - new Date(uploadedAt).getTime() > 5 * 60 * 1000;
}

function DocStatusBadge({ status }: { status: ReferenceDoc['parse_status'] }): JSX.Element {
  if (status === 'complete') {
    return (
      <span className="ss-tag ss-good">
        <Icon name="check" size={13} />
        Parsed
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span className="ss-tag ss-bad">
        <Icon name="close" size={13} />
        Error
      </span>
    );
  }
  return <span className="ss-tag ss-warn">Parsing…</span>;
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
      <h2 className="ts-h2">New trip</h2>

      <div className="ss-field">
        <label className="ss-label">Name</label>
        <input
          type="text"
          placeholder="e.g. Springfield spring break"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          className="ss-input"
        />
      </div>

      <div className="ts-two">
        <div className="ss-field">
          <label className="ss-label">Start date</label>
          <input
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            required
            className="ss-input"
          />
        </div>
        <div className="ss-field">
          <label className="ss-label">End date</label>
          <input
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            required
            className="ss-input"
          />
        </div>
      </div>

      <div className="ss-field">
        <label className="ss-label">Destination</label>
        <input
          type="text"
          placeholder="Where are you headed?"
          value={destination}
          onChange={(e) => setDestination(e.target.value)}
          className="ss-input"
        />
      </div>

      <div className="ss-field">
        <label className="ss-label">Goals</label>
        <textarea
          placeholder="What do you want out of this trip? (helps the AI tailor suggestions)"
          value={goals}
          onChange={(e) => setGoals(e.target.value)}
          rows={3}
          className="ss-input"
        />
      </div>

      {error && (
        <p className="ss-error" role="alert">
          {error}
        </p>
      )}

      <div className="ss-row ts-end">
        <button type="button" onClick={onCancel} className="ss-btn">
          Cancel
        </button>
        <button type="submit" className="ss-btn ss-btn-primary" disabled={busy}>
          {busy ? '…' : 'Create trip'}
        </button>
      </div>
    </form>
  );
}
