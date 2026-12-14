import { describe, it, expect, jest, afterEach } from '@jest/globals';
import type { Config } from '../../src/config.js';
import type { SuggestionRow } from '../../src/types.js';

// Each test sets the text blocks the "model" answers with.
let blocks: { type: string; text?: string; citations?: unknown[] }[] = [];
const requests: Record<string, unknown>[] = [];
// Replies served before falling back to `blocks`, to script a paused turn.
let queued: { stop_reason: string; content: typeof blocks }[] = [];
jest.unstable_mockModule('../../src/ai/client.js', () => ({
  hasAnthropicKey: () => false,
  callMessages: (_caller: string, body: Record<string, unknown>) => {
    // Deep copy: the caller reuses and extends its messages array between requests.
    requests.push(JSON.parse(JSON.stringify(body)) as Record<string, unknown>);
    return Promise.resolve(queued.shift() ?? { stop_reason: 'end_turn', content: blocks });
  },
}));

const { closeDb } = await import('../../src/db/index.js');
const { createItem, createTrip } = await import('../../src/routes/trips.js');
const { runSuggest } = await import('../../src/ai/suggest.js');
const { runChat } = await import('../../src/ai/chat.js');
const { freshDb } = await import('../helpers/db.js');

const CONFIG: Config = {
  port: 0,
  allowed_emails: ['test@example.com'],
  trust_proxy: 0,
  ai: { model: 'test-model', thinking_budget_tokens: 0, max_suggestions: 3, max_web_searches: 2 },
  uploads: { max_bytes: 1024 },
};

afterEach(() => {
  closeDb();
  requests.length = 0;
  queued = [];
});

function setup() {
  const { db, userId } = freshDb();
  const trip = createTrip(
    db,
    { name: 'Destination A', start_date: '2030-01-10', end_date: '2030-01-12' },
    userId,
  );
  createItem(
    db,
    trip.id,
    {
      day_date: '2030-01-10',
      kind: 'activity',
      title: 'Walk the old quarter',
      start_time: '23:00',
      end_time: '01:00',
    },
    userId,
  );
  return { db, trip, userId };
}

/** Split `text` into text blocks the way a cited web-search answer arrives. */
function splitAt(text: string, ...cuts: string[]): typeof blocks {
  const out: typeof blocks = [];
  let rest = text;
  for (const cut of cuts) {
    const at = rest.indexOf(cut);
    out.push({ type: 'text', text: rest.slice(0, at) });
    out.push({ type: 'web_search_tool_result' });
    rest = rest.slice(at);
  }
  out.push({ type: 'text', text: rest, citations: [{ url: 'https://example.com' }] });
  return out;
}

