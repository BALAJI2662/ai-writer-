// The Supabase functions (supabase/functions), run here with stand-ins for the database, Telegram and the news sites.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import ts from "typescript";

const dir = new URL("../../supabase/functions/", import.meta.url);
const compile = (file) => ts.transpileModule(readFileSync(new URL(file, dir), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

/** A database that answers with what the test gives it and remembers what was asked. */
function database(tables) {
  const log = [];
  const answer = (r) => (r && typeof r === "object" && !Array.isArray(r) && ("data" in r || "error" in r) ? { data: null, error: null, ...r } : { data: r ?? null, error: null });
  const client = {
    async rpc(name, args) { log.push({ rpc: name, args }); const h = tables.rpc?.[name]; return answer(typeof h === "function" ? await h(args) : h); },
    from(table) {
      const q = { table, op: "select", where: [] };
      const chain = new Proxy({}, { get(_, k) {
        if (k === "then") return (ok, no) => Promise.resolve().then(() => { log.push(q); const h = tables[table]; return answer(typeof h === "function" ? h(q) : h); }).then(ok, no);
        return (...a) => {
          if (["insert", "update", "upsert", "delete"].includes(k)) { q.op = k; q.row = a[0]; }
          else if (k !== "select" && k !== "single" && k !== "maybeSingle") q.where.push([k, ...a]);
          return chain;
        };
      } });
      return chain;
    },
  };
  return { client, log, of: (table, op) => log.filter((q) => q.table === table && q.op === op) };
}
/** Loads one function with its helper files, and returns a way to call it that waits until its background work is done. */
function start(name, db, fetch) {
  let handler, work;
  const Deno = { env: { get: () => "x" }, serve: (fn) => { handler = fn; } };
  const run = (file) => { const out = {}; new Function("require", "exports", "Deno", "EdgeRuntime", "fetch", "setTimeout", "console", compile(name + "/" + file))(
    (k) => (k.startsWith("npm:") ? { createClient: () => db.client } : run(k.slice(2))), out, Deno, { waitUntil: (p) => { work = p; } }, fetch, (fn) => queueMicrotask(fn), { log() {}, error() {} }); return out; };
  run("index.ts");
  return async (query = "", init = {}) => { const r = await handler(new Request("https://desk.test/" + query, { method: "POST", ...init })); await work; return { status: r.status, body: await r.json().catch(() => null) }; };
}
/** Telegram, with a list of what was sent. */
function telegram(refuse = () => null) {
  const sent = [];
  return { sent, fetch: async (url, init) => { const body = JSON.parse(init.body), why = refuse(body, String(url)); if (why) return Response.json({ ok: false, description: why.text ?? why }, { status: why.status ?? 400 }); sent.push({ method: String(url).split("/").pop(), ...body }); return Response.json({ ok: true, result: { message_id: 100 + sent.length } }); } };
}
const istTime = (addMin) => new Date(Date.now() + (330 + addMin) * 60e3).toISOString().slice(11, 16);
const settings = (more) => ({ alerts_enabled: true, outlet_threshold: 5, window_minutes: 60, min_importance: 8, quiet_enabled: false, quiet_start: "23:00", quiet_end: "06:00", quiet_override_importance: 8, digest_enabled: false, digest_time: "08:00", regions: ["ap"], telegram_chat_id: 77, team_activity_enabled: true, ...more });
const story = (id, more) => ({ id, region: "ap", topic: "Crime", title: "Story <" + id + "> & more", summary: null, language: "en", outlet_count: 3, outlets: ["One", "Two"], status: "new", title_en: null, importance: 9, viral: 5, trend: 4, breaking_until: new Date(Date.now() + 36e5).toISOString(), score_reason: null, first_seen_at: new Date().toISOString(), last_seen_at: new Date().toISOString(), ...more });

const feed = (items) => `<?xml version="1.0"?><rss><channel>${items.map((i) => `<item><title>${i.title}</title><link>${i.link}</link>${i.date ? `<pubDate>${i.date}</pubDate>` : ""}<description>${i.text ?? ""}</description></item>`).join("")}</channel></rss>`;

test("feed reader copes with odd and broken feeds", () => {
  const out = {}; new Function("exports", compile("collect-news/parse.ts"))(out);
  const read = (xml) => out.parseFeed(xml, "xml");
  assert.deepEqual(read(""), []);
  assert.deepEqual(read("<!doctype html><html><body>Not found</body></html>"), []);
  const [a] = read(feed([{ title: "<![CDATA[Dam &amp; river &#8211; <b>alert</b>]]>", link: " https://example.org/a?x=1&amp;y=2 ", text: "One&nbsp;two" }]));
  assert.deepEqual([a.title, a.link, a.summary, a.published], ["Dam & river – alert", "https://example.org/a?x=1&y=2", "One two", undefined]);
  const [atom] = read(`<feed><entry><title type="html">Atom story</title><link rel="self" href="https://example.org/self"/><link rel="alternate" href="https://example.org/b"/><updated>2026-12-25T10:00:00Z</updated></entry></feed>`);
  assert.deepEqual([atom.link, atom.published], ["https://example.org/b", "2026-12-25T10:00:00Z"]);
  assert.deepEqual(read(feed([{ title: "Bad link", link: "javascript:alert(1)" }, { title: "", link: "https://example.org/c" }])), []);
  assert.equal(read(`<rss><item><title>Picture</title><link>https://example.org/d</link><enclosure type="image/png" url="data:image/png;base64,AAAA"/></item></rss>`)[0].image, undefined);
  // Characters the database refuses, and very long headlines.
  const [odd] = read(feed([{ title: "A&#0;B&#7; &#55357;&#56832; " + "x".repeat(900) + "&#55357;", link: "https://example.org/e" }]));
  assert(odd.title.startsWith("AB 😀 x") && odd.title.length <= 300 && odd.title.isWellFormed());
  assert.equal(out.tidy("ab😀", 3), "ab");
  assert.deepEqual(out.parseFeed("Too many requests", "gdelt"), []);
  assert.deepEqual(out.parseFeed(JSON.stringify({ articles: [{ title: "Ok", url: "https://example.org/f", seendate: "20261225T101500Z", domain: "www.example.org" }, { title: "Bad", url: "ftp://example.org" }, { url: "https://example.org/g" }] }), "gdelt").map((x) => [x.title, x.published, x.outlet]), [["Ok", "2026-12-25T10:15:00Z", "example.org"]]);
});
test("the feed check on the Sources page uses the same reader, and every function the same Telegram helper", () => {
  const same = (a, b) => assert.equal(readFileSync(a, "utf8").replace(/\r/g, ""), readFileSync(b, "utf8").replace(/\r/g, ""));
  same(new URL("collect-news/parse.ts", dir), new URL("../src/lib/parse.ts", import.meta.url));
  for (const f of readdirSync(dir).filter((f) => readdirSync(new URL(f + "/", dir)).includes("telegram.ts"))) same(new URL("rank-alert/telegram.ts", dir), new URL(f + "/telegram.ts", dir));
});

const source = (id, more) => ({ id, name: "Source " + id, outlet: "Outlet " + id, feed_url: "https://feeds.test/" + id, type: "rss", default_region: "ap", language: "en", topic_hint: null, fetch_every_min: 5, last_fetched_at: "2026-12-25T00:00:00.000Z", ...more });
function collector({ feeds, fail = () => null, reports = [], known = [], every = {} }) {
  let id = 500;
  const saved = { stories: [], articles: [] };
  const db = database({
    rpc: { verify_collector_secret: true, known_articles: () => fail("known") ?? known, recent_reports: () => fail("recent") ?? reports, refresh_story_stats: () => fail("stats") },
    fetch_runs: (q) => (q.op === "insert" ? { data: { id: 9 } } : null),
    sources: (q) => (q.op === "select" ? Object.keys(feeds).map((n) => source(Number(n), every[n] && { fetch_every_min: every[n] })) : null),
    stories: (q) => { const e = fail("stories", q.row); if (e) return e; saved.stories.push(...q.row); return q.row.map(() => ({ id: ++id })); },
    articles: (q) => { const e = fail("articles", q.row); if (e) return e; saved.articles.push(...q.row); return q.row.map(() => ({ id: ++id })); },
  });
  const call = start("collect-news", db, async (url) => { const f = feeds[String(url).split("/").pop()]; if (f instanceof Error) throw f; return typeof f === "number" ? new Response("", { status: f }) : new Response(f); });
  return { db, saved, call, run: () => db.of("fetch_runs", "update").at(-1)?.row, sources: () => db.of("sources", "update") };
}
const day = (ago) => new Date(Date.now() - ago * 864e5).toUTCString();
const news = (title, path, more) => ({ title, link: "https://news.test/" + path, date: day(0.1), ...more });

test("collector: saves only new reports, joins them to their story, and keeps going when a site is down", async () => {
  const c = collector({
    feeds: { 1: feed([news("Palem dam gates opened after heavy inflow", "a"), news("Known story about library timings", "known"), news("Old festival crowd at temple town", "old", { date: day(3) }),
      news("Exam results released for lakhs of students", "future", { date: day(-2) }), news("Collector inspects flood relief camps", "nodate", { date: "" }), news("Photo gallery: temple fest", "photos"),
      news("Palem dam gates opened after heavy inflow", "a?utm_source=x")]), 2: 503, 3: new Error("connect ECONNREFUSED"), 4: feed([news("Dam gates at Palem opened, inflow stays heavy", "b")]) },
    known: ["news.test/known"], reports: [[41, "ap", "Outlet 9", "Heavy inflow: Palem dam gates opened", new Date().toISOString()]],
  });
  assert.equal((await c.call()).status, 202);
  assert.deepEqual(c.saved.articles.map((a) => [a.url_key, a.story_id, a.outlet]), [["news.test/a", 41, "Outlet 1"], ["news.test/future", 501, "Outlet 1"], ["news.test/nodate", 502, "Outlet 1"], ["news.test/b", 41, "Outlet 4"]]);
  assert(Date.parse(c.saved.articles[1].published_at) <= Date.now());
  assert.equal(c.saved.articles[2].published_at, null);
  assert.deepEqual(c.sources().map((q) => q.row.last_status).sort(), ["HTTP 503", "connect ECONNREFUSED", "ok", "ok"]);
  assert.deepEqual([c.run().sources_checked, c.run().articles_new, c.run().stories_new, c.run().errors.length], [4, 4, 2, 2]);
});
test("collector: tries again when the database is busy, and fetches the sources again soon when it stays busy", async () => {
  const busy = { error: { code: "57014", message: "canceling statement due to statement timeout" } };
  let left = 1;
  const once = collector({ feeds: { 1: feed([news("Bridge closed for repairs near market", "a")]) }, fail: (step) => (step === "recent" && left-- > 0 ? busy : null) });
  await once.call();
  assert.deepEqual([once.saved.articles.length, once.run().articles_new, once.run().errors.length, once.sources().length], [1, 1, 0, 1]);
  const down = collector({ feeds: Object.fromEntries([1, 2, 3, 4].map((n) => [n, feed([news("Bridge closed for repairs near market", "a")])])), every: { 4: 60 }, fail: (step) => (step === "articles" ? busy : null) });
  await down.call();
  assert.equal(down.run().sources_checked, 0);
  assert(/statement timeout/.test(down.run().errors[0].status) && down.run().finished_at);
  // Other sources get their turn first. These are due again after 10, 15 or 20 minutes, also one that is normally fetched once an hour.
  const fetched = Date.parse(down.sources()[0].row.last_fetched_at);
  assert.deepEqual(down.sources().slice(4).map((q) => [q.where[0][2], Math.round((Date.parse(q.row.last_fetched_at) - fetched) / 60e3) + (q.where[0][2] === 4 ? 60 : 5)]), [[1, 10], [2, 15], [3, 20], [4, 10]]);
  assert.equal(down.db.log.filter((q) => q.rpc === "refresh_story_stats").length, 2); // no empty stories left behind
});
test("collector: one report the database refuses doesn't hold up the others", async () => {
  const c = collector({ feeds: { 1: feed(["Market fire put out quickly", "Poison report with odd text", "School wins science prize", "Rail line opens this evening"].map((t, i) => news(t, "p" + i))) },
    fail: (step, rows) => ((step === "stories" || step === "articles") && rows.some((r) => r.title.startsWith("Poison")) ? { error: { code: "22P05", message: "unsupported Unicode escape sequence" } } : null) });
  await c.call();
  assert.deepEqual(c.saved.articles.map((a) => a.title), ["Market fire put out quickly", "School wins science prize", "Rail line opens this evening"]);
  assert.deepEqual([c.run().sources_checked, c.run().stories_new, c.run().errors.length], [1, 3, 1]);
  assert.equal(new Set(c.saved.articles.map((a) => a.story_id)).size, 3);
});
test("every function refuses calls without the desk's secret", async () => {
  for (const name of ["collect-news", "rank-alert", "trend-alert", "team-notify", "write-script"]) {
    const db = database({ rpc: { verify_collector_secret: false } });
    assert.equal((await start(name, db, () => assert.fail("No calls expected"))("?id=1")).status, 401, name);
    assert.equal(db.log.length, 1, name);
  }
});

function alerts({ stories = [], set = {}, refuse, sentToday = 0 }) {
  const db = database({
    rpc: { verify_collector_secret: true, get_integration_secret: "1:token", breaking_candidates: stories.map((s) => ({ id: s.id, recent_outlets: 5 })) },
    alert_settings: { data: settings(set) },
    stories: (q) => (q.op === "update" ? [{ id: 1 }] : stories),
    articles: stories.map((s) => ({ story_id: s.id, url: s.url ?? "https://news.test/" + s.id, outlet: "One" })),
    alerts: (q) => (q.op === "select" ? { data: null, count: sentToday, error: sentToday < 0 ? { message: "timeout" } : null } : { data: { id: 5 } }),
  });
  const t = telegram(refuse);
  return { db, sent: t.sent, call: start("rank-alert", db, t.fetch), beat: () => db.log.find((q) => q.rpc === "desk_beat")?.args };
}
test("breaking alerts: a story Telegram refuses doesn't stop the next one, and the health check hears of it", async () => {
  const a = alerts({ stories: [story(1), story(2)], refuse: (b) => (/Story &lt;1/.test(b.text) ? "Bad Request: something" : null) });
  const r = await a.call("?sync=1");
  assert.deepEqual([r.body.alerts, r.body.errors.length, a.sent.length], [1, 1, 1]);
  assert(a.sent[0].text.includes("Story &lt;2&gt; &amp; more") && a.sent[0].chat_id === 77);
  assert.deepEqual(a.db.of("stories", "update").map((q) => q.row.alerted_at === null), [false, true, false]); // released, to try again
  assert(/something/.test(a.beat().p_problem));
  const fine = alerts({ stories: [story(1, { url: "javascript:alert(1)" })] });
  await fine.call("?sync=1");
  assert.equal(fine.sent[0].reply_markup.inline_keyboard.length, 1); // an odd link is left out, the alert still goes
  assert.equal(fine.beat().p_problem, null);
});
test("quiet hours hold breaking news back unless it is important enough", async () => {
  const quiet = { quiet_enabled: true, quiet_start: istTime(-60), quiet_end: istTime(60) };
  const a = alerts({ set: quiet, stories: [story(1, { importance: 7 }), story(2, { importance: 8 })] });
  assert.equal((await a.call("?sync=1")).body.alerts, 1);
  assert(a.sent[0].text.includes("Story &lt;2"));
  const day = alerts({ set: { ...quiet, quiet_start: istTime(60), quiet_end: istTime(120) }, stories: [story(1, { importance: 7 })] });
  assert.equal((await day.call("?sync=1")).body.alerts, 1);
});
test("morning digest: once a day, only with news, and again after a failure", async () => {
  const on = { alerts_enabled: false, digest_enabled: true, digest_time: istTime(-10) };
  const many = Array.from({ length: 8 }, (_, i) => story(i + 1, { title: "Long headline " + i + " " + "x".repeat(200), url: "https://news.test/" + "y".repeat(700) + i }));
  const a = alerts({ set: { ...on, regions: ["ap", "india", "world"] }, stories: many });
  assert.equal((await a.call("?sync=1")).body.digest, true);
  assert(a.sent.length === 1 && a.sent[0].text.length < 4096 && a.sent[0].text.includes("<b>World</b>"));
  const none = alerts({ set: on });
  assert.equal((await none.call("?sync=1")).body.digest, false);
  assert(none.sent.length === 0 && none.db.of("alerts", "delete").length === 1);
  for (const sentToday of [1, -1]) { // already sent, or the database can't tell
    const again = alerts({ set: on, stories: many, sentToday });
    await again.call("?sync=1");
    assert.equal(again.sent.length, 0);
  }
  const down = alerts({ set: on, stories: many, refuse: () => "Too Many Requests" });
  assert.equal((await down.call("?sync=1")).body.digest, false);
  assert(down.db.of("alerts", "delete").length === 1 && /Too Many/.test(down.beat().p_problem));
  const early = alerts({ set: { ...on, digest_time: istTime(15) }, stories: many });
  await early.call("?sync=1");
  assert(early.sent.length === 0 && early.beat().p_problem === null);
});
test("a trending alert goes out once", async () => {
  const setup = (alert, s) => { const db = database({ rpc: { verify_collector_secret: true, get_integration_secret: "1:token" }, alerts: (q) => (q.op === "select" ? { data: alert } : null), stories: { data: s }, articles: [{ url: "https://news.test/1", outlet: "One" }] }); const t = telegram(); return { sent: t.sent, db, call: start("trend-alert", db, t.fetch) }; };
  const a = setup({ story_id: 1, chat_id: 77, message_id: null }, story(1, { viral: 8 }));
  assert.deepEqual((await a.call("?id=5")).body, { sent: true });
  assert(a.sent[0].text.includes("VIRAL") && a.db.of("alerts", "update")[0].row.message_id === 101);
  for (const [alert, s] of [[{ story_id: 1, chat_id: 77, message_id: 9 }, story(1)], [null, null], [{ story_id: 1, chat_id: 77, message_id: null }, null]]) { const b = setup(alert, s); assert.deepEqual((await b.call("?id=5")).body, { sent: false }); assert.equal(b.sent.length, 0); }
});
test("a trending alert that Telegram has is not sent again because the desk was busy: its number is saved a little later", async () => {
  const send = async (busy) => {
    const db = database({ rpc: { verify_collector_secret: true, get_integration_secret: "1:token" }, stories: { data: story(1) }, articles: [],
      alerts: (q) => (q.op === "select" ? { data: { story_id: 1, chat_id: 77, message_id: null } } : busy-- > 0 ? { error: { message: "canceling statement due to statement timeout" } } : null) });
    const t = telegram(), r = await start("trend-alert", db, t.fetch)("?id=5");
    assert.deepEqual([r.body, t.sent.length], [{ sent: true }, 1]);
    assert(db.of("alerts", "update").every((q) => q.row.message_id === 101 && q.where[0][2] === 5));
    return db.of("alerts", "update").length;
  };
  assert.deepEqual([await send(0), await send(3), await send(99)], [1, 4, 5]);
});
test("when Telegram can't be reached, the bot's key stays out of what the team can read", async () => {
  const lost = async (url) => { throw new TypeError("error sending request for url (" + url + ")"); }; // as Deno says it
  const base = { rpc: { verify_collector_secret: true, get_integration_secret: "1:token" }, alert_settings: { data: settings() }, stories: { data: story(1) }, articles: [] };
  const alert = alerts({ stories: [story(1)], refuse: (_, url) => { throw new TypeError("error sending request for url (" + url + ")"); } });
  assert.deepEqual((await alert.call("?sync=1")).body.errors, ["Can't reach Telegram"]);
  assert.equal(alert.beat().p_problem, "Can't reach Telegram");
  const trend = await start("trend-alert", database({ ...base, alerts: { data: { story_id: 1, chat_id: 77, message_id: null } } }), lost)("?id=5");
  const team = await start("team-notify", database({ ...base, story_activity: { data: { id: 1, story_id: 1, member_id: "m2", kind: "comment", body: "Hi", meta: {} } }, team_members: [{ id: "m2", name: "Second", role: "editor", active: true }], telegram_chats: { data: { type: "group" } } }), lost)("?id=1");
  for (const r of [trend, team]) assert.deepEqual([r.status, r.body.error], [500, "Error: Can't reach Telegram"]);
  // Any other address in an error is left out as well.
  const other = database({ rpc: { verify_collector_secret: true, get_integration_secret: () => { throw new TypeError("error sending request for url (https://db.test/rpc?key=1:token): timed out"); } } });
  await start("rank-alert", other, lost)("?sync=1");
  assert.equal(other.log.find((q) => q.rpc === "desk_beat").args.p_problem, "error sending request for url (… timed out");
});
test("team messages: the main owner isn't told about their own actions, but hears of the other owner's", async () => {
  const members = [{ id: "m1", name: "First", email: "a@x.test", role: "owner", active: true }, { id: "m2", name: "Second", email: "b@x.test", role: "owner", active: true }];
  const say = async (who, chat, set = {}) => { const db = database({ rpc: { verify_collector_secret: true, get_integration_secret: "1:token" }, story_activity: { data: { id: 1, story_id: 1, member_id: who, kind: "comment", body: "Looks <good>", meta: {} } }, alert_settings: { data: settings(set) }, stories: { data: story(1) }, team_members: members, telegram_chats: { data: { type: chat } } }); const t = telegram(); await start("team-notify", db, t.fetch)("?id=1"); return t.sent; };
  assert.equal((await say("m1", "private")).length, 0);
  assert((await say("m2", "private"))[0].text.includes("<b>Second</b> commented"));
  assert((await say("m1", "group"))[0].text.includes("Looks &lt;good&gt;"));
  assert.equal((await say("m2", "group", { team_activity_enabled: false })).length, 0);
});
const jobs = (...seconds) => (q) => (q.where.some(([k]) => k === "in") ? seconds.map((target_seconds) => ({ target_seconds })) : { data: { id: 1, story_id: 5, stage: "queued" } });
test("a long script gets more reports and more of each, and websites that refuse are replaced", async () => {
  const text = "The dam gates were opened on Friday after heavy inflow from upstream. ".repeat(200); // 14,000 characters
  const row = (outlet, path) => ({ outlet, url: "https://" + (path.startsWith("g") ? "news.google.com/" : "news.test/") + path, title: path, summary: null, published_at: null });
  const research = async (seconds, rows, refuse = () => false) => {
    let saved; const read = [];
    const db = database({ rpc: { verify_collector_secret: true }, scripts: jobs(...seconds), articles: rows, story_research: (q) => { if (q.op === "upsert") saved = q.row.sources; return null; } });
    await start("write-script", db, async (url) => { read.push(url.split("/").pop()); return refuse(url) ? new Response("no", { status: 403 }) : new Response(`<p>${text}</p>`, { headers: { "content-type": "text/html" } }); })("?id=1");
    return { list: saved.map((x) => x.title + (x.full ? "" : "-")).join(" "), sizes: [...new Set(saved.map((x) => x.text.length))], read: read.length, saved };
  };
  const many = Array.from({ length: 20 }, (_, n) => row("Outlet " + n, "a" + n));
  const usual = await research([60, 480], many), long = await research([60, 900], many);
  assert.deepEqual([usual.saved.length, usual.read, usual.sizes.every((n) => n > 3900 && n <= 4000)], [8, 8, true]);
  assert.deepEqual([long.saved.length, long.read, long.sizes.every((n) => n > 7900 && n <= 8000)], [12, 12, true]);
  // One report of each outlet first, then more of the same outlet, then headlines of other outlets.
  const mixed = [row("One", "a1"), row("One", "a2"), row("Two", "b1"), row("Two", "g1"), row("Three", "g2"), row("Three", "g3")];
  assert.equal((await research([60], mixed)).list, "a1 b1 a2 g2-");
  const refused = await research([60], many, (url) => /a[0-5]$/.test(url));
  assert.equal(refused.read, 16); assert.equal(refused.list, "a6 a7 a8 a9 a10 a11 a12 a13");
  assert.equal((await research([null], many, () => true)).list.split("-").length, 9); // nothing readable: eight headlines
});
test("a script's reports are read even when a page is odd or down, and the ready message survives a busy moment", async () => {
  const page = (body) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
  const text = "The dam gates were opened on Friday after heavy inflow from upstream. ".repeat(6);
  const pages = { a: page(`<script type="application/ld+json">{"@graph":[{"articleBody":"${text}&#0;&#99999999999;&#55357; end"}]}</script>`), b: page(`<p>${text}</p><p>Subscribe to our newsletter for more stories every day of the week</p>`), c: new Response("no", { status: 403 }), d: page("<p>Short</p>") };
  let saved;
  const reads = database({ rpc: { verify_collector_secret: true }, scripts: jobs(60),
    story_research: (q) => { if (q.op === "upsert") saved = q.row; return null; },
    articles: ["a", "b", "c", "d", "e"].map((n) => ({ outlet: n.toUpperCase(), url: "https://news.test/" + n, title: "Title " + n, summary: "Summary &amp; more", published_at: null })).concat({ outlet: "G", url: "https://news.google.com/rss/x", title: "Google", summary: null, published_at: null }) });
  await start("write-script", reads, async (url) => { const p = pages[url.split("/").pop()]; if (!p) throw new Error("unreachable"); return p; })("?id=1");
  assert.deepEqual(saved.sources.map((s) => [s.outlet, s.full]), [["A", true], ["B", true], ["C", false], ["D", false], ["E", false], ["G", false]]);
  assert(saved.sources.every((s) => s.text.isWellFormed() && !s.text.includes("\0")) && saved.sources[0].text.endsWith("end") && !saved.sources[1].text.includes("newsletter"));
  assert.equal(saved.sources[2].text, "Title c. Summary & more");
  let busy = 1;
  const t = telegram(() => (busy-- > 0 ? { text: "Too Many Requests", status: 429 } : null));
  const done = database({ rpc: { verify_collector_secret: true, get_integration_secret: "1:token" }, alert_settings: { data: settings() }, stories: { data: story(5) }, script_requests: [{ id: 3 }],
    scripts: (q) => (q.where.some((w) => w[1] === "id") ? { data: { id: 1, story_id: 5, request_id: 3, stage: "ready" } } : [{ format: "long", language: "te", stage: "ready", fact_check: { claims: [{ verdict: "confirmed" }, { verdict: "partly" }] } }, { format: "short", language: "en", stage: "failed", fact_check: null }]) });
  await start("write-script", done, t.fetch)("?id=1&done=1&request=3");
  assert(t.sent.length === 1 && t.sent[0].text.includes("Script ready") && t.sent[0].text.includes("1 of 2 claims confirmed") && t.sent[0].text.includes("Failed: Short · English"));
});
test("Telegram bot: only Telegram can call it, and odd messages do no harm", async () => {
  const helper = {}; new Function("exports", compile("telegram-bot/telegram.ts"))(helper);
  const secret = await helper.webhookSecret("1:token");
  const setup = (more) => { const db = database({ rpc: { get_integration_secret: "1:token", telegram_story_action: "ok" }, alert_settings: { data: settings() }, telegram_chats: null, ...more }); const t = telegram(); return { db, sent: t.sent, call: (body, key = secret) => start("telegram-bot", db, t.fetch)("", { headers: { "x-telegram-bot-api-secret-token": key }, body }) }; };
  assert.equal((await setup().call("{}", "wrong")).status, 401);
  for (const body of ["not json", "{}", '{"callback_query":{}}', '{"message":{"text":"/start"}}', '{"callback_query":{"id":"1","data":"zz:abc","from":{"id":5},"message":{"message_id":3,"chat":{"id":77,"type":"private"}}}}']) { const b = setup(); assert.equal((await b.call(body)).status, 200, body); assert.equal(b.db.log.filter((q) => q.rpc === "telegram_story_action").length, 0, body); }
  const stranger = setup();
  await stranger.call(JSON.stringify({ callback_query: { id: "1", data: "sl:12", from: { id: 5 }, message: { message_id: 3, chat: { id: 999, type: "private" } } } }));
  assert.equal(stranger.db.log.filter((q) => q.rpc === "telegram_story_action").length, 0);
  // The buttons of an alert whose story was joined with story 90.
  const joined = setup({ alerts: { data: { story_id: 90 } }, stories: { data: { id: 90, status: "new" } } });
  await joined.call(JSON.stringify({ callback_query: { id: "1", data: "sl:12", from: { id: 5, first_name: "Asha" }, message: { message_id: 3, chat: { id: 77, type: "private" } } } }));
  assert.deepEqual(joined.db.log.find((q) => q.rpc === "telegram_story_action").args, { p_story: 90, p_action: "shortlist", p_by: "Asha" });
  assert(joined.sent.some((x) => x.method === "answerCallbackQuery" && x.text.includes("Shortlisted by Asha")));
  const start0 = setup();
  await start0.call(JSON.stringify({ message: { text: "/start", chat: { id: 999, type: "private", first_name: "New" } } }));
  assert(start0.sent[0].text.includes("Telegram page"));
});
