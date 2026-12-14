import { describe, it, expect, jest, beforeEach } from '@jest/globals';

interface Script {
  error?: { status: number; headers?: Record<string, string>; message: string };
  text?: string;
  usage?: { input_tokens: number; output_tokens: number };
  gate?: Promise<void>;
}
const scripts: Script[] = [];
let inFlight = 0;
let peak = 0;

// A stand-in for the SDK's streaming call: replays one scripted outcome per call.
class FakeAnthropic {
  messages = {
    stream: (body: unknown) => {
      const script = scripts.shift() ?? { text: 'ok' };
      const listeners: ((chunk: string) => void)[] = [];
      return {
        body,
        on: (event: string, fn: (chunk: string) => void) => {
          if (event === 'text') listeners.push(fn);
        },
        finalMessage: async () => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          try {
            await script.gate;
            if (script.error) {
              throw Object.assign(new Error(script.error.message), script.error);
            }
            for (const fn of listeners) fn(script.text ?? '');
            return {
              stop_reason: 'end_turn',
              content: [{ type: 'text', text: script.text ?? '' }],
              usage: script.usage ?? { input_tokens: 1, output_tokens: 1 },
            };
          } finally {
            inFlight -= 1;
          }
        },
      };
    },
  };
}
jest.unstable_mockModule('@anthropic-ai/sdk', () => ({ default: FakeAnthropic }));
process.env.ANTHROPIC_API_KEY = 'test-placeholder-not-a-key';

const client = await import('../../src/ai/client.js');

beforeEach(() => {
  scripts.length = 0;
  peak = 0;
  client.setAiPaused(false);
  client.setConcurrency(4);
  client.resetUsage();
});

const ask = (body: Record<string, unknown> = { messages: [] }) =>
  client.callMessages<{ content: { text: string }[] }>('test', body);

describe('callMessages', () => {
  it('returns the final message and tallies usage', async () => {
    scripts.push({ text: 'hello', usage: { input_tokens: 10, output_tokens: 3 } });
    const res = await ask();
    expect(res.content[0].text).toBe('hello');
    expect(client.getUsage()).toEqual({ input_tokens: 10, output_tokens: 3, requests: 1 });
  });

  it('retries rate limits and overloads, honouring retry-after', async () => {
    scripts.push(
      { error: { status: 429, headers: { 'retry-after': '0.01' }, message: 'slow down' } },
      { error: { status: 529, headers: { 'retry-after': '0.01' }, message: 'overloaded' } },
      { text: 'third time' },
    );
    expect((await ask()).content[0].text).toBe('third time');
    const kinds = client
      .getEvents()
      .slice(-6)
      .map((e) => e.kind);
    expect(kinds.filter((k) => k === 'retry')).toHaveLength(2);
    expect(kinds.at(-1)).toBe('completed');
  });

  it('does not retry other errors', async () => {
    scripts.push({ error: { status: 400, message: 'bad request' } }, { text: 'never reached' });
    await expect(ask()).rejects.toThrow('bad request');
    expect(scripts).toHaveLength(1);
    expect(client.getLastExchange()?.error).toBe('bad request');
  });

  it('never runs more requests at once than the concurrency limit', async () => {
    client.setConcurrency(2);
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    for (let i = 0; i < 5; i++) scripts.push({ gate, text: `r${i}` });
    const all = Promise.all(Array.from({ length: 5 }, () => ask()));
    await new Promise((r) => setTimeout(r, 20));
    expect(client.getJobs().filter((j) => j.status === 'queued')).toHaveLength(3);
    open();
    expect((await all).map((r) => r.content[0].text)).toEqual(['r0', 'r1', 'r2', 'r3', 'r4']);
    expect(peak).toBe(2);
    expect(client.getJobs()).toEqual([]);
  });

  it('refuses while paused', async () => {
    client.setAiPaused(true);
    await expect(ask()).rejects.toThrow('AI is paused');
  });

  it('keeps document bytes out of the recorded exchange', async () => {
    const data = 'A'.repeat(5000);
    await ask({
      messages: [
        { role: 'user', content: [{ type: 'document', source: { type: 'base64', data } }] },
      ],
    });
    const recorded = JSON.stringify(client.getLastExchange()?.request);
    expect(recorded).not.toContain(data);
    expect(recorded).toContain('<5000 bytes redacted>');
  });
});
