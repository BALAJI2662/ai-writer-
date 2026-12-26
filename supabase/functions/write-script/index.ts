// Source collection and final Telegram notification only. The local desk runs Codex.
import { createClient } from "npm:@supabase/supabase-js@2";
import { tg, esc, REGION_LABEL } from "./telegram.ts";

const supa = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

type Script = {
  id: number; story_id: number; request_id: number | null; format: "long" | "short"; language: "te" | "en";
  stage: string; body: string; attempts: number;
};
type Story = {
  id: number; region: string; topic: string; title: string; title_en: string | null; summary: string | null;
  language: string; outlet_count: number; status: string;
};
type Source = { n: number; outlet: string; url: string; title: string; published_at: string | null; text: string; full: boolean };
type Done = { id: number; version: number; format: string; language: string; stage: string; fact_check: { claims?: { verdict: string }[] } | null };

Deno.serve(async (req) => {
  const secret = req.headers.get("x-collector-secret") ?? "";
  const { data: ok, error } = await supa.rpc("verify_collector_secret", { s: secret });
  if (error || ok !== true) return json({ error: "unauthorized" }, 401);
  const url = new URL(req.url);
  const id = Number(url.searchParams.get("id"));
  if (!id) return json({ error: "id required" }, 400);
  const job = (async () => {
    const { data: sc } = await supa.from("scripts").select("id,story_id,request_id,format,language,stage,body,attempts").eq("id",id).maybeSingle();
    if (!sc) return;
    if (url.searchParams.get("done") === "1") {
      if (["ready","failed"].includes(sc.stage) && String(sc.request_id) === url.searchParams.get("request"))
        await finish(sc as Script);
      return;
    }
    if (["queued","checking","writing"].includes(sc.stage)) await research({id:sc.story_id}, await depth(sc.story_id));
  })().catch(e => console.error("Research or notification failed for", id, String(e).slice(0,150)));
  // @ts-ignore Provided by Supabase.
  EdgeRuntime.waitUntil(job);
  return json({ started:true },202);
});

// ---------- research: read the articles ----------

// How much to read: a script of more than 8 minutes needs more reports, and more of each.
type Depth = { reports: number; size: number };
async function depth(story: number): Promise<Depth> {
  const { data } = await supa.from("scripts").select("target_seconds").eq("story_id", story).in("stage", ["queued", "writing", "checking"]);
  return (data ?? []).some((s) => (s.target_seconds ?? 0) > 480) ? { reports: 12, size: 8000 } : { reports: 8, size: 4000 };
}

async function research(story: Pick<Story,'id'>, { reports, size }: Depth): Promise<Source[]> {
  const { data: cached } = await supa.from("story_research").select("sources,created_at").eq("story_id", story.id).maybeSingle();
  if (cached && Date.now() - new Date(cached.created_at).getTime() < 2 * 60e3) return cached.sources as Source[];

  const { data: arts } = await supa.from("articles").select("outlet,url,title,summary,published_at")
    .eq("story_id", story.id).order("published_at", { ascending: false, nullsFirst: false }).limit(200);
  const list = (arts ?? []) as { outlet: string; url: string; title: string; summary: string | null; published_at: string | null }[];
  // One report of each outlet first, then further reports of the same outlets. Google News links can't be opened: headline only.
  const seen = new Set<string>();
  const oneEach = (some: typeof list) => some.filter((a) => (seen.has(a.outlet) ? false : (seen.add(a.outlet), true)));
  const direct = list.filter((a) => !isGoogle(a.url)), first = oneEach(direct);
  const readable = [...first, ...direct.filter((a) => !first.includes(a))];
  const read = (some: typeof list) => Promise.all(some.map(async (a) => ({ ...a, body: await articleText(a.url, size) })));
  const full = (a: { body: string }) => a.body.length > 300;
  let found = await read(readable.slice(0, reports));
  // Some websites refuse: when too few reports could be read, try the next ones.
  if (found.filter(full).length < reports * 0.75) found = [...found, ...await read(readable.slice(reports, reports + 8))];
  found = [...found.filter(full), ...found.filter((a) => !full(a)), ...oneEach(list).map((a) => ({ ...a, body: "" }))].slice(0, reports);
  const sources: Source[] = found.map((a, i) => ({
    n: i + 1, outlet: a.outlet, url: a.url, title: a.title, published_at: a.published_at, full: full(a),
    text: full(a) ? a.body : clean(`${a.title}. ${a.summary ?? ""}`).slice(0, 600),
  }));
  await supa.from("story_research").upsert({ story_id: story.id, sources, created_at: new Date().toISOString() });
  return sources;
}

const isGoogle = (u: string) => /^https:\/\/news\.google\.com\//.test(u);

async function articleText(url: string, size: number): Promise<string> {
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(9000) });
    if (!r.ok || !(r.headers.get("content-type") ?? "").includes("html")) return "";
    const html = (await r.text()).slice(0, 1_500_000);
    // 1. articleBody from the page's structured data
    for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        const body = findBody(JSON.parse(m[1].trim()));
        if (body && body.length > 300) return clean(body.slice(0, size));
      } catch { /* ignore bad JSON */ }
    }
    // 2. paragraphs
    const paras = [...html.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, "").matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
      .map((m) => clean(m[1].replace(/<[^>]+>/g, " ")))
      .filter((p) => p.length > 50 && !/cookie|subscribe|newsletter|all rights reserved|follow us/i.test(p));
    return clean(paras.join("\n").slice(0, size));
  } catch {
    return "";
  }
}

