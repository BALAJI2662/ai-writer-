// AI News Desk — Phase 1 collector.
// Fetches due sources (RSS, Google News, official feeds, GDELT), removes duplicates,
// tags region + topic, groups articles about the same event into stories.
// Triggered by pg_cron every 5 minutes with a secret header (see migration phase1_collector).
import { createClient } from "npm:@supabase/supabase-js@2";
import { detectRegion, detectTopic, detectLanguage, type Region } from "./tagging.ts";
import { parseFeed, type FeedItem } from "./parse.ts";
import { titleTokens, matchScore } from "./grouping.ts";

const supa = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 NewsDeskBot/1.0";
const MAX_SOURCES_PER_RUN = 20;
const MAX_AGE_HOURS = 48;
const FETCH_TIMEOUT_MS = 15000;

type Source = {
  id: number; name: string; outlet: string; feed_url: string; type: string;
  default_region: Region; language: string; topic_hint: string | null;
};

type Recent = { id: number; story_id: number; region: Region; outlet: string; tokens: string[]; key2: string };

Deno.serve(async (req) => {
  const secret = req.headers.get("x-collector-secret") ?? "";
  const { data: ok, error } = await supa.rpc("verify_collector_secret", { s: secret });
  if (error || ok !== true) return json({ error: "unauthorized" }, 401);

  const url = new URL(req.url);
  const opts = {
    force: url.searchParams.get("force") === "1",
    sourceId: url.searchParams.get("source") ? Number(url.searchParams.get("source")) : null,
  };
  const job = run(opts).catch((e) => ({ fatal: String(e) }));
  if (url.searchParams.get("sync") === "1") return json(await job);
  // @ts-ignore EdgeRuntime is provided by Supabase
  EdgeRuntime.waitUntil(job);
  return json({ accepted: true }, 202);
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export function urlKey(raw: string): string {
  try {
    const u = new URL(raw.trim());
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|ref$|ref_|cmp|from$|ito$|_gl$)/i.test(k)) u.searchParams.delete(k);
    }
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const path = u.pathname.replace(/\/+$/, "");
    const qs = u.searchParams.toString();
    return `${host}${path}${qs ? "?" + qs : ""}`;
  } catch {
    return raw.trim().toLowerCase();
  }
}

