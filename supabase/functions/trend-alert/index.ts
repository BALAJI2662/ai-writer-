// AI News Desk: sends one trending or viral alert to Telegram. The database (private.trend_alerts) picks and claims the story,
// then calls this with ?id=<alert id> and the shared secret header.
import { createClient } from "npm:@supabase/supabase-js@2";
import { tg, esc, storyButtons, REGION_LABEL } from "./telegram.ts";

const supa = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  const { data: ok, error } = await supa.rpc("verify_collector_secret", { s: req.headers.get("x-collector-secret") ?? "" });
  if (error || ok !== true) return json({ error: "unauthorized" }, 401);
  const id = Number(new URL(req.url).searchParams.get("id"));
  if (!id) return json({ error: "id required" }, 400);
  try {
    const { data: a } = await supa.from("alerts").select("story_id,chat_id,message_id").eq("id", id).eq("kind", "trending").maybeSingle();
    if (!a?.chat_id || a.message_id) return json({ sent: false });
    const [{ data: token }, { data: s }, { data: arts }] = await Promise.all([
      supa.rpc("get_integration_secret", { p_name: "telegram_bot_token" }),
      supa.from("stories").select("id,region,topic,title,title_en,language,outlets,outlet_count,importance,viral,trend").eq("id", a.story_id).single(),
      supa.from("articles").select("url,outlet").eq("story_id", a.story_id).order("published_at", { ascending: true, nullsFirst: false }).limit(1),
    ]);
    if (!token || !s) return json({ sent: false });
    const outlets = (s.outlets as string[]).slice(0, 6).map(esc).join(", ") + (s.outlets.length > 6 ? "…" : "");
    const head = (s.viral ?? 0) >= 7 ? "🔥 <b>VIRAL</b>" : "📈 <b>TRENDING</b>";
    const lines = [`${head} · ${REGION_LABEL[s.region]} · ${esc(s.topic)}`, "", `<b>${esc(s.title)}</b>`];
    if (s.language !== "en" && s.title_en) lines.push(`<i>${esc(s.title_en)}</i>`);
    lines.push("", `📰 ${s.outlet_count} outlets: ${outlets}`);
    if (s.importance !== null) lines.push(`⭐ Importance ${s.importance}/10 · 🔥 Viral potential ${s.viral}/10`);
    const msg = await tg<{ message_id: number }>(token as string, "sendMessage", {
      chat_id: a.chat_id, parse_mode: "HTML", link_preview_options: { is_disabled: true }, text: lines.join("\n"),
      reply_markup: storyButtons(s.id, arts?.[0]?.url ?? null, arts?.[0]?.outlet ?? null),
    });
    // Telegram has it. Until its number is saved, the database has the same alert sent again, so a busy moment gets a few more tries.
    const save = async (tries = 5): Promise<void> => {
      const { error } = await supa.from("alerts").update({ message_id: msg.message_id }).eq("id", id);
      if (!error) return;
      if (tries === 1) return console.error("Alert sent, but its number couldn't be saved:", error.message);
      await new Promise((done) => setTimeout(done, 5000));
      return save(tries - 1);
    };
    // @ts-ignore EdgeRuntime exists in Supabase Edge Functions
    EdgeRuntime.waitUntil(save());
    return json({ sent: true });
  } catch (e) {
    console.error(String(e));
    return json({ error: String(e) }, 500);
  }
});
