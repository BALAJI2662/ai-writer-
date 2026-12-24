"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { LoginNotice, useCodex } from "@/components/CodexDesk";
import { DESK_MODELS, DEFAULT_EFFORT, isDeskEffort, type DeskModel, type DeskEffort } from "@/lib/desk/models";
import ThinkingSlider from "@/components/ThinkingSlider";
import { useMember } from "@/components/Shell";
import { defaultPreferences, readDeskPreferences } from "@/lib/desk/preferences";

type Fmt = "long" | "short" | "both";
type Lang = "te" | "en" | "both";

const FORMATS: [Fmt, string, string][] = [
  ["long", "Long", "8–12 min · hook, background, timeline, why it matters, other side, what's next"],
  ["short", "Short", "60 sec · 3-sec hook, 3 key facts, why it matters, punchline"],
  ["both", "Both", "Long and Short from the same research"],
];
const LANGS: [Lang, string, string][] = [
  ["te", "Telugu", "With an English check view beside it"],
  ["en", "English", "English script only"],
  ["both", "Telugu + English", "Two full scripts, one per language"],
];

export default function WriteScriptModal({ storyId, title, rewrite, onClose, onStarted }: {
  storyId: number; title: string; rewrite?: boolean; onClose: () => void; onStarted: () => void;
}) {
  const [supabase] = useState(createClient);
  const brain = useCodex();
  const member = useMember();
  const [defaults] = useState(() => (member?.role === "owner" ? readDeskPreferences(member.member_id) : null) ?? defaultPreferences);
  const [fmt, setFmt] = useState<Fmt>("both");
  const [lang, setLang] = useState<Lang>("te");
  const [model, setModel] = useState<DeskModel>(defaults.model);
  const [effort,setEffort]=useState<DeskEffort>(defaults.effort);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function go() {
    setBusy(true);
    setErr(null);
    if (!await brain.ensure()) { setBusy(false); return; }
    const { error } = await supabase.rpc("request_scripts_with_settings", {
      p_story: storyId,
      p_formats: fmt === "both" ? ["long", "short"] : [fmt],
      p_languages: lang === "both" ? ["te", "en"] : [lang],
      p_model: model,
      p_effort:effort,
    });
    setBusy(false);
    if (error) return setErr(error.message);
    brain.kick();
    onStarted();
  }

  return (
    <div className="overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="Write script">
        <div className="mh"><h3>{rewrite ? "Write the script again" : "Write script"}</h3><button className="btn ghost sm" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="mb">
          <p className="muted" style={{ marginTop: 0, lineHeight: 1.5 }}>{title}</p>
          <label className="f">Format</label>
          <div className="opts">
            {FORMATS.map(([v, l, d]) => (
              <button key={v} type="button" className={`opt ${fmt === v ? "on" : ""}`} onClick={() => setFmt(v)}><b>{l}</b><small>{d}</small></button>
            ))}
          </div>
          <label className="f">Language</label>
          <div className="opts">
            {LANGS.map(([v, l, d]) => (
              <button key={v} type="button" className={`opt ${lang === v ? "on" : ""}`} onClick={() => setLang(v)}><b>{l}</b><small>{d}</small></button>
            ))}
          </div>
          <label className="f" htmlFor="script-model">AI model</label>
          <select id="script-model" className="script-model" value={model} disabled={busy} onChange={e => { const next=e.target.value as DeskModel;setModel(next);if(!isDeskEffort(next,effort))setEffort(DEFAULT_EFFORT); }}>
            {DESK_MODELS.map(m => <option key={m.id} value={m.id}>{m.label}{m.id === defaults.model ? " (default)" : ""}</option>)}
          </select>
          <div className="modal-thinking"><ThinkingSlider model={model} effort={effort} onChange={setEffort} disabled={busy}/></div>
          <div className="note">
            The selected model will write {(fmt === "both" ? 2 : 1) * (lang === "both" ? 2 : 1)} script{fmt === "both" || lang === "both" ? "s" : ""} and check each draft against the available sources in a separate pass.
            {" "}Uses the owner’s ChatGPT allowance. The queue runs while the owner’s desk is open or Background work is on.
            {rewrite && <><br /><b>Successful rewrites replace your edits to the selected versions.</b></>}
          </div>
          <LoginNotice/>
          {err && <div className="msg err">{err}</div>}
        </div>
        <div className="mf">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={go}>{busy ? "Starting…" : "Write script"}</button>
        </div>
      </div>
    </div>
  );
}
