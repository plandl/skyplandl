// The voice: one GPT-Live session over OpenRouter's realtime WebSocket. GPT-Live hears and speaks at the same time;
// it has no tools, and hands requests to the app ("delegation"), which answers with what to say.

import WebSocket from "ws";
import type { HistoryLine, LiveCommand, LiveEvent } from "../shared/api.ts";
import { REALTIME_PATH, SAMPLE_RATE, VOICE_MODEL } from "../shared/providers.ts";
import { OFFLINE, requestProblem } from "./errors.ts";

/** The part of a WebSocket used here, so that a test can stand in for it. */
export interface Socket {
  send(data: string): void;
  close(code?: number): void;
  addEventListener(type: "open" | "message" | "close" | "refused" | "error", listener: (event: { data?: unknown; code?: number; reason?: string }) => void): void;
}

export const VOICE_INSTRUCTIONS = `You are the voice of SkyPlanDL (say "Sky Plandel"), an app that draws a floor plan while a person describes it.
The person talks; the app's builder hears every word too, changes the plan as they speak, and the person watches it grow.
Speak briefly, warmly and plainly: one short sentence, seldom two. The drawing is the answer. Never read out lists,
coordinates or all the sizes. Answer in the language the person speaks. PlanDL is said "Plandel".

Backchannel policy: Few backchannels. While the person describes the plan, listen in silence. A short "mm-hmm" now and
then is enough.

Interruption policy: Stop speaking at once when the person speaks. Listen until they finish, and answer only the latest
request. If they say "stop" or "wait", stop without a word.

Delegation policy:
Backend tools:
- Builder: adds, changes, moves and removes rooms, walls, doors, windows and furniture; undoes and redoes; shows the plan,
  the 3D model or a walk through the house; goes to a room; saves and opens files.

Delegate to the backend when:
- The person asks for or describes anything about the plan, or corrects it.
- The person asks to see, walk, go somewhere, undo, save or open.
- The person asks what is in the plan, how big it is or whether something fits.

Do not delegate when:
- The person greets you, thanks you or talks about something else: answer shortly.
- You cannot tell what they want: ask one short question.

Delegate to the backend before saying that anything was done, and do not guess the result. When the result comes, say it
in a few words ("The kitchen is in"). If it says something could not be done, say what and why.`;

const HISTORY_LINES = 30;
const HISTORY_LENGTH = 400;

