import { useEffect, useRef, useState } from 'react';
import { api, type AiEvent, type AiJob, type DevState, type ExchangeFull } from '../api.js';

const MODELS = [
  'claude-opus-4-7',
  'claude-sonnet-4-6',
  'claude-sonnet-4-5',
  'claude-haiku-4-5-20251001',
];

/**
 * Footer dev toolbar. Polls /api/dev/state on a 1s tick (slows to 5s
 * after a minute of inactivity) and merges new events into a rolling
 * client-side log. Hides itself silently in production builds where
 * /api/dev/* isn't mounted.
 */
export function DevToolbar(): JSX.Element | null {
  const [state, setState] = useState<DevState | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<'queue' | 'log' | 'exchanges'>('queue');
  const [pickedExchangeId, setPickedExchangeId] = useState<number | string | null>(null);
  const [pickedExchange, setPickedExchange] = useState<ExchangeFull | null>(null);
  const [confirmNuke, setConfirmNuke] = useState(false);

  const sinceRef = useRef(0);
  const eventsRef = useRef<AiEvent[]>([]);
  const [, forceTick] = useState(0);
  const lastActivityRef = useRef(Date.now());

  const refresh = async (): Promise<void> => {
    try {
      const s = await api.devState(sinceRef.current);
      // accumulate events client-side so the feed survives across polls
      if (s.events.length > 0) {
        eventsRef.current = [...eventsRef.current, ...s.events].slice(-300);
        sinceRef.current = s.events[s.events.length - 1].id;
        lastActivityRef.current = Date.now();
      }
      if (s.jobs.length > 0) lastActivityRef.current = Date.now();
      setState(s);
      setAvailable(true);
      forceTick((t) => t + 1);
    } catch {
      setAvailable(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => {
    if (!available) return;
    let interval = 1000;
    const id = setInterval(() => {
      // Slow to 5s if nothing's happened for 60s; speed back up on activity.
      const idle = Date.now() - lastActivityRef.current;
      const target = idle > 60_000 ? 5_000 : 1_000;
      if (target !== interval) {
        interval = target;
        clearInterval(id);
        return;
      }
      void refresh();
    }, interval);
    return () => clearInterval(id);
  }, [available, open]);

  if (available === false) return null;
  if (!state) return null;

  const totalTokens = state.usage.input_tokens + state.usage.output_tokens;
  const activeJobs = state.jobs;
  const events = eventsRef.current;

  return (
    <div className="ts-dev">
      <div className="ts-devbar">
        <button onClick={() => setOpen((o) => !o)} className="ss-btn ss-btn-sm ss-btn-ghost">
          dev {open ? '▾' : '▸'}
        </button>

        <span className={state.ai_paused ? 'ts-bad-text' : 'ts-good'}>
          ai: {state.ai_paused ? 'PAUSED' : 'live'}
        </span>
        <span className="ss-muted">{state.model}</span>
        <span className="ss-muted">conc: {state.concurrency}</span>

        {activeJobs.length > 0 &&
          (() => {
            const running = activeJobs.filter((j) => j.status !== 'queued').length;
            const queued = activeJobs.length - running;
            const streamed = activeJobs.reduce((s, j) => s + (j.output_tokens ?? 0), 0);
            return (
              <span className="ts-info">
                ⏵ {running} running{queued > 0 ? `, ${queued} queued` : ''}
                {streamed > 0 && <span>· {streamed.toLocaleString()}t streamed</span>}
              </span>
            );
          })()}

        <span className="ss-muted">
          tokens: {state.usage.requests} req · {totalTokens.toLocaleString()}
        </span>
        <div className="ts-grow" />
      </div>

      {open && (
        <>
          <div className="ts-devbar">
            <button
              onClick={() => void api.devPauseAi(!state.ai_paused).then(refresh)}
              className="ss-btn ss-btn-sm"
            >
              {state.ai_paused ? '▶ resume ai' : '⏸ pause ai'}
            </button>
            <select
              value={state.model}
              onChange={(e) => void api.devSetModel(e.target.value || null).then(refresh)}
              className="ss-input"
            >
              {[state.model, ...MODELS.filter((m) => m !== state.model)].map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
            <label className="ss-row ss-muted">
              concurrency
              <input
                type="number"
                min={1}
                max={8}
                value={state.concurrency}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) void api.devSetConcurrency(n).then(refresh);
                }}
                className="ss-input"
              />
            </label>
            <button
              onClick={() => void api.devReparseAll().then(refresh)}
              className="ss-btn ss-btn-sm"
            >
              reparse all docs
            </button>
            <button
              onClick={() => void api.devResetUsage().then(refresh)}
              className="ss-btn ss-btn-sm"
            >
              reset meter
            </button>
            <div className="ts-grow" />
            <div className="ss-row">
              {(['queue', 'log', 'exchanges'] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setView(v)}
                  className="ss-btn ss-btn-sm"
                  aria-pressed={view === v}
                >
                  {v}
                </button>
              ))}
            </div>
            {confirmNuke ? (
              <>
                <span className="ts-bad-text">nuke db?</span>
                <button
                  onClick={() =>
                    void api.devNuke().then(() => {
                      setConfirmNuke(false);
                      void refresh();
                      window.location.reload();
                    })
                  }
                  className="ss-btn ss-btn-sm ss-btn-delete"
                >
                  yes, wipe
                </button>
                <button onClick={() => setConfirmNuke(false)} className="ss-btn ss-btn-sm">
                  cancel
                </button>
              </>
            ) : (
              <button onClick={() => setConfirmNuke(true)} className="ss-btn ss-btn-sm">
                nuke
              </button>
            )}
          </div>

          <div className="ts-devfeed">
            {view === 'queue' && <QueuePanel jobs={activeJobs} />}
            {view === 'log' && <LogPanel events={events} />}
            {view === 'exchanges' && (
              <ExchangesPanel
                summaries={state.exchanges}
                pickedId={pickedExchangeId}
                pickedFull={pickedExchange}
                onPick={async (id) => {
                  setPickedExchangeId(id);
                  if (id == null) {
                    setPickedExchange(null);
                    return;
                  }
                  try {
                    const r = await api.devGetExchange(id);
                    setPickedExchange(r.exchange);
                  } catch {
                    setPickedExchange(null);
                  }
                }}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}

function QueuePanel({ jobs }: { jobs: AiJob[] }): JSX.Element {
  if (jobs.length === 0) {
    return <div className="ss-muted">queue empty — no AI calls in flight</div>;
  }
  const now = Date.now();
  return (
    <div className="ss-stack">
      {jobs.map((j) => {
        const queuedFor = ((now - new Date(j.queued_at).getTime()) / 1000).toFixed(1);
        const runningFor = j.started_at
          ? ((now - new Date(j.started_at).getTime()) / 1000).toFixed(1)
          : null;
        return (
          <div key={j.id} className="ts-devrow">
            <span className={statusColor(j.status)}>{j.status}</span>
            <span>{j.caller}</span>
            <span className="ss-muted">
              {runningFor != null ? `running ${runningFor}s` : `queued ${queuedFor}s`}
            </span>
            <span className="ss-muted">
              {j.output_tokens != null ? `${j.output_tokens.toLocaleString()} tok streamed` : ''}
              {j.attempt > 1 ? `  · attempt ${j.attempt}` : ''}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function LogPanel({ events }: { events: AiEvent[] }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [events.length]);
  if (events.length === 0) {
    return <div className="ss-muted">log empty</div>;
  }
  return (
    <div ref={ref} className="ss-stack">
      {events.slice(-200).map((e) => (
        <div key={e.id} className={`ts-devlog ${eventColor(e.kind)}`}>
          <span className="ss-muted">{e.at.slice(11, 19)}</span>
          <span>{e.kind}</span>
          <span className="ss-muted">{e.caller}</span>
          <span className="ts-ellipsis">
            {e.message ?? ''}
            {e.output_tokens != null ? ` · ${e.output_tokens.toLocaleString()} tok` : ''}
            {e.delay_ms != null ? ` · backoff ${e.delay_ms}ms` : ''}
          </span>
        </div>
      ))}
    </div>
  );
}

function ExchangesPanel({
  summaries,
  pickedId,
  pickedFull,
  onPick,
}: {
  summaries: DevState['exchanges'];
  pickedId: number | string | null;
  pickedFull: ExchangeFull | null;
  onPick: (id: number | string | null) => void | Promise<void>;
}): JSX.Element {
  // Auto-select latest when nothing picked yet, or when the picked id is
  // no longer present (e.g. a live: entry just completed and was replaced
  // by its numeric counterpart at the top of the list).
  useEffect(() => {
    if (summaries.length === 0) return;
    const stillThere = pickedId != null && summaries.some((s) => s.id === pickedId);
    if (!stillThere) void onPick(summaries[0].id);
  }, [summaries.length === 0 ? null : summaries[0]?.id]);

  // While an in-flight exchange is selected, re-fetch it so partial_text
  // grows live in the response pane.
  useEffect(() => {
    if (pickedId == null) return;
    if (typeof pickedId !== 'string' || !pickedId.startsWith('live:')) return;
    const t = setInterval(() => {
      void onPick(pickedId);
    }, 750);
    return () => clearInterval(t);
  }, [pickedId]);

  if (summaries.length === 0) {
    return <div className="ss-muted">no AI calls yet</div>;
  }
  return (
    <div>
      <div className="ss-row ts-block">
        <select
          value={pickedId ?? ''}
          onChange={(e) => {
            const v = e.target.value;
            if (!v) {
              void onPick(null);
              return;
            }
            void onPick(v.startsWith('live:') ? v : Number(v));
          }}
          className="ss-input"
        >
          {summaries.map((s) => (
            <option key={String(s.id)} value={String(s.id)}>
              {s.at.slice(11, 19)} · {s.caller} · in {s.input_tokens ?? '?'} / out{' '}
              {s.output_tokens ?? '?'}
              {s.in_flight ? ' · streaming…' : ''}
              {s.error ? ' · ERROR' : ''}
            </option>
          ))}
        </select>
        <span className="ss-muted">
          {summaries.length} of last {summaries.length} kept in memory
        </span>
      </div>
      {pickedFull ? (
        <div>
          {pickedFull.error && <div className="ts-bad-text ts-block">{pickedFull.error}</div>}
          <div className="ts-devpair">
            <div>
              <div className="ss-muted">request</div>
              <pre className="ts-devpre">{JSON.stringify(pickedFull.request, null, 2)}</pre>
            </div>
            <div>
              <div className="ss-muted">response{pickedFull.in_flight ? ' · streaming…' : ''}</div>
              <pre className="ts-devpre">
                {pickedFull.in_flight
                  ? (pickedFull.partial_text ?? '')
                  : JSON.stringify(pickedFull.response, null, 2)}
              </pre>
            </div>
          </div>
        </div>
      ) : (
        <div className="ss-muted">loading…</div>
      )}
    </div>
  );
}

function statusColor(s: AiJob['status']): string {
  if (s === 'streaming') return 'ts-info';
  if (s === 'running') return 'ts-good';
  return 'ts-warn';
}
function eventColor(k: AiEvent['kind']): string {
  if (k === 'completed') return 'ts-good';
  if (k === 'error') return 'ts-bad-text';
  if (k === 'retry') return 'ts-warn';
  if (k === 'streaming') return 'ts-info';
  return 'ss-muted';
}
