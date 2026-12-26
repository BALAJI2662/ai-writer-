// AI News Desk: sends the breaking alerts and the morning digest to Telegram.
// Runs every 5 minutes from pg_cron (2 minutes after collect-news), with the shared secret header, right after the database
// has merged look-alike stories and scored them (private.score_and_alert).
// ?test=1 sends one test alert. ?sync=1 waits and returns the result.
import { createClient } from "npm:@supabase/supabase-js@2";
import { tg, esc, safeUrl, storyButtons, REGION_LABEL } from "./telegram.ts";

const supa = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const MAX_ALERTS_PER_RUN = 4;
const IST_OFFSET_MIN = 330;

type Settings = {
  alerts_enabled: boolean; outlet_threshold: number; window_minutes: number; min_importance: number;
  quiet_enabled: boolean; quiet_start: string; quiet_end: string; quiet_override_importance: number;
  digest_enabled: boolean; digest_time: string; regions: string[]; telegram_chat_id: number | null;
};
type Story = {
  id: number; region: string; topic: string; title: string; summary: string | null; language: string;
  outlet_count: number; outlets: string[]; status: string; title_en: string | null;
  importance: number | null; viral: number | null; trend: number | null; breaking_until: string | null; score_reason: string | null; first_seen_at: string; last_seen_at: string;
};
const STORY_COLS = "id,region,topic,title,summary,language,outlet_count,outlets,status,title_en,importance,viral,trend,breaking_until,score_reason,first_seen_at,last_seen_at";

Deno.serve(async (req) => {
  const { data: ok, error } = await supa.rpc("verify_collector_secret", { s: req.headers.get("x-collector-secret") ?? "" });
  if (error || ok !== true) return json({ error: "unauthorized" }, 401);
  const url = new URL(req.url);
  const job = run(url.searchParams.get("test") === "1").catch(async (e) => {
    await beat([why(e)]);
    return { fatal: why(e) };
  });
  if (url.searchParams.get("sync") === "1") return json(await job);
  // @ts-ignore EdgeRuntime exists in Supabase Edge Functions
  EdgeRuntime.waitUntil(job.then((r) => console.log(JSON.stringify(r))));
  return json({ started: true }, 202);
});

/** What went wrong. The team can read it, so without web addresses: they can hold a key. */
const why = (e: unknown) => ((e as Error)?.message ?? String(e)).replace(/https?:\/\/\S+/g, "…");
/** Tells the desk's health check that alerts work, or what went wrong. */
const beat = (errors: string[]) => supa.rpc("desk_beat", { p_name: "alerts", p_problem: errors.length ? [...new Set(errors)].join("; ").slice(0, 300) : null });

async function run(test: boolean) {
  const errors: string[] = [];
  const out: Record<string, unknown> = { alerts: 0, digest: false, errors };
  const [{ data: token }, { data: settings, error }] = await Promise.all([
    supa.rpc("get_integration_secret", { p_name: "telegram_bot_token" }),
    supa.from("alert_settings").select("*").eq("id", 1).single(),
  ]);
  if (error) throw error;
  const s = settings as Settings;
  const canSend = Boolean(token && s?.telegram_chat_id);

  if (test) {
    if (!canSend) return { error: "Telegram bot token or chat is not set" };
    await sendTest(token as string, s);
    return { test: "sent" };
  }

  if (canSend && s.alerts_enabled) {
    try { out.alerts = await breakingAlerts(token as string, s, errors); } catch (e) { errors.push(why(e)); }
  }
  if (canSend && s.digest_enabled) {
    try { out.digest = await maybeDigest(token as string, s); } catch (e) { errors.push(why(e)); }
  }
  await beat(errors);
  return out;
}

// ---------- Breaking alerts ----------

function istMinutes(d = new Date()) {
  const m = (d.getUTCHours() * 60 + d.getUTCMinutes() + IST_OFFSET_MIN) % 1440;
  return m;
}
const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
function inQuiet(s: Settings) {
  if (s.quiet_enabled === false) return false;
  const now = istMinutes(), a = toMin(s.quiet_start), b = toMin(s.quiet_end);
  if (a === b) return false;
  return a < b ? now >= a && now < b : now >= a || now < b;
}

async function topArticle(storyId: number) {
  const { data } = await supa.from("articles").select("url,outlet").eq("story_id", storyId)
    .order("published_at", { ascending: true, nullsFirst: false }).limit(1);
  return data?.[0] ?? null;
}

