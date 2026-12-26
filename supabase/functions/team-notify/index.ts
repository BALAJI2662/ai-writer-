// AI News Desk — Phase 4: tells the Telegram chat about team activity on the desk
// (comments, scripts sent back or resubmitted, approvals, stories assigned to someone).
// Called by the database (story_activity trigger) with ?id=<activity id> and the shared secret header.
import { createClient } from "npm:@supabase/supabase-js@2";
import { tg, esc, REGION_LABEL } from "./telegram.ts";

const supa = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

Deno.serve(async (req) => {
  const { data: ok, error } = await supa.rpc("verify_collector_secret", { s: req.headers.get("x-collector-secret") ?? "" });
  if (error || ok !== true) return json({ error: "unauthorized" }, 401);
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!id) return json({ error: "id required" }, 400);
  try {
    return json({ sent: await send(id) });
  } catch (e) {
    console.error(e);
    return json({ error: String(e) }, 500);
  }
});

type Activity = { id: number; story_id: number; member_id: string | null; kind: string; body: string | null; meta: Record<string, string | null> };

async function send(id: number): Promise<boolean> {
  const { data: a } = await supa.from("story_activity").select("id,story_id,member_id,kind,body,meta").eq("id", id).maybeSingle();
  const act = a as Activity | null;
  if (!act) return false;
  const [{ data: settings }, { data: story }, { data: members }, { data: tokenRow }] = await Promise.all([
    supa.from("alert_settings").select("telegram_chat_id,team_activity_enabled").eq("id", 1).single(),
    supa.from("stories").select("region,topic,title,title_en,language").eq("id", act.story_id).maybeSingle(),
    supa.from("team_members").select("id,name,email,role,active").order("created_at").order("id"),
    supa.rpc("get_integration_secret", { p_name: "telegram_bot_token" }),
  ]);
  const token = tokenRow as string | null;
  if (!token || !settings?.telegram_chat_id || !settings.team_activity_enabled || !story) return false;

  const byId = new Map((members ?? []).map((m) => [m.id as string, m]));
  const actor = act.member_id ? byId.get(act.member_id) : undefined;
  const name = (m?: { name: string | null; email: string }) => (m ? m.name || m.email.split("@")[0] : "Someone");

  // In a private chat, don't echo the desk's main owner (the first one) their own actions. Other owners' actions are news to them.
  const main = (members ?? []).find((m) => m.role === "owner" && m.active);
  const { data: chat } = await supa.from("telegram_chats").select("type").eq("chat_id", settings.telegram_chat_id).maybeSingle();
  if ((chat?.type ?? "private") === "private" && actor && actor.id === main?.id) return false;

  const who = esc(name(actor));
  let head: string;
  switch (act.kind) {
    case "comment": head = `💬 <b>${who}</b> commented`; break;
    case "changes": head = `✏️ <b>${who}</b> sent the script back for changes`; break;
    case "resubmit": head = `🔁 <b>${who}</b> made the changes and sent the script for approval`; break;
    case "status": head = `✅ <b>${who}</b> approved the script`; break;
    case "assign": head = `👤 <b>${who}</b> assigned this story to <b>${esc(act.meta?.to_name ?? "someone")}</b>`; break;
    default: return false;
  }
  const lines = [
    head,
    "",
    `<b>${esc(story.title)}</b>`,
    story.language !== "en" && story.title_en ? `<i>${esc(story.title_en)}</i>` : "",
    `${REGION_LABEL[story.region] ?? ""} · ${esc(story.topic)}`,
    act.body ? `\n“${esc(act.body.length > 900 ? act.body.slice(0, 900) + "…" : act.body)}”` : "",
  ].filter((x, i) => x !== "" || i === 1);
  await tg(token, "sendMessage", { chat_id: settings.telegram_chat_id, parse_mode: "HTML", text: lines.join("\n") });
  return true;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
