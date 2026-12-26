"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { useReturns } from "@/lib/desk/connection";
import { formatLabel } from "@/lib/desk/duration";
import { REGIONS, STATUS_LABEL, ago, type ScriptFormat, type ScriptLang, type ScriptStage, type StoryStatus } from "@/lib/types";

type Row = {
  story_id: number; format: ScriptFormat; language: ScriptLang; stage: ScriptStage; updated_at: string; target_seconds: number | null;
  stories: { id: number; title: string; title_en: string | null; region: string; topic: string; status: StoryStatus; language: string } | null;
};
type Group = { story: NonNullable<Row["stories"]>; scripts: Row[]; updated: string };
const PAGE = 100, MOST = 1000; // the database sends at most 1,000 rows at a time
const FILTERS: ("all" | StoryStatus)[] = ["all", "scripting", "script_ready", "approved", "used"];

export default function ScriptList() {
  const [supabase] = useState(createClient);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [filter, setFilter] = useState<"all" | StoryStatus>("all");
  const [rowsOf, setRowsOf] = useState<"all" | StoryStatus>("all"); // the button these rows were loaded for
  const [tick, setTick] = useState(0);
  const [show, setShow] = useState(PAGE);
  const [failed, setFailed] = useState(false);
  const returns = useReturns();

  useEffect(() => {
    let alive = true;
    let query = supabase.from("scripts").select("story_id,format,language,stage,updated_at,target_seconds,stories!inner(id,title,title_en,region,topic,status,language)")
      .order("updated_at", { ascending: false }).limit(show);
    if (filter !== "all") query = query.eq("stories.status", filter);
    query.then(({ data, error }) => { if (!alive) return; setFailed(!!error); if (!error) { setRows(data as unknown as Row[]); setRowsOf(filter); } });
    return () => { alive = false; };
  }, [supabase, tick, filter, show, returns]);

  const writing = rows?.some((r) => ["queued", "writing", "checking"].includes(r.stage));
  useEffect(() => {
    const i = setInterval(() => setTick((n) => n + 1), failed ? 10000 : writing ? 8000 : 60000);
    return () => clearInterval(i);
  }, [writing, failed]);

  const groups = new Map<number, Group>();
  for (const r of rows ?? []) {
    if (!r.stories) continue;
    const g = groups.get(r.story_id) ?? { story: r.stories, scripts: [], updated: r.updated_at };
    g.scripts.push(r);
    if (r.updated_at > g.updated) g.updated = r.updated_at;
    groups.set(r.story_id, g);
  }
  const waiting = rows === null || rowsOf !== filter; // the answer for this button isn't here yet
  const list = [...groups.values()].filter((g) => filter === "all" || g.story.status === filter)
    .sort((a, b) => b.updated.localeCompare(a.updated));

  return (
    <>
      <div className="topbar"><h1 style={{ fontSize: 18, margin: 0 }}>Scripts</h1></div>
      <div className="content">
        <div className="toolbar">
          {FILTERS.map((f) => (
            <button key={f} className={`chip ${filter === f ? "on" : ""}`} onClick={() => { setFilter(f); setShow(PAGE); }}>
              {f === "all" ? "All" : f === "used" ? "Used (history)" : STATUS_LABEL[f]}
            </button>
          ))}
        </div>
        {list.length === 0 && (waiting || failed) ? <div className="empty">{failed ? "Couldn't load the scripts. Trying again…" : "Loading scripts…"}</div> : list.length === 0 ? (
          <div className="empty">
            No scripts here yet.<br />Open a story on the <Link href="/">News desk</Link> and click <b>Write script</b>, or tap ✍️ Write script on a Telegram alert, or reply 2 to a WhatsApp alert.
          </div>
        ) : (
          <table className="tbl stack">
            <thead><tr><th>Story</th><th>Tab</th><th>Scripts</th><th>Status</th><th>Updated</th></tr></thead>
            <tbody>
              {list.map((g) => (
                <tr key={g.story.id} className="clickrow">
                  <td className="main" style={{ maxWidth: 520 }}>
                    <Link href={`/scripts?story=${g.story.id}`} className="rowlink">
                      <b className={g.story.language === "te" ? "te" : ""}>{g.story.title}</b>
                      {g.story.language !== "en" && g.story.title_en && <div className="dom">{g.story.title_en}</div>}
                    </Link>
                  </td>
                  <td data-label="Tab"><span>{REGIONS.find((r) => r.id === g.story.region)?.label}<div className="dom">{g.story.topic}</div></span></td>
                  <td data-label="Scripts">
                    <div className="row" style={{ gap: 6 }}>
                      {g.scripts.sort((a, b) => a.format.localeCompare(b.format) || b.language.localeCompare(a.language)).map((s) => (
                        <span key={s.format + s.language} className={`stage stage-${s.stage}`}>
                          {formatLabel(s.format, s.target_seconds)} · {s.language.toUpperCase()} {STAGE_ICON[s.stage]}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td data-label="Status"><span className={`pill st-${g.story.status}`}>{STATUS_LABEL[g.story.status]}</span></td>
                  <td className="dom" data-label="Updated">{ago(g.updated)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!waiting && rows.length >= show && show < MOST && <button className="btn" style={{ marginTop: 12 }} onClick={() => setShow(show + PAGE)}>Show older scripts</button>}
      </div>
    </>
  );
}

export const STAGE_ICON: Record<ScriptStage, string> = { queued: "⏳", writing: "✍️", checking: "🔎", ready: "✓", failed: "✕" };
