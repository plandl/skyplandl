// What went wrong with a request, in words that say what to do. Never the response's own text beyond its message, and
// never the request, which carries the key.

export function requestProblem(status: number, message?: string): string {
  if (status === 401) return "OpenRouter does not accept the API key. Set it again in Settings.";
  if (status === 402) return "The OpenRouter account is out of credit. A voice session needs about $1 of balance.";
  if (status === 403) return `OpenRouter does not let this key use the model${message ? `: ${message.slice(0, 300)}` : ". Check the key's limits and the account's privacy settings."}`;
  if (status === 429) return "OpenRouter is limiting requests. It will be tried again with your next words.";
  if (status >= 500) return "The model's provider has a problem just now. It will be tried again with your next words.";
  return `OpenRouter refused the request (${status})${message ? `: ${message.slice(0, 200)}` : "."}`;
}

export const OFFLINE = "OpenRouter cannot be reached. Check the internet connection.";