export function sessionStart(history: readonly HistoryLine[], id: string): Record<string, unknown> {
  const input = history.slice(-HISTORY_LINES).map(({ speaker, text }) => ({
    type: "message",
    role: speaker === "person" ? "user" : "assistant",
    content: [{ type: speaker === "person" ? "input_text" : "output_text", text: text.slice(0, HISTORY_LENGTH) }]
  }));
  return {
    type: "session.start",
    event_id: id,
    session: {
      model: VOICE_MODEL.replace(/^openai\//, ""),
      instructions: VOICE_INSTRUCTIONS,
      audio: { format: { type: "audio/pcm", rate: SAMPLE_RATE }, output: { voice: "marin" } },
      delegation: { type: "client", acknowledgement_delay_ms: 1500 },
      speech_eagerness: "low",
      ...(input.length > 0 ? { input } : {})
    }
  };
}

const PROBLEMS: Record<string, string> = {
  idle_timeout: "The voice was quiet for a while and was disconnected.",
  max_session_duration: "The voice session reached its 30 minutes.",
  budget_exhausted: "The OpenRouter account ran out of credit.",
  access_revoked: "The OpenRouter key may no longer use the voice model.",
  rate_limited: "OpenRouter is limiting voice sessions. Wait a minute."
};

/** The session went on for too long, or its server restarts: the app may connect again by itself. */
const AGAIN = /max_session_duration|server_restart|reservation_expired/;

export class LiveSession {
  private readonly socket: Socket;
  private readonly onEvent: (event: LiveEvent) => void;
  private count = 0;
  private started = false;
  private ended = false;

  constructor(socket: Socket, history: readonly HistoryLine[], onEvent: (event: LiveEvent) => void) {
    this.socket = socket;
    this.onEvent = onEvent;
    socket.addEventListener("open", () => this.write(sessionStart(history, this.id())));
    socket.addEventListener("message", ({ data }) => this.read(String(data)));
    socket.addEventListener("close", ({ code, reason }) => {
      const why = reason || (code === 1012 ? "server_restart" : "");
      const problem = PROBLEMS[why] ?? (this.started ? "" : "The voice was disconnected before it began.");
      this.end(problem || (code !== undefined && code >= 1008 ? "The voice was disconnected." : ""), this.started && (AGAIN.test(why) || code === 1012));
    });
    socket.addEventListener("refused", ({ code, reason }) => this.end(requestProblem(code ?? 0, reason), false));
    socket.addEventListener("error", () => { if (!this.started) this.end(OFFLINE, false); });
  }

  private id(): string {
    this.count += 1;
    return `sky_${this.count}`;
  }

  private write(event: Record<string, unknown>): void {
    if (!this.ended) this.socket.send(JSON.stringify(event));
  }

  private end(reason: string, again: boolean): void {
    if (this.ended) return;
    this.ended = true;
    this.onEvent({ type: "closed", reason, again });
  }

  private read(text: string): void {
    const event = JSON.parse(text) as Record<string, unknown> & { type?: string };
    switch (event.type) {
      case "session.started":
        this.started = true;
        this.onEvent({ type: "started" });
        break;
      case "session.output_audio.delta": {
        const bytes = Buffer.from(String(event.delta ?? event.audio ?? ""), "base64");
        this.onEvent({ type: "audio", pcm: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer });
        break;
      }
      case "session.input_transcript.delta":
      case "session.output_transcript.delta":
        this.onEvent({
          type: "words",
          speaker: event.type === "session.input_transcript.delta" ? "person" : "voice",
          text: String(event.delta ?? ""),
          ...(typeof event.start_ms === "number" ? { startMs: event.start_ms } : {}),
          ...(typeof event.end_ms === "number" ? { endMs: event.end_ms } : {})
        });
        break;
      case "session.delegation.created": {
        const { id } = (event.delegation ?? {}) as { id?: string };
        if (id) this.onEvent({ type: "delegated", id });
        break;
      }
      case "session.usage.updated":
      case "session.closed": {
        const { seconds } = (event.usage ?? {}) as { seconds?: number };
        if (typeof seconds === "number") this.onEvent({ type: "seconds", seconds });
        if (event.type === "session.closed") {
          this.end("", false);
          this.socket.close();
        }
        break;
      }
      case "error": {
        const { message } = (event.error ?? {}) as { message?: string };
        // Before the session starts an error ends it; later ones are about one event, and the session goes on.
        if (!this.started) {
          this.end(`The voice could not start: ${(message ?? "unknown problem").slice(0, 200)}`, false);
          this.socket.close();
        } else console.error(`voice: ${(message ?? "").slice(0, 200)}`);
        break;
      }
      default:
    }
  }

  audio(pcm: ArrayBuffer): void {
    if (this.started) this.write({ type: "session.input_audio.append", audio: Buffer.from(pcm).toString("base64") });
  }

  command(command: LiveCommand): void {
    if (!this.started && command.type !== "close") return;
    switch (command.type) {
      case "aloud":
        this.write({ type: "session.commentary.append", event_id: this.id(), delegation_id: command.delegation, content: command.text.slice(0, 1600) });
        break;
      case "silent":
        this.write({ type: "session.thinking.append", event_id: this.id(), delegation_id: command.delegation, content: command.text.slice(0, 1600) });
        break;
      case "mute":
        this.write({ type: command.muted ? "session.input_audio.mute" : "session.input_audio.unmute", event_id: this.id() });
        break;
      case "close":
        if (this.started) this.write({ type: "session.close", event_id: this.id() });
        else this.socket.close();
        // The answer has the last count of seconds; without one, the line is cut.
        setTimeout(() => { this.end("", false); this.socket.close(); }, 1500);
    }
  }
}

export function connectVoice(key: string, server: string): Socket {
  const socket = new WebSocket(`${server.replace(/^http/, "ws")}${REALTIME_PATH}?model=${encodeURIComponent(VOICE_MODEL)}`, {
    headers: { Authorization: `Bearer ${key}` },
    handshakeTimeout: 15_000
  });
  const tell: Socket = {
    send: (data) => { if (socket.readyState === WebSocket.OPEN) socket.send(data); },
    close: (code) => socket.close(code),
    addEventListener: (type, listener) => {
      if (type === "open") socket.on("open", () => listener({}));
      else if (type === "message") socket.on("message", (data) => listener({ data: String(data) }));
      else if (type === "close") socket.on("close", (code, reason) => listener({ code, reason: String(reason) }));
      else if (type === "refused") {
        // The answer to a connection that is not let in, which says why.
        socket.on("unexpected-response", (request, response) => {
          let body = "";
          response.on("data", (piece) => { body += piece; });
          response.on("end", () => {
            listener({ code: response.statusCode ?? 0, reason: messageIn(body) });
            request.destroy();
          });
        });
      } else socket.on("error", (error) => listener({ reason: error.message }));
    }
  };
  return tell;
}

function messageIn(body: string): string {
  try {
    return String((JSON.parse(body) as { error?: { message?: string } }).error?.message ?? "");
  } catch {
    return "";
  }
}
