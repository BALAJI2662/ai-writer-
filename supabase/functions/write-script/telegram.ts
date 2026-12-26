// Small Telegram Bot API helper, the same copy in every function that talks to Telegram.
export async function tg<T = unknown>(token: string, method: string, body: Record<string, unknown>, tries = 2): Promise<T> {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  }).catch(() => { throw new Error("Can't reach Telegram"); }); // not the error itself: it can name the address, which holds the bot's key
  const j = await r.json().catch(() => ({ ok: false, description: `HTTP ${r.status}` }));
  if (j.ok) return j.result as T;
  if (tries > 1 && (r.status === 429 || r.status >= 500)) { // Telegram is busy: once more, after the pause it asks for
    await new Promise((done) => setTimeout(done, Math.min(Number(j.parameters?.retry_after) || 2, 10) * 1000));
    return tg<T>(token, method, body, tries - 1);
  }
  throw new Error(`Telegram ${method}: ${j.description}`);
}

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A web address Telegram accepts, or null: one odd link would make it refuse the whole message. */
export function safeUrl(url: string | null | undefined): string | null {
  try { const u = new URL(url ?? ""); return /^https?:$/.test(u.protocol) && u.href.length < 2000 ? u.href.replace(/"/g, "%22") : null; } catch { return null; }
}

export const REGION_LABEL: Record<string, string> = { ap: "Andhra & Telangana", india: "India", world: "World" };

// Secret Telegram sends back on every webhook call, derived from the bot token so no extra key is needed.
export async function webhookSecret(token: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("newsdesk-webhook:" + token));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}

export function storyButtons(storyId: number, url: string | null, outlet: string | null) {
  const rows: Record<string, unknown>[][] = [[
    { text: "✅ Shortlist", callback_data: `sl:${storyId}` },
    { text: "✍️ Write script", callback_data: `ws:${storyId}` },
    { text: "🚫 Ignore", callback_data: `ig:${storyId}` },
  ]];
  const link = safeUrl(url);
  if (link) rows.push([{ text: `🔗 Read${outlet ? ": " + outlet : ""}`, url: link }]);
  return { inline_keyboard: rows };
}
