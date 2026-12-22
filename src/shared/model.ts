// What the engine asks of a text model, and what comes back, whoever answers: the network or a test's script.

export interface ToolCall {
  id: string;
  name: string;
  /** JSON, as the model wrote it. */
  args: string;
}

export type Message =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[]; reasoning_details?: unknown[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface Tool {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ModelRequest {
  messages: Message[];
  tools: Tool[];
}

export type ModelEvent =
  | { type: "call"; call: ToolCall }
  | { type: "text"; delta: string }
  /** The last one, from the main process: nothing comes after it. */
  | { type: "end" }
  | { type: "usage"; cost: number; input: number; cached: number; output: number }
  | { type: "reasoning"; details: unknown[] };

export interface ModelClient {
  /** Asks, and tells of each tool call as soon as it is whole. Rejects with a message fit to show. */
  ask(request: ModelRequest, onEvent: (event: ModelEvent) => void, signal: AbortSignal): Promise<void>;
}
