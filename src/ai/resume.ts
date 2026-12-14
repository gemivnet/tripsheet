import { callMessages } from './client.js';

interface Reply {
  stop_reason?: string;
  content?: unknown[];
}

/** Most resumes allowed for one turn before giving up (each is a full request). */
const MAX_PAUSE_RESUMES = 5;

/**
 * Like {@link callMessages}, for requests that use server tools (web search). When the
 * server's own tool loop hits its iteration limit it ends the response with
 * `stop_reason: "pause_turn"` part-way through the turn; the documented way on is to send
 * the request again with that response appended, unchanged, as an assistant message.
 * Without this, a long research turn came back as narration with no answer in it.
 *
 * Returns the last response with `content` holding every response's blocks in order,
 * so callers see the whole turn.
 */
export async function callMessagesToEnd(
  caller: string,
  body: Record<string, unknown>,
): Promise<{ stop_reason?: string; content: unknown[] }> {
  const messages = [...((body.messages as unknown[] | undefined) ?? [])];
  const content: unknown[] = [];
  let response = await callMessages<Reply>(caller, body);
  content.push(...(response.content ?? []));
  for (let i = 0; i < MAX_PAUSE_RESUMES && response.stop_reason === 'pause_turn'; i++) {
    messages.push({ role: 'assistant', content: response.content ?? [] });
    response = await callMessages<Reply>(caller, { ...body, messages });
    content.push(...(response.content ?? []));
  }
  if (response.stop_reason === 'pause_turn') {
    throw new Error(`The model's turn was still paused after ${MAX_PAUSE_RESUMES} resumes.`);
  }
  return { ...response, content };
}
