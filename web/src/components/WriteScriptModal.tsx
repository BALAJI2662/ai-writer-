"use client";

import { Fragment, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { LoginNotice, useCodex } from "@/components/CodexDesk";
import { DESK_MODELS, DEFAULT_EFFORT, isDeskEffort, type DeskModel, type DeskEffort } from "@/lib/desk/models";
import { outline, wordsFor } from "@/lib/desk/duration";
import ThinkingSlider from "@/components/ThinkingSlider";
import TimePicker, { savedTimes, saveTimes } from "@/components/TimePicker";
import { useMember } from "@/components/Shell";
import { chosenPreferences } from "@/lib/desk/preferences";
import { LANG_LABEL, type ScriptFormat, type ScriptLang } from "@/lib/types";

type Fmt = "long" | "short" | "both";
type Lang = "te" | "en" | "both";

const FORMATS: [Fmt, string, string][] = [
  ["long", "Long", "A full video, 2 to 30 minutes"],
  ["short", "Short", "Shorts and Reels, 15 seconds to 3 minutes"],
  ["both", "Both", "Long and Short from the same research"],
];
const LANGS: [Lang, string, string][] = [
  ["te", "Telugu", "With an English check view beside it"],
  ["en", "English", "English script only"],
  ["both", "Telugu + English", "Two full scripts, one per language"],
];

export default function WriteScriptModal({ storyId, title, rewrite, times: known, onClose, onStarted }: {
  storyId: number; title: string; rewrite?: boolean; times?: Partial<Record<ScriptFormat, number>>; onClose: () => void; onStarted: () => void;
}) {
  const [supabase] = useState(createClient);
  const brain = useCodex();
  const member = useMember();
  const [defaults] = useState(() => chosenPreferences(member?.member_id));
  const [fmt, setFmt] = useState<Fmt>("both");
  const [lang, setLang] = useState<Lang>("te");
  const [times, setTimes] = useState(() => ({ ...savedTimes(), ...known }));
  const formats: ScriptFormat[] = fmt === "both" ? ["long", "short"] : [fmt];
  const languages: ScriptLang[] = lang === "both" ? ["te", "en"] : [lang];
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
      p_formats: formats,
      p_languages: languages,
      p_model: model,
      p_effort:effort,
      p_seconds: Object.fromEntries(formats.map((f) => [f, times[f]])),
    });
    setBusy(false);
    if (error) return setErr(error.message);
    saveTimes(times);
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
          {formats.map((f) => (
            <Fragment key={f}>
              <label className="f">{fmt === "both" ? `Time for the ${f === "long" ? "Long" : "Short"}` : "Time"}</label>
              <TimePicker format={f} seconds={times[f]} disabled={busy} onChange={(s) => setTimes((t) => ({ ...t, [f]: s }))}
                note={`About ${languages.map((l) => `${wordsFor(times[f], l).toLocaleString("en-IN")} ${LANG_LABEL[l]}`).join(" or ")} words read aloud. Covers: ${outline(f, times[f])}.`} />
            </Fragment>
          ))}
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
            If the reports hold too few facts for the time you choose, the script is shorter instead of padded.
            {" "}The selected model will write {formats.length * languages.length} script{fmt === "both" || lang === "both" ? "s" : ""} and check each draft against the available sources in a separate pass.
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
