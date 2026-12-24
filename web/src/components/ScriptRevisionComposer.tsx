"use client";

import { useState, type FormEvent } from "react";
import { DEFAULT_MODEL, DESK_MODELS, DEFAULT_EFFORT, isDeskModel, isDeskEffort, type DeskModel, type DeskEffort } from "@/lib/desk/models";
import { FORMAT_LABEL, LANG_LABEL, type Script } from "@/lib/types";
import ThinkingSlider from "@/components/ThinkingSlider";
import { useMember } from "@/components/Shell";
import { defaultPreferences, readDeskPreferences } from "@/lib/desk/preferences";

function initialModel(script: Script): DeskModel {
  const id = script.model?.replace(/^codex\s*\/\s*/, "");
  return isDeskModel(id) ? id : DEFAULT_MODEL;
}

export default function ScriptRevisionComposer({ scripts, locked, editing, saving, canEdit, onEdit, onSave, onCancel, onRegenerate }: {
  scripts: Script[];
  locked: boolean;
  editing: boolean;
  saving: boolean;
  canEdit: boolean;
  onEdit: () => void;
  onSave: () => Promise<void>;
  onCancel: () => void;
  onRegenerate: (script: Script, prompt: string, model: DeskModel, effort:DeskEffort) => Promise<string | null>;
}) {
  const member = useMember();
  const [defaults] = useState(() => member?.role === "owner" ? readDeskPreferences(member.member_id) ?? defaultPreferences : null);
  const [scriptId, setScriptId] = useState(scripts[0].id);
  const script = scripts.find(s => s.id === scriptId) ?? scripts[0];
  const [model, setModel] = useState<DeskModel>(() => defaults?.model ?? initialModel(script));
  const [effort,setEffort]=useState<DeskEffort>(defaults?.effort ?? DEFAULT_EFFORT);
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disabled = locked || sending || editing;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (disabled || !prompt.trim()) return;
    setSending(true);
    setError(null);
    try {
      const message = await onRegenerate(script, prompt.trim(), model, effort);
      if (message) setError(message);
    } catch {
      setError("Could not queue the revision. Try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="revision-section" aria-label="Edit or regenerate script">
      <div className="revision-heading">
        <div><h3>Refine script</h3><span>{FORMAT_LABEL[script.format]} · {LANG_LABEL[script.language]}</span></div>
        {editing ? <div className="revision-manual"><button className="btn sm" disabled={saving} onClick={onCancel}>Cancel</button><button className="btn sm primary" disabled={saving} onClick={onSave}>{saving ? "Saving…" : "Save changes"}</button></div>
          : <button className="btn sm ghost" onClick={onEdit} disabled={!canEdit || locked || sending}>Edit text</button>}
      </div>
      <form className="revision-composer" onSubmit={submit}>
        <textarea aria-label="Instructions for revising the script" rows={2} maxLength={4000}
          placeholder="Ask AI to refine your script…"
          value={prompt} disabled={disabled} onChange={e => { setPrompt(e.target.value); setError(null); }}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault(); e.currentTarget.form?.requestSubmit();
            }
          }} />
        <div className="revision-controls">
          {scripts.length > 1 && <select className="revision-select" aria-label="Script language to revise" value={script.id} disabled={disabled} onChange={e => {
            const target = scripts.find(s => s.id === Number(e.target.value));
            if (target) { setScriptId(target.id);const next=defaults?.model ?? initialModel(target);setModel(next);if(!isDeskEffort(next,effort))setEffort(DEFAULT_EFFORT); }
          }}>{scripts.map(s => <option key={s.id} value={s.id}>{LANG_LABEL[s.language]}</option>)}</select>}
          <span className="revision-spacer" />
          <select className="revision-select" aria-label="AI model for revision" value={model} disabled={disabled} onChange={e => {const next=e.target.value as DeskModel;setModel(next);if(!isDeskEffort(next,effort))setEffort(DEFAULT_EFFORT);}}>
            {DESK_MODELS.map(m => <option value={m.id} key={m.id}>{m.label}</option>)}
          </select>
          <ThinkingSlider model={model} effort={effort} onChange={setEffort} disabled={disabled}/>
          <button className="revision-send" type="submit" aria-label="Regenerate script" title="Regenerate script" disabled={disabled || !prompt.trim()}>{sending || locked ? <span className="spin" /> : <span aria-hidden="true">↑</span>}</button>
        </div>
      </form>
      {error ? <p className="revision-feedback error" role="alert">{error}</p>
        : <p className="revision-feedback" role="status">{editing ? "Save or cancel your manual edits before regenerating." : locked ? "Revisions will be available when writing and checking are complete." : "Regenerates the selected script and checks it again. Your previous draft stays until the revision succeeds."}</p>}
    </section>
  );
}
