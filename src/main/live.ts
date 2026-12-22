// The voice: one session of Muse over OpenRouter's realtime WebSocket. It writes down the person's words as they are
// said, and speaks the lines the app gives it. It is not left to answer by itself: it would tell of changes not made.

import WebSocket from "ws";
import type { LiveCommand, LiveEvent } from "../shared/api.ts";
import { REALTIME_PATH, SAMPLE_RATE, VOICE_MODEL } from "../shared/providers.ts";
import { OFFLINE, requestProblem } from "./errors.ts";

/** The part of a WebSocket used here, so that a test can stand in for it. */
export interface Socket {
  send(data: string): void;
  close(code?: number): void;
  addEventListener(type: "open" | "message" | "close" | "refused" | "error", listener: (event: { data?: unknown; code?: number; reason?: string }) => void): void;
}

export const VOICE_INSTRUCTIONS = `You are the voice of SkyPlanDL (say "Sky Plandel"), an app that draws a floor plan while a person describes it.
The app sends you messages that begin with SAY or TELL. Speak only what the latest one gives you, and nothing of your own:
- SAY: speak the sentence as it is, in the same words.
- TELL: say in at most eight plain words what was done, naming only the rooms and things in the message ("The kitchen is
  in"). Leave out sizes and small moves. If something could not be done, say that and why, in one short sentence.
Speak warmly and calmly, in the language the person speaks. Never add a question, an offer or a fact. "PlanDL" is said
"Plandel".`;

/** Quiet that ends a stretch of the person's speech, ms. */
const SILENCE = 800;

export function sessionSetup(): Record<string, unknown> {
  return {
    type: "session.update",
    session: {
      type: "realtime",
      instructions: VOICE_INSTRUCTIONS,
      audio: {
        input: {
          transcription: {},
          // It never answers by itself: the app says when, and what.
          turn_detection: { type: "server_vad", silence_duration_ms: SILENCE, create_response: false }
        }
      }
    }
  };
}

const PROBLEMS: Record<string, string> = {
  idle_timeout: "The voice was quiet for a while and was disconnected.",
  max_session_duration: "The voice session reached its time limit.",
  budget_exhausted: "The OpenRouter account ran out of credit.",
  access_revoked: "The OpenRouter key may no longer use the voice model.",
  rate_limited: "OpenRouter is limiting voice sessions. Wait a minute."
};

/** The session went on for too long, or its server restarts: the app may connect again by itself. */
const AGAIN = /max_session_duration|server_restart|reservation_expired/;

export class LiveSession {
  private readonly socket: Socket;
  private readonly onEvent: (event: LiveEvent) => void;
  private started = false;
  private ended = false;

  constructor(socket: Socket, onEvent: (event: LiveEvent) => void) {
    this.socket = socket;
    this.onEvent = onEvent;
    socket.addEventListener("open", () => this.write(sessionSetup()));
    socket.addEventListener("message", ({ data }) => this.read(String(data)));
    socket.addEventListener("close", ({ code, reason }) => {
      const why = reason || (code === 1012 ? "server_restart" : "");
      const problem = PROBLEMS[why] ?? (this.started ? "" : "The voice was disconnected before it began.");
      this.end(problem || (code !== undefined && code >= 1008 ? "The voice was disconnected." : ""), this.started && (AGAIN.test(why) || code === 1012));
    });
    socket.addEventListener("refused", ({ code, reason }) => this.end(requestProblem(code ?? 0, reason), false));
    socket.addEventListener("error", () => { if (!this.started) this.end(OFFLINE, false); });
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
      case "session.updated":
        if (this.started) break;
        this.started = true;
        this.onEvent({ type: "started" });
        break;
      case "response.output_audio.delta": {
        const bytes = Buffer.from(String(event.delta ?? ""), "base64");
        this.onEvent({ type: "audio", pcm: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer });
        break;
      }
      case "conversation.item.input_audio_transcription.delta":
        this.onEvent({ type: "words", speaker: "person", text: String(event.delta ?? "") });
        break;
      case "response.output_audio_transcript.delta":
        this.onEvent({ type: "words", speaker: "voice", text: String(event.delta ?? "") });
        break;
      case "input_audio_buffer.speech_started":
      case "input_audio_buffer.speech_stopped":
        this.onEvent({ type: "speaking", speaker: "person", speaks: event.type.endsWith("started") });
        break;
      case "response.created":
      case "response.done":
        this.onEvent({ type: "speaking", speaker: "voice", speaks: event.type.endsWith("created") });
        break;
      case "openrouter.session.cost":
        if (typeof event.cost_dollars === "number") this.onEvent({ type: "cost", dollars: event.cost_dollars });
        break;
      case "error": {
        const { message, code } = (event.error ?? {}) as { message?: string; code?: string };
        // Before the session starts an error ends it; later ones are about one event, and the session goes on.
        if (!this.started && code !== "session_option_ignored") {
          this.end(`The voice could not start: ${(message ?? "unknown problem").slice(0, 200)}`, false);
          this.socket.close();
        } else console.error(`voice: ${(message ?? "").slice(0, 200)}`);
        break;
      }
      default:
    }
  }

  audio(pcm: ArrayBuffer): void {
    if (this.started) this.write({ type: "input_audio_buffer.append", audio: Buffer.from(pcm).toString("base64") });
  }

  command(command: LiveCommand): void {
    if (command.type === "close") {
      this.end("", false);
      this.socket.close(1000);
    } else if (!this.started) return;
    else if (command.type === "aloud") {
      this.write({ type: "conversation.item.create", item: { type: "message", role: "system", content: [{ type: "input_text", text: command.text.slice(0, 1600) }] } });
      this.write({ type: "response.create" });
    }
    // Muted in the middle of a word, the voice would wait for its end for ever: a second of silence ends it.
    else this.audio(new ArrayBuffer(SAMPLE_RATE * 2));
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
