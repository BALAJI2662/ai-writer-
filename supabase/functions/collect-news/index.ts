// AI News Desk — Phase 1 collector.
// Fetches due sources (RSS, Google News, official feeds, GDELT), removes duplicates,
// tags region + topic, groups articles about the same event into stories.
// Triggered by pg_cron every 5 minutes with a secret header (see migration phase1_collector).
import { createClient } from "npm:@supabase/supabase-js@2";
import { detectRegion, detectTopic, detectLanguage, type Region } from "./tagging.ts";
import { parseFeed, tidy, type FeedItem } from "./parse.ts";
import { StoryFinder, titleTokens } from "./grouping.ts";

const supa = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 NewsDeskBot/1.0";
const MAX_SOURCES_PER_RUN = 20;
const MAX_AGE_HOURS = 48;
const STORY_HOURS = 72; // after this, new developments start a new story
const JUNK = /^photo gallery:/i; // picture pages without news
const FETCH_TIMEOUT_MS = 15000;
const RETRY_AFTER_MS = 4000;

type Source = {
  id: number; name: string; outlet: string; feed_url: string; type: string;
  default_region: Region; language: string; topic_hint: string | null; fetch_every_min: number; last_fetched_at: string | null;
};
type Fetched = { s: Source; items: FeedItem[]; status: string };

type Recent = { story_id: number; region: Region; tokens: string[]; key2: string; open: boolean };
const sameReport = (outlet: string, title: string) => outlet + "|" + title.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

