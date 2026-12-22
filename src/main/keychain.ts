// The API key, in the macOS Keychain (the Windows Credential Manager on Windows). It is read when a request is made and
// kept nowhere else: not in a file, a log or the window.

import { AsyncEntry } from "@napi-rs/keyring";

const entry = (): AsyncEntry => new AsyncEntry("SkyPlanDL", "openrouter-api-key");

export async function readKey(): Promise<string | undefined> {
  return (await entry().getPassword()) ?? undefined;
}

export async function storeKey(key: string): Promise<void> {
  await entry().setPassword(key);
}

export async function forgetKey(): Promise<void> {
  await entry().deletePassword();
}