function storyText(s: Story, head: string, recentOutlets?: number, windowMin?: number) {
  const lines = [`${head} · ${REGION_LABEL[s.region]} · ${esc(s.topic)}`, "", `<b>${esc(s.title)}</b>`];
  if (s.language !== "en" && s.title_en) lines.push(`<i>${esc(s.title_en)}</i>`);
  lines.push("");
  const outlets = s.outlets.slice(0, 6).map(esc).join(", ") + (s.outlets.length > 6 ? "…" : "");
  lines.push(recentOutlets && windowMin
    ? `📰 ${recentOutlets} distinct reports in the last ${windowMin >= 60 ? windowMin / 60 + " h" : windowMin + " min"} · All outlets: ${outlets}`
    : `📰 ${s.outlet_count} outlet${s.outlet_count === 1 ? "" : "s"}: ${outlets}`);
  if (s.importance !== null) lines.push(`⭐ Importance ${s.importance}/10 · ↗ Trend ${s.trend ?? 0}/10 · Viral potential ${s.viral}/10`);
  if (s.score_reason) lines.push(esc(s.score_reason));
  return lines.join("\n");
}

async function breakingAlerts(token: string, s: Settings, errors: string[]): Promise<number> {
  const { data: cands, error } = await supa.rpc("breaking_candidates", {
    p_window: s.window_minutes, p_threshold: s.outlet_threshold, p_min_importance: s.min_importance, p_regions: s.regions,
  });
  if (error) throw error;
  const list = (cands ?? []) as { id: number; recent_outlets: number }[];
  if (!list.length) return 0;
  const { data: rows, error: failed } = await supa.from("stories").select(STORY_COLS).in("id", list.map((c) => c.id));
  if (failed) throw failed;
  const byId = new Map(((rows ?? []) as Story[]).map((r) => [r.id, r]));
  const quiet = inQuiet(s);
  let sent = 0;
  for (const c of list) {
    if (sent >= MAX_ALERTS_PER_RUN) break;
    const st = byId.get(c.id);
    if (!st?.breaking_until || Date.parse(st.breaking_until) <= Date.now()) continue;
    if (quiet && (st.importance ?? 0) < s.quiet_override_importance) continue;
    // Claim the story first so two runs never alert twice.
    const { data: claimed } = await supa.from("stories").update({ alerted_at: new Date().toISOString() })
      .eq("id", st.id).gt("breaking_until", new Date().toISOString()).is("alerted_at", null).select("id");
    if (!claimed?.length) continue;
    const art = await topArticle(st.id);
    let msg: { message_id: number };
    try {
      msg = await tg<{ message_id: number }>(token, "sendMessage", {
        chat_id: s.telegram_chat_id, parse_mode: "HTML", link_preview_options: { is_disabled: true },
        text: storyText(st, "🔴 <b>BREAKING</b>", c.recent_outlets, s.window_minutes),
        reply_markup: storyButtons(st.id, art?.url ?? null, art?.outlet ?? null),
      });
    } catch (e) {
      await supa.from("stories").update({ alerted_at: null }).eq("id", st.id); // try again next run
      errors.push(why(e));
      continue; // one story Telegram refuses must not hold up the others
    }
    await supa.from("alerts").insert({ story_id: st.id, kind: "breaking", chat_id: s.telegram_chat_id, message_id: msg.message_id, title: st.title });
    sent++;
  }
  return sent;
}

async function sendTest(token: string, s: Settings) {
  const since = new Date(Date.now() - 6 * 3600e3).toISOString();
  const { data } = await supa.from("stories").select(STORY_COLS).gte("last_seen_at", since)
    .not("status", "in", "(ignored,used)").order("outlet_count", { ascending: false })
    .order("importance", { ascending: false, nullsFirst: false }).limit(1);
  const st = (data as Story[] | null)?.[0];
  if (!st) {
    await tg(token, "sendMessage", { chat_id: s.telegram_chat_id, text: "🧪 Test from AI News Desk: no stories in the last 6 hours yet." });
    return;
  }
  const art = await topArticle(st.id);
  const msg = await tg<{ message_id: number }>(token, "sendMessage", {
    chat_id: s.telegram_chat_id, parse_mode: "HTML", link_preview_options: { is_disabled: true },
    text: storyText(st, "🧪 <b>TEST ALERT</b>"),
    reply_markup: storyButtons(st.id, art?.url ?? null, art?.outlet ?? null),
  });
  await supa.from("alerts").insert({ story_id: st.id, kind: "test", chat_id: s.telegram_chat_id, message_id: msg.message_id, title: st.title });
}

