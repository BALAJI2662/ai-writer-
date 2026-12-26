"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { parseSections } from "@/lib/script";
import { modelLabel } from "@/lib/desk/models";
import { useReturns } from "@/lib/desk/connection";
import { LANG_LABEL, ago, inUse, type Script, type ScriptVersion } from "@/lib/types";

const COLS = "id,script_id,version,kind,request,body,body_en,model,created_by,created_at";
const KIND: Record<ScriptVersion["kind"], string> = { new: "First draft", rewrite: "Written again", refine: "Refined", edit: "Edited by hand", draft: "New draft" };
const mark = (v: ScriptVersion) => v.kind === "edit" ? ", edited" : v.kind === "draft" ? ", not checked" : "";

/** Saved versions of these scripts, newest first. Loads again whenever one of the scripts changes; fresh = that has happened. */
export function useVersions(scripts: Script[]) {
  const [supabase] = useState(createClient);
  const returns = useReturns();
  const [loaded, setLoaded] = useState<{ versions: ScriptVersion[]; stamp: string }>({ versions: [], stamp: "" });
  const ids = scripts.map((s) => s.id).join(",");
  const stamp = scripts.map((s) => `${s.id}:${s.stage}:${s.edited_at}:${s.version}`).join(",");
  useEffect(() => {
    if (!ids) return;
    let alive = true;
    supabase.from("script_versions").select(COLS).in("script_id", ids.split(",").map(Number)).order("id", { ascending: false }).limit(60)
      .then(({ data }) => { if (alive && data) setLoaded({ versions: data as ScriptVersion[], stamp }); });
    return () => { alive = false; };
  }, [supabase, ids, stamp, returns]);
  return { versions: loaded.versions, fresh: loaded.stamp === stamp };
}

/** What the version in use changed, with a button for each other version. */
export default function ScriptVersions({ versions, language, names, openId, onOpen }: {
  versions: ScriptVersion[]; language: Script["language"] | null; names: Record<string, string>;
  openId: number | null; onOpen: (id: number | null) => void;
}) {
  const latest = inUse(versions);
  if (!latest) return null;
  // A draft that was brought into use is there a second time, with the same text.
  const others = versions.filter((v, i) => v !== latest && !(v.kind === "draft" && versions.slice(0, i).some((x) => x.body === v.body)));
  if (!others.length && !latest.request) return null;
  const previous = others.find((v) => v.kind !== "draft");
  return (
    <div className="versions">
      <div className="versions-row">
        <b>{language ? `${LANG_LABEL[language]} versions` : "Versions"}</b>
        <button className={`chip ${openId === null ? "on" : ""}`} aria-pressed={openId === null} onClick={() => onOpen(null)}>In use · version {latest.version}{mark(latest)}</button>
        {others.map((v) => (
          <button key={v.id} className={`chip ${openId === v.id ? "on" : ""}`} aria-pressed={openId === v.id} title={`${KIND[v.kind]} ${ago(v.created_at)}`} onClick={() => onOpen(v.id)}>
            {v === previous ? "Previous · " : ""}version {v.version}{mark(v)}
          </button>
        ))}
      </div>
      <div className="versions-note">
        {KIND[latest.kind]} {ago(latest.created_at)}{latest.created_by && names[latest.created_by] ? ` by ${names[latest.created_by]}` : ""}
        {latest.request && <>, from this request: <q>{latest.request}</q></>}
        {!others.length && ". The version before this one was not saved. From now on every version is kept."}
      </div>
    </div>
  );
}

const sentences = (text: string) => text.split("\n").flatMap((l) => l.split(/(?<=[.!?।])\s+/)).map((s) => s.trim()).filter(Boolean);

/** Another version beside the one in use. Sentences that differ are highlighted. */
export function CompareVersions({ old, latest, language, canUse, busy, onUse, onClose }: {
  old: ScriptVersion; latest: ScriptVersion; language: Script["language"]; canUse: boolean; busy: boolean;
  onUse: () => void; onClose: () => void;
}) {
  const a = parseSections(old.body), b = parseSections(latest.body);
  const labels = [...b.map((s) => s.label), ...a.map((s) => s.label).filter((l) => !b.some((s) => s.label === l))];
  const names = [`Version ${old.version}${mark(old)}`, `Version ${latest.version} · in use`];
  const cls = language === "te" ? "te" : "";
  return (
    <section aria-label="Compare script versions">
      <div className="versions-row compare-bar">
        <span className="muted">{KIND[old.kind]} {ago(old.created_at)}{old.model ? ` · ${modelLabel(old.model)}` : ""}. Highlighted text is different.</span>
        <span className="grow" />
        <button className="btn sm" disabled={!canUse || busy} onClick={onUse}>{busy ? "Saving…" : `Use version ${old.version}`}</button>
        <button className="btn sm primary" onClick={onClose}>Back to the script</button>
      </div>
      <div className="colhead">{names.map((n) => <div key={n}>{n}</div>)}</div>
      {labels.map((label) => {
        const x = a.find((s) => s.label === label), y = b.find((s) => s.label === label);
        const inX = new Set(sentences(x?.text ?? "")), inY = new Set(sentences(y?.text ?? ""));
        return (
          <div className="sblock" key={label}>
            <div className="lab">{label}{(y ?? x)?.timing && <span>{(y ?? x)?.timing}</span>}</div>
            <div className="cols">
              <div className={`col ${cls}`} data-label={names[0]}><Marked text={x?.text ?? ""} other={inY} /></div>
              <div className={`col ${cls}`} data-label={names[1]}><Marked text={y?.text ?? ""} other={inX} /></div>
            </div>
          </div>
        );
      })}
    </section>
  );
}

function Marked({ text, other }: { text: string; other: Set<string> }) {
  if (!text) return <span className="muted">Not in this version</span>;
  return <>{text.split("\n").map((line, i) => (
    <div key={i} className={/^\s*\[.*\]\s*$/.test(line) ? "cue" : ""} style={line.trim() ? undefined : { height: 8 }}>
      {sentences(line).map((s, j) => other.has(s) ? <span key={j}>{s} </span> : <span key={j}><mark>{s}</mark> </span>)}
    </div>
  ))}</>;
}
