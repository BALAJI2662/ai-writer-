"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import WriteScriptModal from "@/components/WriteScriptModal";
import StoryThread from "@/components/StoryThread";
import AssignBox, { useCanWork } from "@/components/AssignBox";
import ReviewBar from "@/components/ReviewBar";
import ModelButton, { ModelPicker } from "@/components/ModelButton";
import { DEFAULT_MODEL, modelLabel, type DeskModel } from "@/lib/desk/models";
import { codex, updated, useCodex } from "@/components/CodexDesk";
import { useMember, useTeam } from "@/components/Shell";
import { changeFilters, defaultFilters, getFilters, onFiltersChange, searchFilter, type DeskFilters } from "@/lib/desk/filters";
import { useReturns } from "@/lib/desk/connection";
import { REGIONS, TOPICS, STATUS_LABEL, STORY_COLS, ago, nameOf, topNews, type Article, type DeskSettings, type Region, type Story, type StoryStatus } from "@/lib/types";

const PAGE = 60;
const WINDOW_HOURS = 48;
const SMALL = "(max-width:1023px)"; // same width as the phone and tablet layout in globals.css

/** The story this step of the browser's history opens: from a link like /?story=123 (Shortlisted, My work), or from the list on a phone or tablet. */
function openedStory() {
  const id = window.location.pathname === "/" ? Number(window.history.state?.story ?? new URLSearchParams(window.location.search).get("story")) : 0;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
/** Codex's full read, only while it gives the score. After a day the score and its reason come from the headlines again, but the read stays stored. */
const codexRead = (s: Story) => (s.desk_review && (s.desk_review as { reason?: string }).reason === s.score_reason ? s.desk_review : null);

export default function DeskPage() {
  const [supabase] = useState(createClient);
  const filters = useSyncExternalStore(onFiltersChange, getFilters, () => defaultFilters);
  const { topic, lang, status, sort, script } = filters;
  const [linked, setLinked] = useState<Region | null>(null); // tab of a story opened from a link: shown, not remembered
  const region = linked ?? filters.region;
  const latest = useRef(0);
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [stories, setStories] = useState<{ region: Region; list: Story[] } | null>(null);
  const [counts, setCounts] = useState<Record<Region, number>>({ ap: 0, india: 0, world: 0 });
  // The story beside the list. A refresh never swaps it for another one, even when it leaves the list; only the person's own choices do.
  const [current, setCurrent] = useState<Story | null>(null);
  const shownId = useRef<number | null>(null); // null: take the first story of the next list
  const show = useCallback((s: Story | null) => { shownId.current = s?.id ?? null; setCurrent(s); }, []);
  const asked = useRef<number | null>(null); // the story of a link that was just opened, until it is loaded
  const [failed, setFailed] = useState<"settings" | "story" | "news" | null>(null); // what couldn't be loaded the last time
  const returns = useReturns();
  const [loaded, setLoaded] = useState<{ storyId: number; list: Article[] } | null>(null);
  const [lastRun, setLastRun] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [writeFor, setWriteFor] = useState<Story | null>(null);
  const router = useRouter();
  const me = useMember();
  const brain = useCodex();
  const [reviewing,setReviewing] = useState<number | null>(null);
  const [settings,setSettings] = useState<DeskSettings | null>(null);
  const topMin = settings?.top_only ? settings.top_min : null;
  const [clock,setClock] = useState(0);
  useEffect(()=>{
    const refresh=()=>setTick(x=>x+1);
    window.addEventListener(updated,refresh);
    const i=setInterval(()=>setClock(Date.now()),15000);
    return ()=>{window.removeEventListener(updated,refresh);clearInterval(i);};
  },[]);
  const team = useTeam();
  const myId = me?.member_id ?? null;
  const flash = useCallback((t: string) => { setToast(t); setTimeout(() => setToast(null), 3000); }, []);

  // Phones and tablets show either the list or one story. The phone's own Back button closes the story, and a reload keeps it open.
  const [open, setOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const listTop = useRef(0);
  useEffect(() => {
    const look = () => {
      if (window.location.pathname !== "/") return; // on the way to another page
      const id = openedStory();
      setOpen(id !== null);
      asked.current = id === shownId.current ? null : id;
      if (asked.current === null) return;
      show(null); setWriteFor(null); latest.current++; // never the last story under another story's address
    };
    const onBack = () => { look(); if (asked.current !== null) setTick((n) => n + 1); };
    const t = setTimeout(look, 0); // also each time the page is shown again: it stays in memory while other pages are open
    window.addEventListener("popstate", onBack);
    return () => { clearTimeout(t); window.removeEventListener("popstate", onBack); };
  }, [show]);
  useLayoutEffect(() => {
    if (contentRef.current && window.matchMedia(SMALL).matches) contentRef.current.scrollTop = open ? 0 : listTop.current;
  }, [open]);
  const closeStory = useCallback(() => {
    asked.current = null;
    if (window.history.state?.story) return window.history.back(); // opened from the list, which is one step back
    setOpen(false);
    if (openedStory() !== null) window.history.replaceState(null, "", "/"); // or a refresh would jump back to the link's story
  }, []);
  function openStory(s: Story) {
    show(s);
    if (window.history.state?.story) { asked.current = null; return window.history.replaceState({ story: s.id }, "", "#story"); } // a tablet that was turned
    closeStory();
    if (!window.matchMedia(SMALL).matches) return;
    listTop.current = contentRef.current?.scrollTop ?? 0;
    window.history.pushState({ story: s.id }, "", "#story");
    setOpen(true);
  }
  const gone = useCallback(() => { flash("That story is no longer on the desk."); closeStory(); }, [flash, closeStory]);

  const since = () => new Date(Date.now() - WINDOW_HOURS * 3600e3).toISOString();

  /** The person chose another list: its first story is shown, and answers still on their way for the old one are dropped. */
  function newList() { if (shownId.current !== null || asked.current !== null) closeStory(); shownId.current = null; latest.current++; }
  function restart() { newList(); setTick((n) => n + 1); }
  function change(patch: Partial<DeskFilters>) { restart(); changeFilters(patch); setLimit(PAGE); }

  // The list waits for these, so news the owner filtered out never flashes up first.
  useEffect(() => {
    let alive = true;
    supabase.from("alert_settings").select("window_minutes,codex_auto,top_only,top_min,delete_other,weekly_clear,clear_days,auto_review_model,manual_review_model").eq("id", 1).maybeSingle()
      .then(({ data, error }) => {
        if (!alive) return;
        if (error) setFailed((f) => f ?? "settings");
        else setSettings((before) => (data as DeskSettings | null) ?? before ?? { window_minutes: 60, codex_auto: false, top_only: false, top_min: 7, delete_other: false, weekly_clear: false, clear_days: 7, auto_review_model: DEFAULT_MODEL, manual_review_model: DEFAULT_MODEL });
      });
    return () => { alive = false; };
  }, [supabase, tick, returns]);
  const ready = settings !== null;

  const load = useCallback(async () => {
    if (!ready) return;
    const mine = ++latest.current; // a slower answer for earlier filters must not replace this one
    const find = (id: number) => supabase.from("stories").select(STORY_COLS).eq("id", id).maybeSingle();
    const link = asked.current;
    if (link !== null) { // its story first, even if it's older or filtered out, then the list of its tab
      const { data, error } = await find(link);
      if (mine !== latest.current) return;
      if (error) return setFailed("story");
      if (asked.current === link) {
        asked.current = null;
        const st = data as Story | null;
        if (!st) gone();
        else { show(st); setLinked(st.region); if (st.region !== region) return; } // the other tab loads by itself
      }
    }
    const search = searchFilter(q);
    // A script counts once it has a text. Written stories are shown for as long as they are kept, whatever their score.
    const written = script === "written";
    let query = supabase.from("stories").select(STORY_COLS + (written ? ",scripts!inner(id)" : script === "unwritten" ? ",scripts(id)" : "")).eq("region", region).gt("article_count", 0);
    if (script !== "all") query = query.not("scripts.body", "is", null);
    if (script === "unwritten") query = query.is("scripts", null);
    if (!written) query = query.gte("last_seen_at", since());
    if (status === "active") query = query.not("status", "in", "(ignored,used)");
    else if (status === "mine") query = query.eq("assigned_to", myId ?? "00000000-0000-0000-0000-000000000000").not("status", "in", "(ignored,used)");
    else query = query.eq("status", status);
    if (topic !== "All") query = query.eq("topic", topic);
    if (lang !== "all") query = query.eq("language", lang);
    if (search) query = query.or(search);
    else if (topMin !== null && !written) query = query.or(topNews(topMin));
    if(sort==="breaking") query=query.gt("breaking_until",new Date().toISOString());
    query = sort === "trend" || sort === "viral"
      ? query.order(sort,{ascending:false,nullsFirst:false}).order("last_seen_at",{ascending:false})
      : sort === "score" || sort === "breaking"
      ? query.order("importance", { ascending: false, nullsFirst: false }).order("viral", { ascending: false, nullsFirst: false }).order("outlet_count", { ascending: false })
      : sort === "covered"
      ? query.order("outlet_count", { ascending: false }).order("last_seen_at", { ascending: false })
      : query.order("first_seen_at", { ascending: false });
    const { data, error } = await query.limit(limit);
    if (mine !== latest.current) return;
    setFailed(error ? "news" : null);
    if (error) return; // the list on screen stays
    const list = data as unknown as Story[];
    setClock(Date.now());
    setStories({ region, list });
    const id = shownId.current, here = list.find((s) => s.id === id);
    if (id === null || here) show(here ?? list[0] ?? null);
    else {
      // It left the list, or was opened from a link: it stays on screen, in its latest state.
      const { data: one, error: unknown } = await find(id);
      if (mine !== latest.current) return;
      if (shownId.current === id && !unknown) {
        if (!one && openedStory() === id) gone();
        show((one as Story | null) ?? list[0] ?? null);
      }
    }

    const c = await Promise.all(REGIONS.map((r) => {
      let all = supabase.from("stories").select("id", { count: "exact", head: true })
        .eq("region", r.id).gt("article_count", 0).gte("last_seen_at", since()).not("status", "in", "(ignored,used)");
      if (topMin !== null) all = all.or(topNews(topMin));
      return lang === "all" ? all : all.eq("language", lang);
    }));
    if (mine !== latest.current) return;
    if (!c.some((x) => x.error)) setCounts({ ap: c[0].count ?? 0, india: c[1].count ?? 0, world: c[2].count ?? 0 });
    const { data: run } = await supabase.from("fetch_runs").select("finished_at").gt("sources_checked", 0) // a run that saved nothing has 0
      .order("id", { ascending: false }).limit(1);
    if (run) setLastRun(run[0]?.finished_at ?? null);
  }, [supabase, region, topic, lang, status, sort, script, q, limit, myId, ready, topMin, show, gone]);

  useEffect(() => { const t = setTimeout(load, q ? 300 : 0); return () => clearTimeout(t); }, [load, q, tick, returns]);
  useEffect(() => { // couldn't load: try again soon
    if (!failed) return;
    const t = setTimeout(() => setTick((n) => n + 1), 10000);
    return () => clearTimeout(t);
  }, [failed, tick]);
  useEffect(() => { const i = setInterval(() => setTick((n) => n + 1), 120000); return () => clearInterval(i); }, []);

  const inTab = stories?.region === region ? stories.list : null; // never the list of another tab under this tab's name
  const visible = sort==="breaking" ? inTab?.filter(s=>s.breaking_until && Date.parse(s.breaking_until)>clock) ?? null : inTab;
  const currentId = current?.id ?? null;
  useEffect(() => {
    if (currentId === null) return;
    let alive = true;
    supabase.from("articles").select("id,outlet,url,title,language,published_at,fetched_at").eq("story_id", currentId)
      .order("published_at", { ascending: false, nullsFirst: false }).limit(100)
      .then(({ data }) => { if (alive && data) setLoaded({ storyId: currentId, list: data as Article[] }); });
    return () => { alive = false; };
  }, [supabase, currentId, tick, returns]);
  const articles = loaded && loaded.storyId === currentId ? loaded.list : [];
  const read = current && codexRead(current);
  const canWork = useCanWork(current?.assigned_to);

  async function review(id:number) {
    setReviewing(id);
    try {
      if (!await brain.ensure()) return;
      const result=await codex("review",{id,model:settings?.manual_review_model});
      if(result.error) return flash(result.error);
      const {data}=await supabase.from("stories").select(STORY_COLS).eq("id",id).maybeSingle();
      if(data && shownId.current===id) show(data as Story);
      setTick(x=>x+1);
      flash("Codex review updated");
    } finally {setReviewing(null);}
  }
  async function chooseReviewModel(model: DeskModel) {
    const before = settings;
    if (!before) return;
    setSettings({ ...before, manual_review_model: model });
    const { error } = await supabase.from("alert_settings").update({ manual_review_model: model }).eq("id", 1);
    if (error) { setSettings(before); return flash("Couldn't save the model: " + error.message); }
    setTick((n) => n + 1);
  }
  async function setStoryStatus(s: Story, st: StoryStatus, msg: string) {
    const { error } = await supabase.from("stories").update({ status: st }).eq("id", s.id);
    if (error) return flash("Couldn't update: " + error.message);
    flash(msg);
    if (st === "ignored" && status !== "ignored" && shownId.current === s.id) { // on to the next story, or back to the list on a phone
      const at = (visible ?? []).findIndex((x) => x.id === s.id);
      closeStory();
      show(at < 0 ? null : visible?.[at + 1] ?? visible?.[at - 1] ?? null);
    }
    setTick((n) => n + 1); // for the tab that is open now
  }
  async function fetchNow() {
    const { data, error } = await supabase.rpc("request_collect");
    flash(error ? "Couldn't start: " + error.message : String(data));
    setTimeout(() => setTick((n) => n + 1), 60000);
  }

  const nothing = <div className="empty">{visible === null
    ? failed ? "Couldn't load the news. Trying again…" : "Loading stories…"
    : script === "written"
    ? <>No story with a written script here with these filters.<br />Try another tab, language or status.</>
    : searchFilter(q)
    ? <>No headline here with “{q.trim()}” in the last {WINDOW_HOURS} hours.<br />Try another tab, language or status.</>
    : topMin !== null
    ? <>No top news here in the last {WINDOW_HOURS} hours with these filters.<br />Search also finds the other news.</>
    : <>No stories here in the last {WINDOW_HOURS} hours with these filters.<br />New stories arrive every few minutes.</>}</div>;

  return (
    <>
      <div className={`topbar desk-top ${open ? "story-open" : ""}`}>
        <div className="tabs">
          {REGIONS.map((r) => (
            <button key={r.id} className={region === r.id ? "on" : ""} onClick={() => { setLinked(null); change({ region: r.id }); }}>
              {r.label}<span className="n">{counts[r.id]}</span>
            </button>
          ))}
        </div>
        <span className="grow" />
        <span className="fetchinfo">Last update {lastRun ? ago(lastRun) : "…"}</span>
        <button className="btn sm" onClick={fetchNow}>↻ Fetch now</button>
        <input className="inp search" aria-label="Search headlines" placeholder="Search headlines…" maxLength={100} value={q}
          onChange={(e) => { setQ(e.target.value); setLimit(PAGE); newList(); }} />
      </div>
      <div className={`content ${open ? "story-open" : ""}`} ref={contentRef}>
        {settings && <ReviewBar settings={settings} refreshKey={tick} onChanged={(s) => {
          if (s.top_only !== settings.top_only || s.top_min !== settings.top_min) restart(); else setTick((n) => n + 1); // the open story stays
          setSettings(s);
        }} />}
        <div className="filters">
          <div className="chips">{TOPICS.map((t) => (
            <button key={t} className={`chip ${topic === t ? "on" : ""}`} onClick={() => change({ topic: t })}>{t}</button>
          ))}</div>
          <span className="grow" />
          <select className="inp" style={{ width: "auto" }} aria-label="Language" value={lang} onChange={(e) => change({ lang: e.target.value as DeskFilters["lang"] })}>
            <option value="en">English only</option><option value="te">Telugu only</option><option value="all">Telugu + English</option>
          </select>
          <select className="inp" style={{ width: "auto" }} aria-label="Script" value={script} onChange={(e) => change({ script: e.target.value as DeskFilters["script"] })}>
            <option value="all">Script: any</option><option value="written">Script written</option><option value="unwritten">No script yet</option>
          </select>
          <select className="inp" style={{ width: "auto" }} aria-label="Story status" value={status} onChange={(e) => change({ status: e.target.value as DeskFilters["status"] })}>
            <option value="active">Active stories</option>
            <option value="mine">Assigned to me</option>
            {(Object.keys(STATUS_LABEL) as StoryStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
          <select className="inp" style={{ width: "auto" }} aria-label="Story ranking" value={sort} onChange={(e) => change({ sort: e.target.value as DeskFilters["sort"] })}>
            <option value="score">Most important first</option><option value="trend">Trending first</option><option value="viral">Viral potential first</option><option value="breaking">Breaking only</option><option value="covered">Most covered first</option><option value="newest">Newest first</option>
          </select>
        </div>

        {visible && failed === "news" && <div className="msg err" role="status" style={{ marginTop: 0, marginBottom: 14 }}>Couldn&apos;t load the news. Trying again…</div>}
        {!visible?.length && !current && !open ? nothing : (
          <div className="desk">
            <div className="list">
              {!visible?.length && nothing}
              {visible?.map((s) => (
                <button key={s.id} className={`card ${current?.id === s.id ? "sel" : ""}`} onClick={() => openStory(s)}>
                  <div className="top">
                    <span className="topic">{s.topic}</span>
                    <span className="lang">{s.language.toUpperCase()}</span>
                    <span>first seen {ago(s.first_seen_at)}</span>
                  </div>
                  <h3 className={s.language === "te" ? "te" : ""}>{s.title}</h3>
                  {s.language !== "en" && s.title_en && <div className="en-sub">{s.title_en}</div>}
                  <div className="bot">
                    <Scores s={s} now={clock} />
                    <span className={`outn ${s.outlet_count >= 5 ? "hot" : ""}`}>{s.outlet_count} outlet{s.outlet_count === 1 ? "" : "s"}</span>
                    {s.status !== "new" && <span className={`pill st-${s.status}`}>{STATUS_LABEL[s.status]}</span>}
                    {s.changes_requested_at && <span className="pill st-shortlisted">Changes requested</span>}
                    {s.assigned_to && <span className={`who ${s.assigned_to === myId ? "me" : ""}`}>{s.assigned_to === myId ? "👤 You" : `🔒 ${nameOf(team, s.assigned_to)}`}</span>}
                    <span className="muted" style={{ fontSize: 12 }}>{s.outlets.slice(0, 3).join(" · ")}{s.outlets.length > 3 ? " …" : ""}</span>
                  </div>
                </button>
              ))}
              {visible && visible.length >= limit && <button className="btn more" onClick={() => setLimit(limit + PAGE)}>Show more</button>}
            </div>

            {!current && open && (
              <div className="panel">
                <div className="panel-back"><button type="button" className="btn sm" onClick={closeStory}>← All stories</button></div>
                <div className="sec muted">{failed ? "Couldn't open the story. Trying again…" : "Opening the story…"}</div>
              </div>
            )}
            {current && (
              <div className="panel">
                <div className="panel-back"><button type="button" className="btn sm" onClick={closeStory}>← All stories</button></div>
                <div className="hd">
                  <div className="row">
                    <span className="topic">{REGIONS.find((r) => r.id === current.region)?.label} · {current.topic}</span>
                    <span className={`pill st-${current.status}`}>{STATUS_LABEL[current.status]}</span>
                    <span className="grow" />
                    <span className="muted" style={{ fontSize: 12 }}>first seen {ago(current.first_seen_at)} · updated {ago(current.last_seen_at)}</span>
                  </div>
                  <h2 className={current.language === "te" ? "te" : ""}>{current.title}</h2>
                  {current.language !== "en" && current.title_en && <div className="en-sub" style={{ fontSize: 14, marginBottom: 8 }}>{current.title_en}</div>}
                  {current.summary && <p className={current.language === "te" ? "te" : ""}>{current.summary.slice(0, 320)}{current.summary.length > 320 ? "…" : ""}</p>}
                  {current.image_url && /^https:/.test(current.image_url) && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={current.image_url} alt="" referrerPolicy="no-referrer" onError={(e) => (e.currentTarget.style.display = "none")} />
                  )}
                </div>
                <div className="sec">
                  <div className="row-between" style={{ flexWrap: "wrap", gap: 8 }}><h4>News assessment</h4>
                    {me?.role==="owner" && <div className="row" style={{ gap: 6 }}>
                      <button className="btn sm" disabled={reviewing!==null} onClick={()=>review(current.id)}>
                        {reviewing===current.id?"Checking reports…":"Review with Codex"}</button>
                      <ModelPicker small value={settings?.manual_review_model ?? DEFAULT_MODEL} label="AI model for Review with Codex" disabled={reviewing!==null || !settings} onChange={chooseReviewModel} />
                    </div>}
                  </div>
                  {current.importance === null ? <div className="muted">Not scored yet. Scores arrive within a few minutes.</div> : (
                    <>
                      <div className="row"><Scores s={current} big now={clock} /></div>
                      <div className="review-line"><b>{read ? "Codex read the reports " + ago(current.reviewed_at) + (read.model ? " with " + modelLabel(read.model) : "") : current.quick ? "Codex first score, from the headline" : "Scored by word rules"}</b> · {current.score_reason}</div>
                      <div className="review-line">Distinct reports in the last {settings?.window_minutes} min: <b>{current.recent_outlets}</b> · Previous {settings?.window_minutes} min: <b>{current.previous_outlets}</b></div>
                      {read && <div className="review-line">Headline evidence: <b>{read.support}</b> · {read.outlets.join(" · ")}</div>}
                      <div className="note">Trend counts the outlets that reported this in the last 3 hours, plus one while it is speeding up. Viral potential estimates sharing interest. Actual views and shares aren’t measured.</div>
                    </>
                  )}
                </div>
                <div className="sec">
                  <h4>Who&apos;s working on it</h4>
                  <AssignBox key={current.id} storyId={current.id} assignedTo={current.assigned_to} onChanged={(m) => { flash(m); setTick((n) => n + 1); }} />
                </div>
                <div className="sec">
                  <h4>Actions</h4>
                  {!canWork && <div className="note" style={{ marginTop: 0, marginBottom: 8 }}>🔒 Locked: only {nameOf(team, current.assigned_to)} or the owner can change this story. You can still comment below.</div>}
                  <fieldset className="row" disabled={!canWork} style={{ border: 0, padding: 0, margin: 0 }}>
                    {current.status === "new" && <button className="btn primary" onClick={() => setStoryStatus(current, "shortlisted", "Shortlisted")}>Shortlist</button>}
                    {current.status === "shortlisted" && <button className="btn" onClick={() => setStoryStatus(current, "new", "Moved back to New")}>Remove from shortlist</button>}
                    {current.status !== "ignored"
                      ? <button className="btn ghost" onClick={() => setStoryStatus(current, "ignored", "Ignored")}>Ignore</button>
                      : <button className="btn" onClick={() => setStoryStatus(current, "new", "Restored")}>Restore</button>}
                    {["scripting", "script_ready", "approved", "used"].includes(current.status)
                      ? <Link className="btn primary" href={`/scripts?story=${current.id}`}>📝 Open script</Link>
                      : <><button className="btn primary" onClick={() => setWriteFor(current)}>✍️ Write script</button><ModelButton /></>}
                  </fieldset>
                </div>
                <div className="sec">
                  <StoryThread key={current.id} storyId={current.id} refreshKey={tick} />
                </div>
                <div className="sec">
                  <h4>Covered by {current.outlet_count} outlet{current.outlet_count === 1 ? "" : "s"} · {current.article_count} article{current.article_count === 1 ? "" : "s"}</h4>
                  <div className="arts">
                    {articles.map((a) => (
                      <a key={a.id} className="art" href={a.url} target="_blank" rel="noopener noreferrer">
                        <span className="o">{a.outlet}</span>
                        <span className={`t ${a.language === "te" ? "te" : ""}`}>{a.title}</span>
                        <span className="tm">{ago(a.published_at ?? a.fetched_at)}</span>
                      </a>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      {toast && <div className="toast">{toast}</div>}
      {writeFor && (
        <WriteScriptModal storyId={writeFor.id} title={writeFor.title} onClose={() => setWriteFor(null)}
          onStarted={() => { setWriteFor(null); router.push(`/scripts?story=${writeFor.id}`); }} />
      )}
    </>
  );
}

function Scores({ s, big, now }: { s: Story; big?: boolean; now:number }) {
  if (s.importance === null) return null;
  const read = codexRead(s);
  const lvl = (n: number) => (n >= 8 ? "hi" : n >= 5 ? "mid" : "lo");
  return (
    <>
      <span className={`score ${lvl(s.importance)}`} title="Importance for Telugu viewers, out of 10">⭐ Importance {s.importance}</span>
      <span className="score trend" title="Outlets reporting this in the last 3 hours, 10 at most">↗ Trend {s.trend ?? "–"}</span>
      <span className="score viral" title="Estimated sharing interest, out of 10">{big ? "Viral potential " : "Viral "}{s.viral}</span>
      {s.breaking_until && Date.parse(s.breaking_until)>now && <span className="score breaking">Breaking</span>}
      {!big && (read || s.quick) && <span className="muted" title={read ? "Codex read the reports" : "Codex gave a first score from the headline"}>{read ? "Codex ✓" : "Codex"}</span>}
    </>
  );
}
