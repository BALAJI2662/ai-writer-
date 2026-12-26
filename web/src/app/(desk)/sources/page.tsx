"use client";

import { useCallback, useEffect, useState } from "react";
import { useReturns } from "@/lib/desk/connection";
import { createClient } from "@/lib/supabase/client";
import { useMember } from "@/components/Shell";
import { REGIONS, TOPICS, ago, type Region, type Source } from "@/lib/types";

const TYPE_LABEL: Record<string, string> = { rss: "RSS", google_news: "Google News", official: "Official", gdelt: "GDELT", website: "Website" };
const REGION_LABEL: Record<string, string> = { ap: "Andhra & Telangana", india: "India", world: "World" };

export default function SourcesPage() {
  const [supabase] = useState(createClient);
  const me = useMember();
  const [sources, setSources] = useState<Source[] | null>(null);
  const [regionF, setRegionF] = useState<"all" | Region>("all");
  const [adding, setAdding] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(null), 3000); };

  const [failed, setFailed] = useState(false);
  const returns = useReturns();
  const [version, setVersion] = useState(0);
  const load = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    let alive = true;
    supabase.from("sources").select("*").order("default_region").order("name")
      .then(({ data, error }) => { if (!alive) return; setFailed(!!error); if (!error) setSources(data as Source[]); });
    return () => { alive = false; };
  }, [supabase, version, returns]);
  useEffect(() => { const i = setInterval(load, failed ? 10000 : 60000); return () => clearInterval(i); }, [load, failed]);

  async function toggle(s: Source) {
    const { error } = await supabase.from("sources").update({ enabled: !s.enabled }).eq("id", s.id);
    if (error) return flash(error.message);
    flash(`${s.name} turned ${s.enabled ? "off" : "on"}`);
    load();
  }
  async function remove(s: Source) {
    if (!confirm(`Remove “${s.name}”? Stories already collected stay.`)) return;
    const { error } = await supabase.from("sources").delete().eq("id", s.id);
    if (error) return flash(error.message);
    flash(`${s.name} removed`);
    load();
  }

  const rows = (sources ?? []).filter((s) => regionF === "all" || s.default_region === regionF);
  const working = (sources ?? []).filter((s) => s.enabled && s.last_status === "ok").length;

  return (
    <>
      <div className="topbar"><h2>Sources</h2><span className="grow" /><span className="fetchinfo">{working} of {(sources ?? []).filter((s) => s.enabled).length} switched-on sources working</span></div>
      <div className="content">
        <div className="toolbar">
          <select className="inp" style={{ width: "auto" }} value={regionF} onChange={(e) => setRegionF(e.target.value as typeof regionF)}>
            <option value="all">All tabs</option>
            {REGIONS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </select>
          <span className="muted">{rows.length} sources</span>
          <span className="grow" />
          <button className="btn primary" onClick={() => setAdding(true)}>+ Add source</button>
        </div>
        {sources === null && <div className="empty">{failed ? "Couldn't load the sources. Trying again…" : "Loading sources…"}</div>}
        <table className="tbl stack" style={sources === null ? { display: "none" } : undefined}>
          <thead><tr><th>Source</th><th>Type</th><th>Main tab</th><th>Language</th><th>Checked every</th><th>Last check</th><th>On</th><th></th></tr></thead>
          <tbody>
            {rows.map((s) => {
              const dot = !s.last_status ? "wait" : s.last_status === "ok" ? "" : "bad";
              return (
                <tr key={s.id} style={{ opacity: s.enabled ? 1 : 0.5 }}>
                  <td className="main"><b>{s.name}</b><div className="dom">{s.feed_url.replace(/^https?:\/\/(www\.)?/, "").slice(0, 70)}</div></td>
                  <td data-label="Type"><span className={`type ${s.type}`}>{TYPE_LABEL[s.type] ?? s.type}</span></td>
                  <td data-label="Main tab">{REGION_LABEL[s.default_region]}</td>
                  <td data-label="Language">{s.language === "te" ? "Telugu" : s.language === "hi" ? "Hindi" : "English"}</td>
                  <td data-label="Checked every">{s.fetch_every_min} min</td>
                  <td data-label="Last check" style={{ fontSize: 13 }}>
                    <span className={`okdot ${dot}`} />
                    {!s.last_status ? "waiting" : s.last_status === "ok" ? `${s.last_item_count} items · ${ago(s.last_fetched_at)}` : `${s.last_status} · ${ago(s.last_fetched_at)}`}
                  </td>
                  <td data-label="On"><button className="toggle" onClick={() => toggle(s)} aria-label="Switch on or off"><span className={`sw ${s.enabled ? "on" : ""}`} /></button></td>
                  <td className="act">{me?.role === "owner" && <button className="btn sm ghost" style={{ color: "var(--red)" }} onClick={() => remove(s)}>Remove</button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="note">
          Main tab is where a source&apos;s stories go by default. Stories that mention Andhra Pradesh or Telangana always go to that tab,
          and stories about other countries go to World. Google News and GDELT also tell the desk how many different outlets cover a story.
        </div>
      </div>
      {adding && <AddSource onClose={() => setAdding(false)} onAdded={(n) => { setAdding(false); flash(`${n} added. First check within 5 minutes.`); load(); }} />}
      {toast && <div className="toast">{toast}</div>}
    </>
  );
}

function AddSource({ onClose, onAdded }: { onClose: () => void; onAdded: (name: string) => void }) {
  const [supabase] = useState(createClient);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [region, setRegion] = useState<Region>("ap");
  const [language, setLanguage] = useState("te");
  const [topic, setTopic] = useState("All");
  const [every, setEvery] = useState(15);
  const [test, setTest] = useState<{ ok: boolean; text: string; feedUrl?: string; host?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function runTest(): Promise<string | null> {
    setBusy(true); setTest(null);
    try {
      const r = await fetch("/api/test-feed", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) });
      const j = await r.json();
      if (!j.ok) { setTest({ ok: false, text: j.error }); return null; }
      setTest({ ok: true, feedUrl: j.feedUrl, host: j.host, text: `Found ${j.count} news items. Latest: “${j.sample[0]?.title ?? ""}”` + (j.feedUrl !== url ? ` (using feed ${j.feedUrl})` : "") });
      return j.feedUrl;
    } catch { setTest({ ok: false, text: "Couldn't test the link." }); return null; }
    finally { setBusy(false); }
  }

  async function save() {
    if (!name.trim() || !url.trim()) return setTest({ ok: false, text: "Add a name and a link." });
    const feedUrl = test?.ok && test.feedUrl ? test.feedUrl : await runTest();
    if (!feedUrl) return;
    setBusy(true);
    const isGoogle = /news\.google\.com/.test(feedUrl);
    const { error } = await supabase.from("sources").insert({
      name: name.trim(), outlet: name.trim().split(/\s[–-]\s/)[0], feed_url: feedUrl, site_url: new URL(feedUrl).origin,
      type: isGoogle ? "google_news" : "rss", default_region: region, language,
      topic_hint: topic === "All" ? null : topic, fetch_every_min: every,
    });
    setBusy(false);
    if (error) return setTest({ ok: false, text: error.message.includes("duplicate") ? "This feed is already in the list." : error.message });
    onAdded(name.trim());
  }

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <div className="mh"><h3>Add a news source</h3><button className="btn ghost sm" onClick={onClose}>✕</button></div>
        <div className="mb">
          <label className="f" style={{ marginTop: 0 }}>Source name</label>
          <input className="inp" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Namasthe Telangana" />
          <label className="f">Website or RSS feed link</label>
          <input className="inp" value={url} onChange={(e) => { setUrl(e.target.value); setTest(null); }} placeholder="https://…" />
          <div className="note" style={{ marginTop: 6 }}>Paste a feed link, or just the website: the desk looks for its feed. A Google News search link works too.</div>
          <div className="grid2">
            <div><label className="f">Main tab</label>
              <select className="inp" value={region} onChange={(e) => setRegion(e.target.value as Region)}>{REGIONS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}</select></div>
            <div><label className="f">Language</label>
              <select className="inp" value={language} onChange={(e) => setLanguage(e.target.value)}><option value="te">Telugu</option><option value="en">English</option></select></div>
            <div><label className="f">Topic</label>
              <select className="inp" value={topic} onChange={(e) => setTopic(e.target.value)}>
                {TOPICS.filter((t) => t !== "General").map((t) => <option key={t} value={t}>{t === "All" ? "Mixed (detect automatically)" : t}</option>)}
              </select></div>
            <div><label className="f">Check every</label>
              <select className="inp" value={every} onChange={(e) => setEvery(Number(e.target.value))}>
                <option value={10}>10 min</option><option value={15}>15 min</option><option value={30}>30 min</option><option value={60}>1 hour</option>
              </select></div>
          </div>
          {test && <div className={`msg ${test.ok ? "ok" : "err"}`}>{test.ok ? "✓ " : ""}{test.text}</div>}
        </div>
        <div className="mf">
          <button className="btn" onClick={runTest} disabled={busy || !url.trim()}>Test link</button>
          <span className="grow" />
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={save} disabled={busy}>{busy ? "Checking…" : "Add source"}</button>
        </div>
      </div>
    </div>
  );
}
