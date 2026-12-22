import assert from "node:assert/strict";
import { test } from "node:test";
import type { LiveEvent } from "../src/shared/api.ts";
import { AnswerReader } from "../src/shared/stream.ts";
import type { ModelEvent } from "../src/shared/model.ts";
import { RemoteModel } from "../src/renderer/model.ts";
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

test("a voice session speaks Muse's protocol, and says only what it is given", () => {
  const socket = new FakeSocket();
  const events: LiveEvent[] = [];
  const live = new LiveSession(socket, (event) => events.push(event));
  socket.tell("open");
  assert.equal(socket.sent[0]!.type, "session.update");
  assert.equal(socket.sent[0]!.session.audio.input.turn_detection.create_response, false);
  live.audio(new Int16Array([1, 2]).buffer);
  live.command({ type: "aloud", text: "SAY: Hello" });
  assert.equal(socket.sent.length, 1, "nothing before the session has started");
  socket.message({ type: "error", error: { code: "session_option_ignored", message: "x" } });
  socket.message({ type: "session.updated" });
  live.audio(new Int16Array([1, 2]).buffer);
  live.command({ type: "aloud", text: "TELL: added hall" });
  assert.deepEqual(socket.sent.slice(1), [
    { type: "input_audio_buffer.append", audio: "AQACAA==" },
    { type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text", text: "TELL: added hall" }] } },
    { type: "response.create" }
  ]);
  socket.message({ type: "input_audio_buffer.speech_started" });
  socket.message({ type: "conversation.item.input_audio_transcription.delta", delta: "A hall" });
  socket.message({ type: "input_audio_buffer.speech_stopped" });
  socket.message({ type: "response.created" });
  socket.message({ type: "response.output_audio.delta", delta: "AQACAA==" });
  socket.message({ type: "response.done" });
  socket.message({ type: "openrouter.session.cost", cost_dollars: 0.004 });
  assert.deepEqual(events.map((event) => (event.type === "speaking" ? `${event.speaker} ${event.speaks}` : event.type)), ["started", "person true", "words", "person false", "voice true", "audio", "voice false", "cost"]);
  socket.tell("close", { code: 1000, reason: "max_session_duration" });
  assert.deepEqual(events.at(-1), { type: "closed", reason: "The voice session reached its time limit.", again: true });
});

test("a voice that cannot connect says why once", () => {
  const start = (happens: (socket: FakeSocket) => void): string[] => {
    const socket = new FakeSocket();
    const events: LiveEvent[] = [];
    new LiveSession(socket, (event) => events.push(event));
    happens(socket);
    socket.tell("close", { code: 1006 });
    return events.map((event) => (event.type === "closed" ? event.reason : event.type));
  };
  assert.deepEqual(start((socket) => socket.tell("refused", { code: 403, reason: "No realtime access." })), ["OpenRouter does not let this key use the model: No realtime access."]);
  assert.match(start((socket) => socket.tell("refused", { code: 402 }))[0]!, /out of credit/);
  assert.match(start((socket) => socket.tell("error"))[0]!, /cannot be reached/);
});

test("the last events of an answer count, though they come after its end was told", async () => {
  let tell = (_id: number, _event: ModelEvent): void => {};
  const model = new RemoteModel({
    ask: async (id) => {
      setTimeout(() => {
        tell(id, { type: "call", call: { id: "a", name: "change_plan", args: "{}" } });
        tell(id, { type: "usage", cost: 0.01, input: 1, cached: 0, output: 1 });
        tell(id, { type: "end" });
      }, 10);
    },
    stop: () => {},
    onEvent: (listener) => { tell = listener; }
  });
  const events: string[] = [];
  await model.ask({ messages: [], tools: [] }, ({ type }) => events.push(type), new AbortController().signal);
  assert.deepEqual(events, ["call", "usage"]);
});