Deno.serve(async (req) => {
  const secret = req.headers.get("x-collector-secret") ?? "";
  const { data: ok, error } = await supa.rpc("verify_collector_secret", { s: secret });
  if (error || ok !== true) return json({ error: "unauthorized" }, 401);

  const url = new URL(req.url);
  const opts = {
    force: url.searchParams.get("force") === "1",
    sourceId: url.searchParams.get("source") ? Number(url.searchParams.get("source")) : null,
  };
  const job = run(opts).catch((e) => {
    const fatal = (e as Error)?.message ?? String(e);
    console.error("Collection failed:", fatal);
    return { fatal };
  });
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
    return `${host}${path}${qs ? "?" + qs : ""}`.slice(0, 2500); // the database can't index longer ones
  } catch {
    return raw.trim().toLowerCase().slice(0, 850);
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

/** The reports of the last 48 hours that a new headline may belong with. The database compares the words, so only those few are sent here. */
async function loadRecent(cands: { region: Region; title: string }[]): Promise<Recent[]> {
  const opened = Date.now() - STORY_HOURS * 3600e3;
  const rows: Recent[] = [];
  const loaded = new Set<number>();
  for (let i = 0; i < cands.length; i += 150) {
    const { data, error } = await supa.rpc("recent_reports", { p_cands: cands.slice(i, i + 150).map((c) => ({ r: c.region, t: c.title })) });
    if (error) throw error;
    const part = (data as [number, Region, string, string, string][]).filter(([story]) => !loaded.has(story));
    for (const [story_id, region, outlet, title, first] of part) {
      loaded.add(story_id);
      rows.push({ story_id, region, tokens: titleTokens(title), key2: sameReport(outlet, title), open: Date.parse(first) > opened });
    }
  }
  return rows;
}

async function run(opts: { force: boolean; sourceId: number | null }) {
  const { data: runRow } = await supa.from("fetch_runs").insert({}).select("id").single();
  const finish = async (row: Record<string, unknown>) => {
    if (runRow) await supa.from("fetch_runs").update({ ...row, finished_at: new Date().toISOString() }).eq("id", runRow.id);
  };

  // 1. Which sources are due?
  let q = supa.from("sources").select("id,name,outlet,feed_url,type,default_region,language,topic_hint,fetch_every_min,last_fetched_at").eq("enabled", true);
  if (opts.sourceId) q = q.eq("id", opts.sourceId);
  const { data: all, error: srcErr } = await q.order("last_fetched_at", { ascending: true, nullsFirst: true });
  if (srcErr) {
    await finish({ sources_checked: 0, errors: [{ source: "News Desk", status: "Could not read the sources: " + srcErr.message }] });
    throw srcErr;
  }
  const now = Date.now();
  const due = ((all ?? []) as Source[]).filter((s) =>
    opts.force || opts.sourceId || !s.last_fetched_at ||
    now - new Date(s.last_fetched_at).getTime() >= (s.fetch_every_min - 1) * 60e3
  ).slice(0, MAX_SOURCES_PER_RUN);

  // 2. Fetch them (6 at a time)
  const results: Fetched[] = await pool(due, 6, async (s) => ({ s, ...(await fetchSource(s)) }));
  const fetchedAt = new Date().toISOString();
  await Promise.all(results.map(({ s, items, status }) => supa.from("sources").update({
    last_fetched_at: fetchedAt, last_status: status, last_item_count: items.length,
    ...(status === "ok" ? { last_ok_at: fetchedAt } : {}),
  }).eq("id", s.id)));

  // 3. Save what is new. When the database is too busy, try once more; if that fails too, these sources are fetched again soon.
  const touched = new Set<number>(); // stories that got a report, or were created for one
  for (let attempt = 1; ; attempt++) {
    try {
      const { left_out, ...saved } = await save(results, now, fetchedAt, touched);
      const failed = results.filter((r) => r.status !== "ok").map((r) => ({ source: r.s.name, status: r.status }));
      const summary = { sources_checked: due.length, ...saved, errors: [...failed, ...left_out] };
      await finish(summary);
      return summary;
    } catch (e) {
      const text = (e as Error)?.message ?? String(e);
      console.error(`Saving failed (try ${attempt}):`, text);
      if (touched.size) await supa.rpc("refresh_story_stats", { p_ids: [...touched] }); // removes the stories that got no report
      if (attempt === 1) { await new Promise((r) => setTimeout(r, RETRY_AFTER_MS)); continue; }
      // First it is the turn of the others. These are due again in 10, 15 or 20 minutes: not all in one run, so that a source which
      // always fails doesn't hold up the same others every time. Their feeds still hold this news then.
      await Promise.all(due.map((s, i) => supa.from("sources").update({ last_fetched_at: new Date(Date.parse(fetchedAt) + (10 + (i % 3) * 5 - s.fetch_every_min) * 60e3).toISOString() }).eq("id", s.id)));
      await finish({ sources_checked: 0, errors: [{ source: "News Desk", status: "Could not save the news: " + text }] });
      throw e;
    }
  }
}

type Saved<R> = PromiseLike<{ data: R[] | null; error: { code?: string; message: string } | null }>;
/** Saves rows together. When the database refuses what one of them says, halves the list until only that one is left out. */
async function insertAll<T, R>(rows: T[], insert: (part: T[]) => Saved<R>, done: (part: T[], data: R[]) => void, leaveOut: (row: T, why: string) => void): Promise<void> {
  const { data, error } = await insert(rows);
  if (!error) return done(rows, data ?? []);
  if (!/^(22|23|54|PGRST1)/.test(error.code ?? "")) throw error; // too busy or unreachable: try everything again later
  if (rows.length === 1) return leaveOut(rows[0], error.message);
  const half = rows.length >> 1;
  await insertAll(rows.slice(0, half), insert, done, leaveOut);
  await insertAll(rows.slice(half), insert, done, leaveOut);
}

async function save(results: Fetched[], now: number, fetchedAt: string, touched: Set<number>) {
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
      if (!it.title || !it.link || JUNK.test(it.title)) continue;
      const pub = it.published ? new Date(it.published) : null;
      const pubOk = pub && !isNaN(pub.getTime()) ? pub : null;
      if (pubOk && pubOk.getTime() < cutoff) continue;
      let title = it.title;
      const outlet = (it.outlet || s.outlet).trim();
      if (it.outlet && title.endsWith(" - " + it.outlet)) title = title.slice(0, -(it.outlet.length + 3)).trim();
      if (!title) continue;
      const lang = detectLanguage(title, s.language);
      if (lang === "hi") continue; // desk works in Telugu + English
      const key = urlKey(it.link);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const text = `${title} ${it.summary ?? ""}`;
      const tokens = titleTokens(title);
      cands.push({
        source_id: s.id, outlet, url: it.link, url_key: key, title, summary: it.summary ? tidy(it.summary, 500) : null,
        language: lang, region: detectRegion(text, s.default_region), topic: detectTopic(text, it.link, it.categories, s.topic_hint),
        image_url: it.image ?? null,
        published_at: pubOk ? new Date(Math.min(pubOk.getTime(), now)).toISOString() : null,
        tokens, key2: sameReport(outlet, title),
      });
    }
  }

  // 4. Drop ones we already have (same link). If this check fails, stop: the next run tries again.
  if (cands.length) {
    const { data, error } = await supa.rpc("known_articles", { p_keys: cands.map((c) => c.url_key) });
    if (error) throw error;
    const known = new Set(data as string[]);
    cands = cands.filter((c) => !known.has(c.url_key));
  }

  // 5. Group into stories
  const recent = await loadRecent(cands);
  const recentKey2 = new Set(recent.map((r) => r.key2));
  const stories = new StoryFinder<number | string>();
  for (const r of recent) if (r.open) stories.add(r.region, r.tokens, r.story_id);

  const newStories: { tempId: string; row: Record<string, unknown> }[] = [];
  const toInsert: (Omit<Cand, "tokens" | "key2"> & { story: number | string })[] = [];
  for (const c of cands) {
    if (recentKey2.has(c.key2)) continue; // same outlet, same headline again
    recentKey2.add(c.key2);
    let story = stories.find(c.region, c.tokens);
    if (story === null) {
      const tempId = "new" + newStories.length;
      newStories.push({ tempId, row: {
        region: c.region, topic: c.topic, title: c.title, summary: c.summary, language: c.language,
        image_url: c.image_url, first_seen_at: c.published_at ?? fetchedAt, last_seen_at: fetchedAt,
      } });
      story = tempId;
    }
    stories.add(c.region, c.tokens, story);
    const { tokens: _t, key2: _k, ...rest } = c;
    toInsert.push({ ...rest, story });
  }

  // 6. Save new stories, then articles
  const left_out: { source: string; status: string }[] = [];
  const idMap = new Map<string, number>();
  for (let i = 0; i < newStories.length; i += 300) {
    await insertAll(newStories.slice(i, i + 300), (part) => supa.from("stories").insert(part.map((n) => n.row)).select("id"),
      (part, data) => data.forEach((row, k) => { idMap.set(part[k].tempId, row.id); touched.add(row.id); }),
      (n, why) => left_out.push({ source: "One report left out", status: why.slice(0, 200) }));
  }
  let inserted = 0;
  for (let i = 0; i < toInsert.length; i += 300) {
    const rows = toInsert.slice(i, i + 300).flatMap(({ story, ...a }) => {
      const sid = typeof story === "number" ? story : idMap.get(story);
      if (!sid) return []; // its story was left out
      touched.add(sid);
      return [{ ...a, story_id: sid }];
    });
    if (!rows.length) continue;
    await insertAll(rows, (part) => supa.from("articles").upsert(part, { onConflict: "url_key", ignoreDuplicates: true }).select("id"),
      (_part, data) => { inserted += data.length; },
      (r, why) => left_out.push({ source: r.outlet, status: "One report left out: " + why.slice(0, 200) }));
  }
  // Also removes stories created above whose links another run saved a moment earlier, and finishes what a failed try left.
  const ids = [...touched];
  for (let i = 0; i < ids.length; i += 500) {
    const { error } = await supa.rpc("refresh_story_stats", { p_ids: ids.slice(i, i + 500) });
    if (error) throw error;
  }
  return { articles_new: inserted, stories_new: idMap.size, left_out };
}
