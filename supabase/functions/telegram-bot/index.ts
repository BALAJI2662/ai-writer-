// AI News Desk — Telegram webhook: handles the Shortlist / Write script / Ignore buttons and records chats that talk to the bot.
// Telegram calls this URL directly; it proves itself with the X-Telegram-Bot-Api-Secret-Token header,
// which we derive from the bot token (see telegram.ts webhookSecret).
import { createClient } from "npm:@supabase/supabase-js@2";
import { tg, webhookSecret } from "./telegram.ts";

const supa = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

type Chat = { id: number; type: string; title?: string; first_name?: string; last_name?: string; username?: string };
type User = { id: number; first_name?: string; last_name?: string; username?: string };

let cachedToken: string | null = null;
async function botToken() {
  if (!cachedToken) {
    const { data } = await supa.rpc("get_integration_secret", { p_name: "telegram_bot_token" });
    cachedToken = (data as string | null) ?? null;
  }
  return cachedToken;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("ok");
  const token = await botToken();
  if (!token) return new Response("not configured", { status: 503 });
  const given = req.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (given !== await webhookSecret(token)) return new Response("unauthorized", { status: 401 });

  const update = await req.json().catch(() => null);
  if (!update) return new Response("ok");
  try {
    if (update.callback_query) await onButton(token, update.callback_query);
    const msg = update.message ?? update.channel_post;
    const member = update.my_chat_member;
    const chat: Chat | undefined = msg?.chat ?? member?.chat;
    if (chat) await rememberChat(chat);
    if (msg?.text && /^\/(start|id)\b/.test(msg.text)) await onStart(token, msg.chat);
  } catch (e) {
    console.error(String(e));
  }
  return new Response("ok"); // Always 200, or Telegram keeps retrying.
});

async function rememberChat(c: Chat) {
  const title = c.title || [c.first_name, c.last_name].filter(Boolean).join(" ") || c.username || "";
  await supa.from("telegram_chats").upsert({ chat_id: c.id, type: c.type, title, last_seen_at: new Date().toISOString() });
}

async function onStart(token: string, chat: Chat) {
  const { data: s } = await supa.from("alert_settings").select("telegram_chat_id").eq("id", 1).single();
  const connected = s?.telegram_chat_id === chat.id;
  await tg(token, "sendMessage", {
    chat_id: chat.id,
    text: connected
      ? "✅ This chat is connected to AI News Desk. Breaking alerts and the morning digest arrive here."
      : `👋 Hi! This chat isn't receiving AI News Desk alerts yet.\nThe desk owner can choose it on the Telegram page (chat ID ${chat.id}).`,
  });
}

const who = (u: User) => [u.first_name, u.last_name].filter(Boolean).join(" ") || (u.username ? "@" + u.username : "someone");

async function onButton(token: string, q: { id: string; data?: string; from: User; message?: { chat: Chat; message_id: number; reply_markup?: { inline_keyboard: { text: string; url?: string }[][] } } }) {
  const answer = (text: string) => tg(token, "answerCallbackQuery", { callback_query_id: q.id, text, show_alert: false });
  const m = /^(sl|ig|ws):(\d+)$/.exec(q.data ?? "");
  if (!m || !q.message) return answer(q.data === "noop" ? "Already handled." : "This button no longer works.");

  // Only the chat the desk sends alerts to may act on stories.
  const { data: s, error: down } = await supa.from("alert_settings").select("telegram_chat_id").eq("id", 1).single();
  if (down) return answer("The desk can't be reached right now. Try again in a minute.");
  if (s?.telegram_chat_id !== q.message.chat.id) return answer("This chat isn't connected to the desk.");

  // The story may have been joined with another one since this alert went out. Its alert then points to that one.
  const { data: alert } = await supa.from("alerts").select("story_id").eq("chat_id", q.message.chat.id).eq("message_id", q.message.message_id).limit(1).maybeSingle();
  const storyId = Number(alert?.story_id ?? m[2]);
  const { data: story, error: failed } = await supa.from("stories").select("id,status").eq("id", storyId).maybeSingle();
  if (failed) return answer("The desk can't be reached right now. Try again in a minute.");
  if (!story) return answer("That story is no longer on the desk.");

  const by = who(q.from);
  let label: string;
  let action: string = m[1] === "sl" ? "shortlisted" : "ignored";
  if (m[1] === "ws") {
    action = "script";
    const { data: cfg } = await supa.from("alert_settings").select("tg_script_formats,tg_script_languages").eq("id", 1).single();
    const formats: string[] = cfg?.tg_script_formats ?? ["long", "short"];
    const languages: string[] = cfg?.tg_script_languages ?? ["te"];
    const { error } = await supa.rpc("request_scripts", { p_story: storyId, p_formats: formats, p_languages: languages, p_via: "telegram", p_actor_name: by });
    if (error) return answer(error.message.replace(/^.*?: /, "").slice(0, 180));
    const what = [formats.map((f) => (f === "long" ? "Long" : "Short")).join(" + "), languages.map((l) => (l === "te" ? "Telugu" : "English")).join(" + ")].join(" · ");
    label = `✍️ Writing script (${what}) · ${by}`;
  } else {
    const { data: r, error } = await supa.rpc("telegram_story_action", { p_story: storyId, p_action: m[1] === "sl" ? "shortlist" : "ignore", p_by: by });
    if (error) return answer("Something went wrong. Try again from the desk.");
    const res = String(r);
    if (res.startsWith("locked:")) return answer(`🔒 Assigned to ${res.slice(7)} on the desk.`);
    if (res === "gone") return answer("That story is no longer on the desk.");
    if (res === "ok") label = m[1] === "sl" ? `✅ Shortlisted by ${by}` : `🚫 Ignored by ${by}`;
    else label = `Already ${res.slice(8).replace("_", " ")}`;
  }

  await supa.from("alerts").update({ action, action_by: by, action_at: new Date().toISOString() })
    .eq("chat_id", q.message.chat.id).eq("message_id", q.message.message_id);

  // Replace the buttons with the result; keep the "Read" link.
  const linkRows = (q.message.reply_markup?.inline_keyboard ?? []).filter((row) => row.some((b) => b.url));
  await tg(token, "editMessageReplyMarkup", {
    chat_id: q.message.chat.id, message_id: q.message.message_id,
    reply_markup: { inline_keyboard: [[{ text: label, callback_data: "noop" }], ...linkRows] },
  }).catch(() => {});
  await answer(label);
}
