"use client";

import { useState, type FormEvent } from "react";
import { DESK_MODELS, DEFAULT_EFFORT, isDeskEffort, type DeskModel, type DeskEffort } from "@/lib/desk/models";
import { formatLabel, secondsFor, timeText } from "@/lib/desk/duration";
import { wordCount } from "@/lib/script";
import { LANG_LABEL, type Script } from "@/lib/types";
import ThinkingSlider from "@/components/ThinkingSlider";
import { TimeInput } from "@/components/TimePicker";
import { useMember } from "@/components/Shell";
import { chosenPreferences } from "@/lib/desk/preferences";

/** A request that was sent but led to no new text. seconds = the new time it asked for. */
export type Unmet = { prompt: string; seconds: number | null };

export default function ScriptRevisionComposer({ scripts, unmet, locked, editing, saving, canEdit, onEdit, onSave, onCancel, onRegenerate }: {
  scripts: Script[];
  unmet: Record<number, Unmet>;
  locked: boolean;
  editing: boolean;
  saving: boolean;
  canEdit: boolean;
  onEdit: () => void;
  onSave: () => Promise<void>;
  onCancel: () => void;
  onRegenerate: (script: Script, prompt: string, model: DeskModel, effort:DeskEffort, seconds: number | null) => Promise<string | null>;
}) {
  const member = useMember();
  const [defaults] = useState(() => chosenPreferences(member?.member_id));
  const [scriptId, setScriptId] = useState<number | null>(null); // null = not chosen yet, and nothing typed for it
  const script = scripts.find(s => s.id === scriptId) ?? scripts.find(s => unmet[s.id]) ?? scripts[0];
  const [model, setModel] = useState<DeskModel>(defaults.model);
  const [effort,setEffort]=useState<DeskEffort>(defaults.effort);
  const back = unmet[script.id];
  const [typed, setTyped] = useState<string | null>(null); // null = nothing typed since the last request was sent
  const prompt = typed ?? (back && !(back.seconds && /^Change the length to [0-9.]+ (sec|min)\.$/.test(back.prompt)) ? back.prompt : "");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disabled = locked || sending || editing;
  // The time it was written for. When it clearly takes another time to read, that time, rounded to 5 seconds or half a minute.
  const step = script.format === "short" ? 5 : 30, read = secondsFor(wordCount(script.body), script.language);
  const asked = back?.seconds ? null : script.target_seconds;
  const present = asked && Math.abs(read / asked - 1) <= 0.15 ? asked : Math.round(read / step) * step;
  const [time, setTime] = useState<{ id: number; seconds: number } | null>(null);
  const chosen = time?.id === script.id ? time.seconds : back?.seconds ?? null;
  const seconds = chosen !== present ? chosen : null; // null = keep the length
  const ready = !!prompt.trim() || seconds !== null;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (disabled || !ready) return;
    setSending(true);
    setError(null);
    try {
      const message = await onRegenerate(script, prompt.trim() || `Change the length to ${timeText(script.format, seconds!)}.`, model, effort, seconds);
      if (message) setError(message); else { setTyped(null); setTime(null); }
    } catch {
      setError("Could not queue the revision. Try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="revision-section" aria-label="Edit or regenerate script">
      <div className="revision-heading">
        <div><h3>Refine script</h3><span>{formatLabel(script.format, script.target_seconds)} · {LANG_LABEL[script.language]}</span></div>
        {editing ? <div className="revision-manual"><button className="btn sm" disabled={saving} onClick={onCancel}>Cancel</button><button className="btn sm primary" disabled={saving} onClick={onSave}>{saving ? "Saving…" : "Save changes"}</button></div>
          : <button className="btn sm ghost" onClick={onEdit} disabled={!canEdit || locked || sending}>Edit text</button>}
      </div>
      {/* noValidate: the time shown can be under the shortest or over the longest one, and that must not stop a request. */}
      <form className="revision-composer" onSubmit={submit} noValidate>
        <textarea aria-label="Instructions for revising the script" rows={2} maxLength={4000}
          placeholder="Ask AI to refine your script…"
          value={prompt} disabled={disabled} onChange={e => { setTyped(e.target.value); setScriptId(script.id); setError(null); }}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault(); e.currentTarget.form?.requestSubmit();
            }
          }} />
        <div className="revision-controls">
          {scripts.length > 1 && <select className="revision-select" aria-label="Script language to revise" value={script.id} disabled={disabled} onChange={e => {
            const target = scripts.find(s => s.id === Number(e.target.value));
            if (target) setScriptId(target.id);
          }}>{scripts.map(s => <option key={s.id} value={s.id}>{LANG_LABEL[s.language]}</option>)}</select>}
          <label className="revision-time">Time <TimeInput key={script.id} format={script.format} seconds={seconds ?? present} disabled={disabled}
            label="New time for this script" onChange={(s) => { setTime({ id: script.id, seconds: s }); setScriptId(script.id); }} /></label>
          <span className="revision-spacer" />
          <select className="revision-select" aria-label="AI model for revision" value={model} disabled={disabled} onChange={e => {const next=e.target.value as DeskModel;setModel(next);if(!isDeskEffort(next,effort))setEffort(DEFAULT_EFFORT);}}>
            {DESK_MODELS.map(m => <option value={m.id} key={m.id}>{m.label}</option>)}
          </select>
          <ThinkingSlider model={model} effort={effort} onChange={setEffort} disabled={disabled}/>
          <button className="revision-send" type="submit" aria-label="Regenerate script" title="Regenerate script" disabled={disabled || !ready}>{sending || locked ? <span className="spin" /> : <span aria-hidden="true">↑</span>}</button>
        </div>
      </form>
      {error ? <p className="revision-feedback error" role="alert">{error}</p>
        : <p className="revision-feedback" role="status">{editing ? "Save or cancel your manual edits before regenerating." : locked ? "Revisions will be available when writing and checking are complete."
          : back && ready && typed === null && time?.id !== script.id ? "The last request failed, so it is back here. Send it again when you are ready."
          : seconds !== null ? `The new version will be written for ${timeText(script.format, seconds)}.`
          : script.fact_check ? "Writes a new version and checks its facts. The current script stays in use until that check is done."
          : "Writes a new version and checks its facts. The current text is kept among the versions."}</p>}
    </section>
  );
}