async function fetchSource(s: Source): Promise<{ items: FeedItem[]; status: string }> {
  try {
    const r = await fetch(s.feed_url, {
      headers: { "User-Agent": UA, Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, application/json, */*" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: "follow",
    });
    if (!r.ok) return { items: [], status: `HTTP ${r.status}` };
    const text = await r.text();
    const items = parseFeed(text, s.type === "gdelt" ? "gdelt" : "xml");
    return { items, status: items.length ? "ok" : "no items found" };
  } catch (e) {
    return { items: [], status: e instanceof Error ? e.name === "TimeoutError" ? "timeout" : e.message.slice(0, 120) : "error" };
  }
}

async function pool<T, R>(list: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) { const k = i++; out[k] = await fn(list[k]); }
  }));
  return out;
}

async function loadRecent(): Promise<Recent[]> {
  const since = new Date(Date.now() - MAX_AGE_HOURS * 3600e3).toISOString();
  const rows: Recent[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supa.from("articles")
      .select("id, story_id, region, outlet, title")
      .gte("fetched_at", since).order("id", { ascending: false }).range(from, from + 999);
    if (error) throw error;
    for (const a of data ?? []) {
      const tokens = titleTokens(a.title);
      rows.push({ id: a.id, story_id: a.story_id, region: a.region, outlet: a.outlet, tokens, key2: a.outlet + "|" + tokens.join(" ") });
    }
    if (!data || data.length < 1000 || rows.length >= 8000) break;
  }
  return rows;
}

async function run(opts: { force: boolean; sourceId: number | null }) {
  const { data: runRow } = await supa.from("fetch_runs").insert({}).select("id").single();
  const errors: { source: string; status: string }[] = [];

  // 1. Which sources are due?
  let q = supa.from("sources").select("id,name,outlet,feed_url,type,default_region,language,topic_hint,fetch_every_min,last_fetched_at").eq("enabled", true);
  if (opts.sourceId) q = q.eq("id", opts.sourceId);
  const { data: all, error: srcErr } = await q.order("last_fetched_at", { ascending: true, nullsFirst: true });
  if (srcErr) throw srcErr;
  const now = Date.now();
  const due = (all ?? []).filter((s) =>
    opts.force || opts.sourceId || !s.last_fetched_at ||
    now - new Date(s.last_fetched_at).getTime() >= (s.fetch_every_min - 1) * 60e3
  ).slice(0, MAX_SOURCES_PER_RUN) as (Source & { fetch_every_min: number })[];

  // 2. Fetch them (6 at a time)
  const results = await pool(due, 6, async (s) => ({ s, ...(await fetchSource(s)) }));
  const fetchedAt = new Date().toISOString();
  await Promise.all(results.map(({ s, items, status }) => {
    if (status !== "ok") errors.push({ source: s.name, status });
    return supa.from("sources").update({
      last_fetched_at: fetchedAt, last_status: status, last_item_count: items.length,
      ...(status === "ok" ? { last_ok_at: fetchedAt } : {}),
    }).eq("id", s.id);
  }));

  // 3. Build candidate articles
  const cutoff = now - MAX_AGE_HOURS * 3600e3;
  type Cand = {
    source_id: number; outlet: string; url: string; url_key: string; title: string; summary: string | null;
    language: string; region: Region; topic: string; image_url: string | null; published_at: string | null;
    tokens: string[]; key2: string;
  };
  const seenKeys = new Set<string>();
  let cands: Cand[] = [];
  for (const { s, items } of results) {
    for (const it of items) {
      if (!it.title || !it.link) continue;
      const pub = it.published ? new Date(it.published) : null;
      const pubOk = pub && !isNaN(pub.getTime()) ? pub : null;
      if (pubOk && pubOk.getTime() < cutoff) continue;
      let title = it.title;
      const outlet = (it.outlet || s.outlet).trim();
      if (it.outlet && title.endsWith(" - " + it.outlet)) title = title.slice(0, -(it.outlet.length + 3));
      const lang = detectLanguage(title, s.language);
      if (lang === "hi") continue; // desk works in Telugu + English
      const key = urlKey(it.link);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const text = `${title} ${it.summary ?? ""}`;
      const tokens = titleTokens(title);
      cands.push({
        source_id: s.id, outlet, url: it.link, url_key: key, title, summary: it.summary?.slice(0, 500) ?? null,
        language: lang, region: detectRegion(text, s.default_region), topic: detectTopic(text, it.link, it.categories, s.topic_hint),
        image_url: it.image ?? null,
        published_at: pubOk ? new Date(Math.min(pubOk.getTime(), now)).toISOString() : null,
        tokens, key2: outlet + "|" + tokens.join(" "),
      });
    }
  }

  // 4. Drop ones we already have (same link)
  const existing = new Set<string>();
  for (let i = 0; i < cands.length; i += 200) {
    const keys = cands.slice(i, i + 200).map((c) => c.url_key);
    const { data } = await supa.from("articles").select("url_key").in("url_key", keys);
    for (const r of data ?? []) existing.add(r.url_key);
  }
  cands = cands.filter((c) => !existing.has(c.url_key));

  // 5. Group into stories
  const recent = cands.length ? await loadRecent() : [];
  const recentKey2 = new Set(recent.map((r) => r.key2));
  const index = new Map<string, number[]>(); // token -> indices into pool
  type PoolItem = { region: Region; tokens: string[]; story: number | string };
  const poolItems: PoolItem[] = [];
  const addToIndex = (p: PoolItem) => {
    const idx = poolItems.push(p) - 1;
    for (const t of p.tokens) { const l = index.get(t); if (l) l.push(idx); else index.set(t, [idx]); }
  };
  for (const r of recent) addToIndex({ region: r.region, tokens: r.tokens, story: r.story_id });

  const newStories: { tempId: string; row: Record<string, unknown> }[] = [];
  const toInsert: (Omit<Cand, "tokens" | "key2"> & { story: number | string })[] = [];
  for (const c of cands) {
    if (recentKey2.has(c.key2)) continue; // same outlet, same headline again
    recentKey2.add(c.key2);
    let best: number | string | null = null, bestScore = 0;
    if (c.tokens.length >= 2) {
      const hits = new Map<number, number>();
      for (const t of c.tokens) for (const i of index.get(t) ?? []) hits.set(i, (hits.get(i) ?? 0) + 1);
      for (const [i, shared] of hits) {
        const p = poolItems[i];
        if (p.region !== c.region) continue;
        const sc = matchScore(shared, c.tokens.length, p.tokens.length);
        if (sc > bestScore) { bestScore = sc; best = p.story; }
      }
    }
    let story = best;
    if (story === null) {
      const tempId = "new" + newStories.length;
      newStories.push({ tempId, row: {
        region: c.region, topic: c.topic, title: c.title, summary: c.summary, language: c.language,
        image_url: c.image_url, first_seen_at: c.published_at ?? fetchedAt, last_seen_at: fetchedAt,
      } });
      story = tempId;
    }
    addToIndex({ region: c.region, tokens: c.tokens, story });
    const { tokens: _t, key2: _k, ...rest } = c;
    toInsert.push({ ...rest, story });
  }

  // 6. Save new stories, then articles
  const idMap = new Map<string, number>();
  for (let i = 0; i < newStories.length; i += 300) {
    const chunk = newStories.slice(i, i + 300);
    const { data, error } = await supa.from("stories").insert(chunk.map((n) => n.row)).select("id");
    if (error) throw error;
    data!.forEach((row, k) => idMap.set(chunk[k].tempId, row.id));
  }
  const touched = new Set<number>();
  let inserted = 0;
  for (let i = 0; i < toInsert.length; i += 300) {
    const rows = toInsert.slice(i, i + 300).map(({ story, ...a }) => {
      const sid = typeof story === "number" ? story : idMap.get(story)!;
      touched.add(sid);
      return { ...a, story_id: sid };
    });
    const { data, error } = await supa.from("articles").upsert(rows, { onConflict: "url_key", ignoreDuplicates: true }).select("id");
    if (error) { errors.push({ source: "save", status: error.message }); continue; }
    inserted += data?.length ?? 0;
  }
  const ids = [...touched];
  for (let i = 0; i < ids.length; i += 500) {
    await supa.rpc("refresh_story_stats", { p_ids: ids.slice(i, i + 500) });
  }

  const summary = {
    sources_checked: due.length, articles_new: inserted, stories_new: newStories.length, errors,
  };
  if (runRow) await supa.from("fetch_runs").update({ ...summary, finished_at: new Date().toISOString() }).eq("id", runRow.id);
  return summary;
}
