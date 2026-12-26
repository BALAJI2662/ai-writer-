"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { useMember, useTeam } from "@/components/Shell";
import { useReturns } from "@/lib/desk/connection";
import { ago, nameOf, type StyleChange, type StyleProfile, type StyleRule } from "@/lib/types";

type Row = { id: number; topic: string; version: number; profile: StyleProfile; learned_from: number; created_at: string };
type Feedback = {
  id: number; story_id: number | null; topic: string; source: "refine" | "send_back"; request: string; change: StyleChange[] | null;
  created_by: string | null; created_at: string; learned_at: string | null; attempts: number;
};

/** What the desk has learned from writers' change requests. New scripts follow the newest version of each style. */
export default function StylePage() {
  const [supabase] = useState(createClient);
  const team = useTeam();
  const owner = useMember()?.role === "owner";
  const [rows, setRows] = useState<Row[] | null>(null);
  const [asks, setAsks] = useState<Feedback[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(null), 4000); };

  const load = useCallback(async () => {
    const [p, f] = await Promise.all([
      supabase.from("style_profiles").select("id,topic,version,profile,learned_from,created_at").order("version", { ascending: false }).limit(500),
      supabase.from("script_feedback").select("id,story_id,topic,source,request,change,created_by,created_at,learned_at,attempts").order("id", { ascending: false }).limit(50),
    ]);
    if (p.error || f.error) return setError(true);
    const newest = new Map<string, Row>();
    for (const r of (p.data as Row[] | null) ?? []) if (!newest.has(r.topic)) newest.set(r.topic, r);
    setError(false);
    setRows([...newest.values()].sort((a, b) => Number(b.topic === "All") - Number(a.topic === "All") || a.topic.localeCompare(b.topic)));
    setAsks((f.data as Feedback[] | null) ?? []);
  }, [supabase]);
  const returns = useReturns();
  useEffect(() => {
    const first = setTimeout(load, 0), i = setInterval(load, 30000);
    return () => { clearTimeout(first); clearInterval(i); };
  }, [load, returns]);

  async function remove(r: Row, rule: StyleRule) {
    const { error: failed } = await supabase.rpc("remove_style_rule", { p_topic: r.topic, p_version: r.version, p_rule: rule.rule });
    flash(failed ? failed.message : "Removed. New scripts won't follow it.");
    void load();
  }

  const waiting = asks.filter((a) => !a.learned_at && a.attempts < 3).length;
  return (
    <>
      <div className="topbar"><h2>Writing style</h2><span className="grow" />
        {waiting > 0 && <span className="muted" style={{ fontSize: 12.5 }}>{waiting} request{waiting > 1 ? "s" : ""} waiting to be learned</span>}</div>
      <div className="content work">
        <p className="muted" style={{ marginTop: 0 }}>When someone asks for a change in <b>Refine script</b>, or sends a script back, the desk learns from it. New scripts follow these styles, so they need fewer changes. Facts always come from the news sources.{waiting > 0 && " Waiting requests are read while the desk is open, ChatGPT is connected and less than 85% of its allowance is used."}</p>
        {error ? <div className="msg err">Couldn&apos;t load the writing styles. Refresh to try again.</div>
          : rows === null ? <div className="empty">Loading…</div>
          : rows.length === 0 && <div className="empty">Nothing learned yet. {waiting === 0 && "Refine a script to start."}</div>}
        {(rows ?? []).map((r) => (
          <div className="box" key={r.topic}>
            <div className="bh"><div className="row-between"><h3>{r.topic === "All" ? "Every topic" : r.topic}</h3>
              <span className="muted" style={{ fontSize: 12.5 }}>Version {r.version} · from {r.learned_from} request{r.learned_from === 1 ? "" : "s"} · {ago(r.created_at)}</span></div>
              {r.profile.summary && <p>{r.profile.summary}</p>}</div>
            <ul className="style-rules">
              {r.profile.rules.length === 0 && <li className="muted">No rules in this style.</li>}
              {r.profile.rules.map((x) => (
                <li key={x.rule}><span className="style-rule">{x.rule}
                  {x.format !== "any" && <span className="topic">{x.format === "long" ? "Long only" : "Short only"}</span>}
                  {x.language !== "any" && <span className="topic">{x.language === "te" ? "Telugu only" : "English only"}</span>}</span>
                  {owner && <button className="btn sm ghost" aria-label={`Remove: ${x.rule}`} onClick={() => remove(r, x)}>Remove</button>}</li>
              ))}
            </ul>
          </div>
        ))}
        {asks.length > 0 && (
          <div className="box">
            <div className="bh"><h3>Changes writers asked for</h3></div>
            <ul className="style-asks">
              {asks.map((a) => (
                <li key={a.id}>
                  <div className="muted">{a.topic} · {a.source === "refine" ? "Refine script" : "Sent back"} · {nameOf(team, a.created_by)} · {ago(a.created_at)}
                    {a.story_id && <> · <Link href={`/scripts?story=${a.story_id}`}>Open script</Link></>}</div>
                  <q>{a.request}</q>
                  {a.change ? a.change.map((c, i) => <div key={i} className="style-change">{c.change} <span className="topic">{c.reusable ? "Learned" : "This story only"}</span></div>)
                    : <div className="muted">{a.attempts < 3 ? "Waiting to be learned" : "Couldn't be read"}</div>}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {toast && <div className="toast">{toast}</div>}
    </>
  );
}
