// The model's answer as it streams in (server-sent events of a chat completion), made into whole tool calls. A call is
// told as soon as the next one begins or the answer ends, so the first room is drawn while the second is still written.

import type { ModelEvent, ToolCall } from "./model.ts";

interface Chunk {
  error?: { message?: string; code?: number | string };
  choices?: {
    delta?: {
      content?: string | null;
      reasoning_details?: unknown[];
      tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
}

export class AnswerReader {
  private rest = "";
  private readonly calls = new Map<number, ToolCall & { told: boolean }>();
  private readonly reasoning: unknown[] = [];
  private readonly onEvent: (event: ModelEvent) => void;

  constructor(onEvent: (event: ModelEvent) => void) {
    this.onEvent = onEvent;
  }

  /** Takes the next piece of the body, cut anywhere. */
  push(text: string): void {
    this.rest += text;
    const lines = this.rest.split(/\r?\n/);
    this.rest = lines.pop()!;
    for (const line of lines) this.line(line);
  }

  end(): void {
    if (this.rest) this.line(this.rest);
    this.rest = "";
    this.finish();
  }

  private line(line: string): void {
    // Lines that begin with ":" are comments that keep the connection open.
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (data === "" || data === "[DONE]") return;
    const chunk = JSON.parse(data) as Chunk;
    if (chunk.error) throw new Error(chunk.error.message ?? "The model stopped with an error.");
    const choice = chunk.choices?.[0];
    if (choice?.delta?.content) this.onEvent({ type: "text", delta: choice.delta.content });
    if (choice?.delta?.reasoning_details) this.reasoning.push(...choice.delta.reasoning_details);
    for (const part of choice?.delta?.tool_calls ?? []) {
      const index = part.index ?? 0;
      let call = this.calls.get(index);
      if (!call) {
        // A new call begins, so those before it are whole.
        this.tellCalls();
        call = { id: part.id ?? `call_${index}`, name: "", args: "", told: false };
        this.calls.set(index, call);
      }
      if (part.id) call.id = part.id;
      call.name += part.function?.name ?? "";
      call.args += part.function?.arguments ?? "";
    }
    if (choice?.finish_reason) this.finish();
    if (chunk.usage) {
      const { cost = 0, prompt_tokens = 0, completion_tokens = 0, prompt_tokens_details } = chunk.usage;
      this.onEvent({ type: "usage", cost, input: prompt_tokens, cached: prompt_tokens_details?.cached_tokens ?? 0, output: completion_tokens });
    }
  }

  private tellCalls(): void {
    for (const call of this.calls.values()) {
      if (call.told) continue;
      call.told = true;
      this.onEvent({ type: "call", call: { id: call.id, name: call.name, args: call.args } });
    }
  }

  private finish(): void {
    if (this.reasoning.length > 0) this.onEvent({ type: "reasoning", details: this.reasoning.splice(0) });
    this.tellCalls();
  }
}
