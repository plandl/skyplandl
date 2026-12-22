import assert from "node:assert/strict";
import { test } from "node:test";
import type { LiveEvent } from "../src/shared/api.ts";
import { AnswerReader } from "../src/shared/stream.ts";
import type { ModelEvent } from "../src/shared/model.ts";
import { askModel } from "../src/main/builder-model.ts";
import { LiveSession } from "../src/main/live.ts";
import type { Socket } from "../src/main/live.ts";

const chunk = (delta: unknown, more: Record<string, unknown> = {}): string => `data: ${JSON.stringify({ choices: [{ delta, ...more }] })}\n\n`;
const STREAM = [
  ": OPENROUTER PROCESSING\n\n",
  chunk({ tool_calls: [{ index: 0, id: "a", function: { name: "change_plan", arguments: '{"patch":' } }] }),
  chunk({ tool_calls: [{ index: 0, function: { arguments: '{"é":1}}' } }] }),
  chunk({ tool_calls: [{ index: 1, id: "b", function: { name: "say", arguments: '{"text":"Hi"}' } }] }),
  chunk({}, { finish_reason: "tool_calls" }),
  `data: ${JSON.stringify({ choices: [], usage: { cost: 0.01, prompt_tokens: 6000, completion_tokens: 90, prompt_tokens_details: { cached_tokens: 5000 } } })}\n\n`,
  "data: [DONE]\n\n"
].join("");

test("a call is told as soon as the next one begins, however the stream is cut", () => {
  for (const size of [1, 7, 4096]) {
    const events: ModelEvent[] = [];
    const reader = new AnswerReader((event) => events.push(event));
    let toldAt = Infinity;
    for (let at = 0; at < STREAM.length; at += size) {
      reader.push(STREAM.slice(at, at + size));
      if (events.length === 1) toldAt = Math.min(toldAt, at);
    }
    if (size === 1) assert.ok(toldAt < STREAM.indexOf("finish_reason"));
    reader.end();
    assert.deepEqual(events, [
      { type: "call", call: { id: "a", name: "change_plan", args: '{"patch":{"é":1}}' } },
      { type: "call", call: { id: "b", name: "say", args: '{"text":"Hi"}' } },
      { type: "usage", cost: 0.01, input: 6000, cached: 5000, output: 90 }
    ]);
  }
});

test("a refused request says what to do, and never repeats the key", async () => {
  const options = { key: "sk-or-secret", session: "s", signal: new AbortController().signal, server: "https://example.test", effort: "low" };
  const ask = (answer: typeof fetch): Promise<void> => askModel({ messages: [], tools: [] }, () => {}, { ...options, fetch: answer });
  await assert.rejects(ask(async () => new Response("{}", { status: 402 })), /out of credit/);
  await assert.rejects(ask(async () => { throw new TypeError("sk-or-secret"); }), (error: Error) => /cannot be reached/.test(error.message) && !error.message.includes("secret"));
  await assert.rejects(ask(async () => new Response('data: {"error":{"message":"Overloaded"}}\n\n')), /Overloaded/);
});

class FakeSocket implements Socket {
  readonly sent: Record<string, any>[] = [];
  private readonly listeners = new Map<string, (event: any) => void>();
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  close(): void { this.tell("close", { code: 1000 }); }
  addEventListener(type: string, listener: (event: any) => void): void { this.listeners.set(type, listener); }
  tell(type: string, event: unknown = {}): void { this.listeners.get(type)?.(event); }
  message(event: unknown): void { this.tell("message", { data: JSON.stringify(event) }); }
}

test("a voice session speaks GPT-Live's protocol", () => {
  const socket = new FakeSocket();
  const events: LiveEvent[] = [];
  const live = new LiveSession(socket, [{ speaker: "person", text: "A kitchen" }, { speaker: "voice", text: "Done" }], (event) => events.push(event));
  socket.tell("open");
  const [start] = socket.sent;
  assert.equal(start!.type, "session.start");
  assert.equal(start!.session.model, "gpt-live-1.2");
  assert.deepEqual(start!.session.input.map((one: any) => [one.role, one.content[0].type]), [["user", "input_text"], ["assistant", "output_text"]]);
  live.audio(new Int16Array([1, 2]).buffer);
  assert.equal(socket.sent.length, 1, "no sound before the session has started");
  socket.message({ type: "session.started" });
  live.audio(new Int16Array([1, 2]).buffer);
  assert.deepEqual(socket.sent[1], { type: "session.input_audio.append", audio: "AQACAA==" });
  socket.message({ type: "session.input_transcript.delta", delta: "A hall", start_ms: 0, end_ms: 400 });
  socket.message({ type: "session.delegation.created", offset_ms: 400, delegation: { id: "d1", target: "client" } });
  socket.message({ type: "session.output_audio.delta", delta: "AQACAA==" });
  socket.message({ type: "session.usage.updated", usage: { seconds: 60 } });
  live.command({ type: "aloud", text: "Done: added hall.", delegation: "d1" });
  live.command({ type: "mute", muted: true });
  assert.deepEqual(socket.sent.slice(2).map(({ type, delegation_id, content }) => [type, delegation_id, content]), [
    ["session.commentary.append", "d1", "Done: added hall."],
    ["session.input_audio.mute", undefined, undefined]
  ]);
  assert.deepEqual(events.map(({ type }) => type), ["started", "words", "delegated", "audio", "seconds"]);
  socket.tell("close", { code: 1000, reason: "max_session_duration" });
  assert.deepEqual(events.at(-1), { type: "closed", reason: "The voice session reached its 30 minutes.", again: true });
});

test("a voice that cannot connect says why once", () => {
  const start = (happens: (socket: FakeSocket) => void): string[] => {
    const socket = new FakeSocket();
    const events: LiveEvent[] = [];
    new LiveSession(socket, [], (event) => events.push(event));
    happens(socket);
    socket.tell("close", { code: 1006 });
    return events.map((event) => (event.type === "closed" ? event.reason : event.type));
  };
  assert.deepEqual(start((socket) => socket.tell("refused", { code: 403, reason: "No realtime access." })), ["OpenRouter does not let this key use the model: No realtime access."]);
  assert.match(start((socket) => socket.tell("refused", { code: 402 }))[0]!, /out of credit/);
  assert.match(start((socket) => socket.tell("error"))[0]!, /cannot be reached/);
});