function findBody(x: unknown): string | null {
  if (!x || typeof x !== "object") return null;
  if (Array.isArray(x)) { for (const y of x) { const b = findBody(y); if (b) return b; } return null; }
  const o = x as Record<string, unknown>;
  if (typeof o.articleBody === "string") return o.articleBody;
  for (const k of ["@graph", "mainEntity"]) { const b = findBody(o[k]); if (b) return b; }
  return null;
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…" };
function clean(s: string) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") { const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n <= 0x10ffff ? String.fromCodePoint(n) : " "; }
    return ENT[e.toLowerCase()] ?? m;
  }).replace(/<[^>]+>/g, " ")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "") // the database refuses these
    .replace(/[ \t\u00a0]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}

async function finish(script: Script) {
  // Story status: Script ready once every script of the story is done.
  const { data: all } = await supa.from("scripts").select("stage").eq("story_id", script.story_id);
  const stages = (all ?? []).map((x) => x.stage as string);
  if (!stages.some((x) => ["queued", "writing", "checking"].includes(x))) {
    const ready = stages.includes("ready");
    await supa.from("stories").update({ status: ready ? "script_ready" : "shortlisted" })
      .eq("id", script.story_id).eq("status", "scripting");
  }
  // One Telegram message per "Write script" request, when all its scripts are done.
  if (!script.request_id) return;
  const { data: mine } = await supa.from("scripts").select("id,version,format,language,stage,fact_check").eq("request_id", script.request_id);
  const rows = (mine ?? []) as Done[];
  if (!rows.length || rows.some((x) => ["queued", "writing", "checking"].includes(x.stage))) return;
  const { data: claim } = await supa.from("script_requests").update({ notified_at: new Date().toISOString() })
    .eq("id", script.request_id).is("notified_at", null).select("id");
  if (!claim?.length) return;
  await notify(script.story_id, rows);
}

async function notify(storyId: number, rows: Done[]) {
  const ok = rows.filter((r) => r.stage === "ready"), rest = rows.filter((r) => r.stage !== "ready");
  const [token, { data: settings }, { data: story }, { data: saved }] = await Promise.all([
    secretValue("telegram_bot_token"),
    supa.from("alert_settings").select("telegram_chat_id").eq("id", 1).single(),
    supa.from("stories").select("region,topic,title,title_en,language").eq("id", storyId).single(),
    supa.from("script_versions").select("script_id,version").in("script_id", rest.map((r) => r.id)).neq("kind", "edit"),
  ]);
  if (!token || !settings?.telegram_chat_id || !story) return;
  // A text whose check failed is saved with the number of its request. Without one, nothing was written.
  const drafts = rest.filter((r) => saved?.some((v) => v.script_id === r.id && v.version === r.version));
  const failed = rest.filter((r) => !drafts.includes(r));
  const claims = ok.flatMap((r) => r.fact_check?.claims ?? []);
  const confirmed = claims.filter((c) => c.verdict === "confirmed").length;
  const label = (r: { format: string; language: string }) => `${r.format === "long" ? "Long" : "Short"} · ${r.language === "te" ? "Telugu" : "English"}`;
  const lines = [
    ok.length ? `📝 <b>Script ready</b> · ${REGION_LABEL[story.region]} · ${esc(story.topic)}`
      : drafts.length ? `📝 <b>Draft saved, not checked</b> · ${REGION_LABEL[story.region]} · ${esc(story.topic)}` : `⚠️ <b>Script failed</b> · ${REGION_LABEL[story.region]}`,
    "",
    `<b>${esc(story.title)}</b>`,
    story.language !== "en" && story.title_en ? `<i>${esc(story.title_en)}</i>` : "",
    "",
    ok.length ? `✍️ ${ok.map(label).join(", ")}` : "",
    drafts.length ? `⚠️ Draft saved, but its facts aren't checked yet: ${drafts.map(label).join(", ")}` : "",
    failed.length ? `❌ Failed: ${failed.map(label).join(", ")}` : "",
    claims.length ? `🔎 Fact-check: ${confirmed} of ${claims.length} claims confirmed${claims.length > confirmed ? ` · ⚠ ${claims.length - confirmed} to check` : ""}` : "",
    "",
    ok.length || drafts.length ? "Open <b>Scripts</b> on the desk to review it." : "Try again from the desk.",
  ].filter((x, i, a) => x !== "" || (a[i - 1] !== "" && i > 0));
  await tg(token, "sendMessage", { chat_id: settings.telegram_chat_id, parse_mode: "HTML", text: lines.join("\n").trim() }).catch((e) => console.error(e));
}

// ---------- helpers ----------

async function secretValue(name: string): Promise<string | null> {
  const { data } = await supa.rpc("get_integration_secret", { p_name: name });
  return (data as string | null) ?? null;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
