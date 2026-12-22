// A stand-in for OpenRouter on this computer: the text model over HTTP and GPT-Live over a WebSocket, as their protocols
// have them, answering from the demo's script. It hears real sound but does not understand it: when it hears a sentence
// begin, it tells the script's next sentence, word by word. So the microphone, the connection, the stream and the
// playing of the voice are tried for real, and speech recognition and the models are not.

import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { SimulatedModel } from "../src/demo/simulated.ts";

const KEY = "Bearer sk-or-stand-in";
const RATE = 24_000;
/** Louder than this is speech; this long below it, ms, ends a sentence. */
const LOUD = 0.012;
const PAUSE = 1100;

/** Half a second of a soft tone, for the voice's answer. */
function tone() {
  const samples = new Int16Array(RATE / 2);
  for (let index = 0; index < samples.length; index += 1) samples[index] = 3000 * Math.sin((2 * Math.PI * 330 * index) / RATE);
  return Buffer.from(samples.buffer).toString("base64");
}

export async function standIn(turns, { word = 330 } = {}) {
  const model = new SimulatedModel({ first: 700, each: 350 });
  const seen = { requests: 0, heardMs: 0, sentences: 0, commentary: [], silent: 0, problems: [], muted: [] };

  const http = createServer((request, response) => {
    if (request.headers.authorization !== KEY) return response.writeHead(401).end("{}");
    if (request.url === "/api/v1/key") return response.end("{}");
    if (request.method !== "POST" || request.url !== "/api/v1/chat/completions") return response.writeHead(404).end("{}");
    let body = "";
    request.on("data", (piece) => { body += piece; });
    request.on("end", async () => {
      seen.requests += 1;
      const { messages, tools } = JSON.parse(body);
      const gone = new AbortController();
      response.on("close", () => gone.abort());
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const write = (value) => response.write(`data: ${JSON.stringify(value)}\n\n`);
      let index = 0;
      try {
        await model.ask({ messages, tools }, (event) => {
          if (event.type !== "call") return;
          const { id, name, args } = event.call;
          write({ choices: [{ delta: { tool_calls: [{ index, id, function: { name, arguments: "" } }] } }] });
          for (let at = 0; at < args.length; at += 40) write({ choices: [{ delta: { tool_calls: [{ index, function: { arguments: args.slice(at, at + 40) } }] } }] });
          index += 1;
        }, gone.signal);
        write({ choices: [{ delta: {}, finish_reason: "stop" }] });
        write({ choices: [], usage: { cost: 0, prompt_tokens: 0, completion_tokens: 0 } });
        response.end("data: [DONE]\n\n");
      } catch { response.end(); }
    });
  });

  new WebSocketServer({ server: http, path: "/api/alpha/realtime" }).on("connection", (socket, request) => {
    if (request.headers.authorization !== KEY || !request.url.includes("gpt-live-1.2")) seen.problems.push("wrong key or model");
    const tell = (event) => socket.readyState === 1 && socket.send(JSON.stringify(event));
    let quiet = PAUSE;
    let turn = -1;
    let ms = 0;
    let delegated = 0;
    const speak = async () => {
      turn += 1;
      const said = turns[turn];
      if (!said) return;
      seen.sentences += 1;
      model.expect(said);
      const began = ms;
      for (const [index, one] of said.says.split(" ").entries()) {
        tell({ type: "session.input_transcript.delta", delta: ` ${one}`, start_ms: began + index * word, end_ms: began + (index + 1) * word });
        await new Promise((done) => setTimeout(done, word));
      }
      delegated += 1;
      tell({ type: "session.delegation.created", offset_ms: ms, delegation: { id: `item_${delegated}`, type: "client", target: "client" } });
    };
    socket.on("message", (data) => {
      const event = JSON.parse(String(data));
      if (event.type === "session.start") {
        if (event.session?.audio?.format?.rate !== RATE) seen.problems.push("wrong sample rate");
        tell({ type: "session.started", session: { id: "sess_1" } });
      } else if (event.type === "session.input_audio.append") {
        const bytes = Buffer.from(event.audio, "base64");
        const samples = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        const length = (samples.length / RATE) * 1000;
        ms += length;
        seen.heardMs = ms;
        const level = Math.sqrt(samples.reduce((sum, sample) => sum + (sample / 32768) ** 2, 0) / samples.length);
        if (level < LOUD) quiet += length;
        else {
          if (quiet >= PAUSE) void speak();
          quiet = 0;
        }
      } else if (event.type === "session.commentary.append") {
        seen.commentary.push(event.content);
        tell({ type: "session.output_transcript.delta", delta: `${turns[turn]?.voice ?? event.content} ` });
        tell({ type: "session.output_audio.delta", delta: tone() });
        tell({ type: "session.usage.updated", usage: { seconds: ms / 1000 } });
      } else if (event.type === "session.thinking.append") seen.silent += 1;
      else if (event.type.startsWith("session.input_audio.")) seen.muted.push(event.type);
      else if (event.type === "session.close") tell({ type: "session.closed", usage: { seconds: ms / 1000 }, reason: "client_closed" });
      else seen.problems.push(`unknown event ${event.type}`);
    });
  });

  await new Promise((done) => http.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${http.address().port}`, seen, close: () => { http.closeAllConnections(); http.close(); } };
}