// ---------- Morning digest ----------

async function maybeDigest(token: string, s: Settings): Promise<boolean> {
  const now = new Date();
  const nowIst = istMinutes(now), at = toMin(s.digest_time);
  if (nowIst < at || nowIst > at + 180) return false; // send in the 3 hours after the chosen time
  // Start of the digest window today, as a UTC instant.
  const istDate = new Date(now.getTime() + IST_OFFSET_MIN * 60e3);
  const dayStartUtc = Date.UTC(istDate.getUTCFullYear(), istDate.getUTCMonth(), istDate.getUTCDate()) - IST_OFFSET_MIN * 60e3;
  const windowStart = new Date(dayStartUtc + at * 60e3).toISOString();
  const { count, error: unknown } = await supa.from("alerts").select("id", { count: "exact", head: true }).eq("kind", "digest").gte("sent_at", windowStart);
  if (unknown) throw unknown; // can't tell: don't risk sending it twice
  if ((count ?? 0) > 0) return false;
  // Claim today's digest before sending.
  const { data: claim, error } = await supa.from("alerts").insert({ kind: "digest", chat_id: s.telegram_chat_id, title: "Morning digest" }).select("id").single();
  if (error) throw error;

  try {
    const text = await digestText(s, now, istDate);
    if (!text) { await supa.from("alerts").delete().eq("id", claim.id); return false; } // no news yet: look again next run
    const msg = await tg<{ message_id: number }>(token, "sendMessage", {
      chat_id: s.telegram_chat_id, parse_mode: "HTML", link_preview_options: { is_disabled: true }, text,
    });
    await supa.from("alerts").update({ message_id: msg.message_id }).eq("id", claim.id);
    return true;
  } catch (e) {
    await supa.from("alerts").delete().eq("id", claim.id); // try again next run
    throw e;
  }
}

async function digestText(s: Settings, now: Date, istDate: Date): Promise<string | null> {
  const since = new Date(now.getTime() - 24 * 3600e3).toISOString();
  const parts: string[] = [`☀️ <b>Morning digest</b> · ${istDate.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}`];
  for (const region of s.regions) {
    const { data, error } = await supa.from("stories").select(STORY_COLS).eq("region", region).gte("last_seen_at", since).gt("article_count", 0)
      .not("status", "in", "(ignored,used)").order("news_score", { ascending: false, nullsFirst: false })
      .order("outlet_count", { ascending: false }).limit(150);
    if (error) throw error;
    const top = ((data ?? []) as Story[])
      .filter((x) => (x.importance ?? 5) > 2)
      .map((x) => ({ x, score: (x.importance ?? 4) * 2 + (x.viral ?? 4) + Math.min(x.outlet_count, 10) }))
      .sort((a, b) => b.score - a.score).slice(0, 5).map((t) => t.x);
    if (!top.length) continue;
    const { data: arts } = await supa.from("articles").select("story_id,url").in("story_id", top.map((t) => t.id))
      .order("published_at", { ascending: true, nullsFirst: false });
    const link = new Map<number, string>();
    for (const a of arts ?? []) if (!link.has(a.story_id)) link.set(a.story_id, a.url);
    parts.push("", `<b>${REGION_LABEL[region]}</b>`);
    top.forEach((t, i) => {
      const title = esc(t.title.length > 110 ? t.title.slice(0, 107) + "…" : t.title);
      const u = safeUrl(link.get(t.id));
      const meta = `${t.outlet_count} outlet${t.outlet_count === 1 ? "" : "s"}${t.importance !== null ? ` · ⭐${t.importance} ↗${t.trend ?? 0} 🔥${t.viral}` : ""}`;
      // Stay under Telegram's 4096-character limit: drop the link (long Google News URLs) before dropping the line.
      const used = parts.join("\n").length;
      const withLink = `${i + 1}. ${u ? `<a href="${esc(u)}">${title}</a>` : title} <i>(${meta})</i>`;
      const plain = `${i + 1}. ${title} <i>(${meta})</i>`;
      if (used + withLink.length < 3900) parts.push(withLink);
      else if (used + plain.length < 3900) parts.push(plain);
    });
  }
  return parts.length > 1 ? parts.join("\n") : null;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
