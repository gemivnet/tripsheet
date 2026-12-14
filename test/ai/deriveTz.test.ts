import { describe, it, expect, jest } from '@jest/globals';

const calls: unknown[] = [];
let replyText = '';
jest.unstable_mockModule('../../src/ai/client.js', () => ({
  callMessages: (_caller: string, body: unknown) => {
    calls.push(body);
    return Promise.resolve({ content: [{ type: 'text', text: replyText }] });
  },
}));

const { deriveTimezone } = await import('../../src/ai/deriveTz.js');

describe('deriveTimezone', () => {
  it('answers a repeated transit lookup from the cache with both legs', async () => {
    replyText = '{"tz":"America/New_York","end_tz":"Europe/London"}';
    const first = await deriveTimezone('Springfield to Metropolis', 'transit');
    const second = await deriveTimezone('  springfield TO metropolis ', 'transit');

    expect(first).toEqual({ tz: 'America/New_York', end_tz: 'Europe/London' });
    expect(second).toEqual(first);
    expect(calls).toHaveLength(1);
  });

  it('drops values that are not IANA-shaped', async () => {
    replyText = 'Sure! {"tz":"somewhere nice","end_tz":null}';
    expect(await deriveTimezone('a vague place', 'activity')).toEqual({ tz: null, end_tz: null });
  });

  it('returns nulls when the reply holds no JSON', async () => {
    replyText = 'I am not sure.';
    expect(await deriveTimezone('the airport', 'activity')).toEqual({ tz: null, end_tz: null });
  });
});
