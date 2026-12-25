"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import WriteScriptModal from "@/components/WriteScriptModal";
import StoryThread from "@/components/StoryThread";
import AssignBox, { useCanWork } from "@/components/AssignBox";
import { codex, updated, useCodex } from "@/components/CodexDesk";
import { useMember, useTeam } from "@/components/Shell";
import { REGIONS, TOPICS, STATUS_LABEL, STORY_COLS, ago, nameOf, type Article, type Region, type Story, type StoryStatus } from "@/lib/types";

const PAGE = 60;
const WINDOW_HOURS = 48;
const SMALL = "(max-width:1023px)"; // same width as the phone and tablet layout in globals.css
type Sort = "score" | "covered" | "newest" | "trend" | "viral" | "breaking";
type StatusFilter = "active" | "mine" | StoryStatus;

export default function DeskPage() {
  const [supabase] = useState(createClient);
  const [region, setRegion] = useState<Region>("ap");
  const [topic, setTopic] = useState("All");
  const [lang, setLang] = useState<"all" | "te" | "en">("all");
  const [status, setStatus] = useState<StatusFilter>("active");
  const [sort, setSort] = useState<Sort>("score");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [stories, setStories] = useState<Story[] | null>(null);
  const [counts, setCounts] = useState<Record<Region, number>>({ ap: 0, india: 0, world: 0 });
  const [sel, setSel] = useState<number | null>(null);
  const [loaded, setLoaded] = useState<{ storyId: number; list: Article[] } | null>(null);
  const [lastRun, setLastRun] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [writeFor, setWriteFor] = useState<Story | null>(null);
  const router = useRouter();
  const me = useMember();
  const brain = useCodex();
  const [reviewing,setReviewing] = useState<number | null>(null);
  const [minutes,setMinutes] = useState(60);
  const [automatic,setAutomatic] = useState(false);
  const [clock,setClock] = useState(0);
  useEffect(()=>{
    const refresh=()=>setTick(x=>x+1);
    window.addEventListener(updated,refresh);
    const i=setInterval(()=>setClock(Date.now()),15000);
    return ()=>{window.removeEventListener(updated,refresh);clearInterval(i);};
  },[]);
  const team = useTeam();
  const myId = me?.member_id ?? null;
  const [pinned, setPinned] = useState<Story | null>(null);

  // Phones and tablets show either the list or one story. The phone's own Back button closes the story.
  const [open, setOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const listTop = useRef(0);
  useEffect(() => {
    const onBack = () => setOpen(window.location.hash === "#story");
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, []);
  useLayoutEffect(() => {
    if (contentRef.current && window.matchMedia(SMALL).matches) contentRef.current.scrollTop = open ? 0 : listTop.current;
  }, [open]);
  function openStory(id: number) {
    setSel(id);
    if (!window.matchMedia(SMALL).matches) return;
    listTop.current = contentRef.current?.scrollTop ?? 0;
    window.history.pushState(null, "", "#story");
    setOpen(true);
  }
  function closeStory() {
    if (window.location.hash === "#story") window.history.back();
    else setOpen(false);
  }

  // Opened from a link like /?story=123 (My work, comments): show that story even if it's older or filtered out.
  useEffect(() => {
    const id = Number(new URLSearchParams(window.location.search).get("story"));
    if (!id) return;
    let alive = true;
    supabase.from("stories").select(STORY_COLS).eq("id", id).maybeSingle().then(({ data }) => {
      if (!alive || !data) return;
      const st = data as Story;
      setPinned(st);
      setRegion(st.region);
      setSel(st.id);
      setOpen(true);
    });
    return () => { alive = false; };
  }, [supabase]);

  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(null), 3000); };
  const since = () => new Date(Date.now() - WINDOW_HOURS * 3600e3).toISOString();

  const load = useCallback(async () => {
    let query = supabase.from("stories")
      .select(STORY_COLS)
      .eq("region", region).gte("last_seen_at", since());
    if (status === "active") query = query.not("status", "in", "(ignored,used)");
    else if (status === "mine") query = query.eq("assigned_to", myId ?? "00000000-0000-0000-0000-000000000000").not("status", "in", "(ignored,used)");
    else query = query.eq("status", status);
    if (topic !== "All") query = query.eq("topic", topic);
    if (lang !== "all") query = query.eq("language", lang);
    if (q.trim()) {
      const term = q.trim().replace(/[%_,()]/g, "");
      query = query.or(`title.ilike.%${term}%,title_en.ilike.%${term}%`);
    }
    if(sort==="breaking") query=query.gt("breaking_until",new Date().toISOString());
    query = sort === "trend" || sort === "viral"
      ? query.order(sort,{ascending:false,nullsFirst:false}).order("last_seen_at",{ascending:false})
      : sort === "score" || sort === "breaking"
      ? query.order("importance", { ascending: false, nullsFirst: false }).order("viral", { ascending: false, nullsFirst: false }).order("outlet_count", { ascending: false })
      : sort === "covered"
      ? query.order("outlet_count", { ascending: false }).order("last_seen_at", { ascending: false })
      : query.order("first_seen_at", { ascending: false });
    const { data } = await query.limit(limit);
    setClock(Date.now());
    setStories((data as Story[]) ?? []);

    const c = await Promise.all(REGIONS.map((r) => supabase.from("stories").select("id", { count: "exact", head: true })
      .eq("region", r.id).gte("last_seen_at", since()).not("status", "in", "(ignored,used)")));
    setCounts({ ap: c[0].count ?? 0, india: c[1].count ?? 0, world: c[2].count ?? 0 });
    const { data: run } = await supabase.from("fetch_runs").select("finished_at").not("finished_at", "is", null)
      .order("id", { ascending: false }).limit(1);
    setLastRun(run?.[0]?.finished_at ?? null);
    const {data:config}=await supabase.from("alert_settings").select("window_minutes,codex_auto").eq("id",1).maybeSingle();
    if(config){setMinutes(config.window_minutes);setAutomatic(config.codex_auto);}
  }, [supabase, region, topic, lang, status, sort, q, limit, myId]);

  useEffect(() => { const t = setTimeout(load, q ? 300 : 0); return () => clearTimeout(t); }, [load, q, tick]);
  useEffect(() => { const i = setInterval(() => setTick((n) => n + 1), 120000); return () => clearInterval(i); }, []);

  const visible = sort==="breaking" ? stories?.filter(s=>s.breaking_until && Date.parse(s.breaking_until)>clock) ?? null : stories;
  const current = visible?.find((s) => s.id === sel) ?? (pinned && pinned.id === sel ? pinned : null) ?? visible?.[0] ?? null;
  const currentId = current?.id ?? null;
  useEffect(() => {
    if (currentId === null) return;
    let alive = true;
    supabase.from("articles").select("id,outlet,url,title,language,published_at,fetched_at").eq("story_id", currentId)
      .order("published_at", { ascending: false, nullsFirst: false }).limit(100)
      .then(({ data }) => { if (alive) setLoaded({ storyId: currentId, list: (data as Article[]) ?? [] }); });
    return () => { alive = false; };
  }, [supabase, currentId, tick]);
  const articles = loaded && loaded.storyId === currentId ? loaded.list : [];
  const canWork = useCanWork(current?.assigned_to);

  async function review(id:number) {
    setReviewing(id);
    try {
      if (!await brain.ensure()) return;
      const result=await codex("review",{id});
      if(result.error) return flash(result.error);
      const {data}=await supabase.from("stories").select(STORY_COLS).eq("id",id).maybeSingle();
      if(data) setPinned(data as Story);
      setTick(x=>x+1);
      flash("Codex review updated");
    } finally {setReviewing(null);}
  }
  async function setStoryStatus(s: Story, st: StoryStatus, msg: string) {
    const { error } = await supabase.from("stories").update({ status: st }).eq("id", s.id);
    if (error) return flash("Couldn't update: " + error.message);
    flash(msg);
    load();
  }
  async function fetchNow() {
    const { data, error } = await supabase.rpc("request_collect");
    flash(error ? "Couldn't start: " + error.message : String(data));
    setTimeout(() => setTick((n) => n + 1), 60000);
  }

  return (
    <>
      <div className={`topbar desk-top ${open ? "story-open" : ""}`}>
        <div className="tabs">
          {REGIONS.map((r) => (
            <button key={r.id} className={region === r.id ? "on" : ""} onClick={() => { setRegion(r.id); setSel(null); setLimit(PAGE); }}>
              {r.label}<span className="n">{counts[r.id]}</span>
            </button>
          ))}
        </div>
        <span className="grow" />
        <span className="fetchinfo">Last update {ago(lastRun)}</span>
        <button className="btn sm" onClick={fetchNow}>↻ Fetch now</button>
        <input className="inp search" placeholder="Search headlines…" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} />
      </div>
      <div className={`content ${open ? "story-open" : ""}`} ref={contentRef}>
        <div className="filters">
          <div className="chips">{TOPICS.map((t) => (
            <button key={t} className={`chip ${topic === t ? "on" : ""}`} onClick={() => { setTopic(t); setLimit(PAGE); }}>{t}</button>
          ))}</div>
          <span className="grow" />
          <select className="inp" style={{ width: "auto" }} value={lang} onChange={(e) => setLang(e.target.value as typeof lang)}>
            <option value="all">Telugu + English</option><option value="te">Telugu only</option><option value="en">English only</option>
          </select>
          <select className="inp" style={{ width: "auto" }} value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)}>
            <option value="active">Active stories</option>
            <option value="mine">Assigned to me</option>
            {(Object.keys(STATUS_LABEL) as StoryStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
          <select className="inp" style={{ width: "auto" }} aria-label="Story ranking" value={sort} onChange={(e) => {setSort(e.target.value as Sort);setSel(null);setLimit(PAGE);}}>
            <option value="score">Most important first</option><option value="trend">Trending first</option><option value="viral">Viral potential first</option><option value="breaking">Breaking only</option><option value="covered">Most covered first</option><option value="newest">Newest first</option>
          </select>
        </div>

        {visible === null ? <div className="empty">Loading stories…</div> : visible.length === 0 ? (
          <div className="empty">No stories here in the last {WINDOW_HOURS} hours with these filters.<br />New stories arrive every few minutes.</div>
        ) : (
          <div className="desk">
            <div className="list">
              {visible.map((s) => (
                <button key={s.id} className={`card ${current?.id === s.id ? "sel" : ""}`} onClick={() => openStory(s.id)}>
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
              {visible.length >= limit && <button className="btn more" onClick={() => setLimit(limit + PAGE)}>Show more</button>}
            </div>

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
                  <div className="row-between"><h4>News assessment</h4>
                    {me?.role==="owner" && <button className="btn sm" disabled={reviewing!==null} onClick={()=>review(current.id)}>
                      {reviewing===current.id?"Checking reports…":"Review with Codex"}</button>}
                  </div>
                  {current.importance === null ? <div className="muted">Not scored yet. Scores arrive within a few minutes.</div> : (
                    <>
                      <div className="row"><Scores s={current} big now={clock} /></div>
                      <div className="review-line"><b>{current.desk_review ? "Codex · "+ago(current.reviewed_at) : "Provisional rules"}</b> · {current.score_reason}</div>
                      <div className="review-line">Distinct reports in the last {minutes} min: <b>{current.recent_outlets}</b> · Previous {minutes} min: <b>{current.previous_outlets}</b></div>
                      {current.desk_review && <div className="review-line">Headline evidence: <b>{current.desk_review.support}</b> · {current.desk_review.outlets.join(" · ")}</div>}
                      <div className="note">Trend tracks reporting momentum. Viral potential estimates sharing interest. Actual views and shares aren’t measured. {automatic?"Auto-review is on for priority stories.":"Auto-review is off."}</div>
                    </>
                  )}
                </div>
                <div className="sec">
                  <h4>Who&apos;s working on it</h4>
                  <AssignBox storyId={current.id} assignedTo={current.assigned_to} onChanged={(m) => { flash(m); load(); }} />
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
                      : <button className="btn primary" onClick={() => setWriteFor(current)}>✍️ Write script</button>}
                  </fieldset>
                </div>
                <div className="sec">
                  <StoryThread storyId={current.id} refreshKey={tick} />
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
          onStarted={() => router.push(`/scripts?story=${writeFor.id}`)} />
      )}
    </>
  );
}

function Scores({ s, big, now }: { s: Story; big?: boolean; now:number }) {
  if (s.importance === null) return null;
  const lvl = (n: number) => (n >= 8 ? "hi" : n >= 5 ? "mid" : "lo");
  return (
    <>
      <span className={`score ${lvl(s.importance)}`} title="Importance for Telugu viewers, out of 10">⭐ Importance {s.importance}</span>
      <span className="score trend" title="Recent reporting momentum out of 10">↗ Trend {s.trend ?? "–"}</span>
      <span className="score viral" title="Estimated sharing interest, out of 10">{big ? "Viral potential " : "Viral "}{s.viral}</span>
      {s.breaking_until && Date.parse(s.breaking_until)>now && <span className="score breaking">Breaking</span>}
      {!big && s.desk_review && <span className="muted" title={s.desk_review.support}>Codex</span>}
    </>
  );
}
