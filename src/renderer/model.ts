// The builder's model, asked through the main process, which has the key.

import type { SkyApi } from "../shared/api.ts";
import type { ModelClient, ModelEvent, ModelRequest } from "../shared/model.ts";
import { message } from "../voice/session.ts";

export class RemoteModel implements ModelClient {
  private readonly api: SkyApi["model"];
  private readonly listeners = new Map<number, (event: ModelEvent) => void>();
  private last = 0;

  constructor(api: SkyApi["model"]) {
    this.api = api;
    api.onEvent((id, event) => this.listeners.get(id)?.(event));
  }

  async ask(request: ModelRequest, onEvent: (event: ModelEvent) => void, signal: AbortSignal): Promise<void> {
    this.last += 1;
    const id = this.last;
    const stop = (): void => this.api.stop(id);
    this.listeners.set(id, onEvent);
    signal.addEventListener("abort", stop, { once: true });
    try {
      await this.api.ask(id, request);
    } catch (error) {
      throw new Error(message(error));
    } finally {
      signal.removeEventListener("abort", stop);
      this.listeners.delete(id);
    }
  }
}
