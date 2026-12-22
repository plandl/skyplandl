// The text model, over OpenRouter's chat completions. The window gives only messages and tools: the address, the model
// and the limits are set here.

import type { ModelEvent, ModelRequest } from "../shared/model.ts";
import { BUILDER_MAX_TOKENS, BUILDER_MODEL, BUILDER_TIER } from "../shared/providers.ts";
import { AnswerReader } from "../shared/stream.ts";
import { OFFLINE, requestProblem } from "./errors.ts";

export interface AskOptions {
  key: string;
  /** Keeps a conversation's requests with one provider, whose cache then holds the system prompt. */
  session: string;
  signal: AbortSignal;
  server: string;
  effort: string;
  fetch?: typeof fetch;
}

export function requestBody({ messages, tools }: ModelRequest, session: string, effort: string): Record<string, unknown> {
  return {
    model: BUILDER_MODEL,
    messages,
    tools,
    tool_choice: "auto",
    parallel_tool_calls: true,
    stream: true,
    max_tokens: BUILDER_MAX_TOKENS,
    service_tier: BUILDER_TIER,
    reasoning: { effort },
    session_id: session
  };
}

export async function askModel(request: ModelRequest, onEvent: (event: ModelEvent) => void, { key, session, signal, server, effort, fetch: send = fetch }: AskOptions): Promise<void> {
  let response: Response;
  try {
    response = await send(`${server}/api/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "X-Title": "SkyPlanDL" },
      body: JSON.stringify(requestBody(request, session, effort)),
      signal
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new Error(OFFLINE);
  }
  if (!response.ok || !response.body) {
    const body = (await response.json().catch(() => undefined)) as { error?: { message?: string } } | undefined;
    throw new Error(requestProblem(response.status, body?.error?.message));
  }
  const reader = new AnswerReader(onEvent);
  const decoder = new TextDecoder();
  for await (const piece of response.body) reader.push(decoder.decode(piece as Uint8Array, { stream: true }));
  reader.end();
}