describe('runSuggest', () => {
  it('parses an answer split into cited text blocks mid-string', async () => {
    const { db, trip } = setup();
    const answer = JSON.stringify({
      suggestions: [
        {
          kind: 'add_item',
          payload: { day_date: '2030-01-11', kind: 'option', title: 'Botanical garden' },
          rationale: 'Open late on weekdays, per the official site.',
          citations: [{ url: 'https://example.com', title: 'Hours' }],
        },
        { kind: 'note', payload: { body: 'Bring cash.' }, rationale: 'Small vendors.' },
      ],
    });
    blocks = splitAt(answer, 'per the official', 'Bring cash');

    const rows: SuggestionRow[] = await runSuggest(db, CONFIG, trip.id);

    expect(rows.map((r) => r.kind)).toEqual(['add_item', 'note']);
    expect(rows[0].rationale).toBe('Open late on weekdays, per the official site.');
    expect(new Set(rows.map((r) => r.batch_id)).size).toBe(1);
    expect(JSON.parse(rows[1].citations_json)).toEqual([]);
  });

  it('tolerates a fenced answer, and sends the trip and busy windows', async () => {
    const { db, trip } = setup();
    blocks = [{ type: 'text', text: '```json\n{"suggestions":[]}\n```' }];
    expect(await runSuggest(db, CONFIG, trip.id)).toEqual([]);

    const body = requests[0];
    expect(body).toMatchObject({ model: 'test-model', max_tokens: 8192 });
    expect(body).not.toHaveProperty('thinking');
    expect(body.tools).toEqual([{ type: 'web_search_20250305', name: 'web_search', max_uses: 2 }]);
    const prompt = (body.messages as { content: string }[])[0].content;
    expect(prompt).toContain('Dates: 2030-01-10 → 2030-01-12');
    // The 23:00-01:00 item wraps past midnight into the next day.
    expect(prompt).toContain('2030-01-10 23:00 → 2030-01-11 01:00');
  });

  it("ends a transit's busy window on its arrival date", async () => {
    const { db, trip, userId } = setup();
    const flight = (from: string, to: string, attrs: Record<string, unknown>): void => {
      createItem(
        db,
        trip.id,
        {
          day_date: '2030-01-10',
          kind: 'transit',
          title: '',
          attributes: { departure_airport: from, arrival_airport: to, ...attrs },
        },
        userId,
      );
    };
    // Lands the next day at a later clock time than it left: no wrap to read.
    flight('AAA', 'BBB', {
      departure_date: '2030-01-10',
      departure_time: '10:00',
      arrival_date: '2030-01-11',
      arrival_time: '12:00',
    });
    // Lands two days on, at an earlier clock time.
    flight('CCC', 'DDD', {
      departure_date: '2030-01-10',
      departure_time: '22:00',
      arrival_date: '2030-01-12',
      arrival_time: '06:00',
    });
    // Lands the same date at an earlier clock time (across time zones): not the next day.
    flight('EEE', 'FFF', {
      departure_date: '2030-01-10',
      departure_time: '17:00',
      arrival_date: '2030-01-10',
      arrival_time: '10:00',
    });
    blocks = [{ type: 'text', text: '{"suggestions":[]}' }];
    await runSuggest(db, CONFIG, trip.id);

    const prompt = (requests[0].messages as { content: string }[])[0].content;
    expect(prompt).toContain('2030-01-10 10:00 → 2030-01-11 12:00 · "AAA → BBB"');
    expect(prompt).toContain('2030-01-10 22:00 → 2030-01-12 06:00 · "CCC → DDD"');
    expect(prompt).toContain('2030-01-10 17:00 → 2030-01-10 10:00 · "EEE → FFF"');
  });

  it('takes the answer after narration between searches', async () => {
    const { db, trip } = setup();
    blocks = [
      { type: 'text', text: 'Let me check what is open that week.' },
      { type: 'server_tool_use' },
      { type: 'web_search_tool_result' },
      { type: 'text', text: '{"suggestions":[{"kind":"note","payload":{},"rationale":"Ok."}]}' },
    ];
    expect((await runSuggest(db, CONFIG, trip.id)).map((r) => r.rationale)).toEqual(['Ok.']);
  });

  it('resumes a paused turn by resending it with the partial answer', async () => {
    const { db, trip } = setup();
    const paused = [
      { type: 'text', text: 'Searching.' },
      { type: 'server_tool_use', id: 'srvtoolu_1' },
    ];
    queued = [{ stop_reason: 'pause_turn', content: paused }];
    blocks = [
      { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1' } as (typeof blocks)[number],
      { type: 'text', text: '{"suggestions":[{"kind":"note","payload":{},"rationale":"Done."}]}' },
    ];

    const rows = await runSuggest(db, CONFIG, trip.id);

    expect(rows.map((r) => r.rationale)).toEqual(['Done.']);
    expect(requests).toHaveLength(2);
    const [first, second] = requests.map((r) => r.messages as { role: string }[]);
    expect(first).toHaveLength(1);
    expect(second).toEqual([first[0], { role: 'assistant', content: paused }]);
  });

  it('gives up on a turn that stays paused', async () => {
    const { db, trip } = setup();
    queued = Array.from({ length: 6 }, () => ({
      stop_reason: 'pause_turn',
      content: [{ type: 'text', text: 'Still searching.' }],
    }));
    await expect(runSuggest(db, CONFIG, trip.id)).rejects.toThrow('still paused after 5 resumes');
    expect(requests).toHaveLength(6);
  });

  it('fails loudly on an unknown trip', async () => {
    const { db } = setup();
    await expect(runSuggest(db, CONFIG, 999)).rejects.toThrow('Trip 999 not found');
  });
});

describe('runChat', () => {
  it('strips the suggestions block from the reply and stores its cards', async () => {
    const { db, trip } = setup();
    const cards = JSON.stringify([
      {
        kind: 'move_item',
        target_item_id: 1,
        payload: { day_date: '2030-01-11' },
        rationale: 'Quieter on the second day, per a local guide.',
      },
    ]);
    blocks = splitAt(
      `Here is one idea.\n<suggestions>${cards}</suggestions>\nAnything else?`,
      'per a local',
    );

    const res = await runChat(db, CONFIG, trip.id, [{ role: 'user', content: 'Ideas?' }]);

    expect(res.reply).toBe('Here is one idea.\n\nAnything else?');
    expect(res.suggestions).toHaveLength(1);
    expect(res.suggestions[0]).toMatchObject({ kind: 'move_item', target_item_id: 1 });
  });

  it('replies without cards when the block is malformed', async () => {
    const { db, trip } = setup();
    blocks = [{ type: 'text', text: 'Hmm. <suggestions>[{"kind":"teleport"}]</suggestions>' }];
    const res = await runChat(db, CONFIG, trip.id, [{ role: 'user', content: 'Ideas?' }]);
    expect(res).toEqual({ reply: 'Hmm.', suggestions: [] });
  });
});
