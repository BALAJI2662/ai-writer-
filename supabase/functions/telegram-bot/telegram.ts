// Small Telegram Bot API helper shared by rank-alert and telegram-bot (copied into each function).
export async function tg<T = unknown>(token: string, method: string, body: Record<string, unknown>): Promise<T> {
  const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json().catch(() => ({ ok: false, description: `HTTP ${r.status}` }));
  if (!j.ok) throw new Error(`Telegram ${method}: ${j.description}`);
  return j.result as T;
}

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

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
  if (url) rows.push([{ text: `🔗 Read${outlet ? ": " + outlet : ""}`, url }]);
  return { inline_keyboard: rows };
}
