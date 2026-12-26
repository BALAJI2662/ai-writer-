"use client";

import { useEffect, useState } from "react";
import { codex } from "@/components/CodexDesk";
import { ModelPicker } from "@/components/ModelButton";
import { useMember } from "@/components/Shell";
import { createClient } from "@/lib/supabase/client";
import type { DeskSettings } from "@/lib/types";

const SCORES = [[5, "5+ a lot of news"], [6, "6+"], [7, "7+ recommended"], [8, "8+"], [9, "9+ only the biggest"]] as const;
const DAYS = Array.from({ length: 13 }, (_, i) => i + 2); // the collector takes in news of the last 2 days, so less would bring it straight back
const HERE = "in this tab and language, from the last 48 hours."; // where the list and the search look
type Status = { waiting: number; checked: number; background: boolean };

/** The owner's choices: what the desk shows, what happens to the other news, and whether Codex checks news by itself. */
export default function ReviewBar({ settings: saved, refreshKey, onChanged }: { settings: DeskSettings; refreshKey: number; onChanged: (s: DeskSettings) => void }) {
  const [supabase] = useState(createClient);
  const isOwner = useMember()?.role === "owner";
  const [status, setStatus] = useState<Status | null>(null);
  const [paused, setPaused] = useState("");
  const [askingWeek, setAskingWeek] = useState<{ days: number; news: number; scripted: number } | null>(null);
  const [asking, setAsking] = useState<{ min: number; stories: number; empty: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState<Partial<DeskSettings>>({}); // shown at once, while it is being saved
  const settings = { ...saved, ...saving };
  const { codex_auto: auto, top_only: topOnly, top_min: min, delete_other: deleteOther, weekly_clear: week, clear_days: days } = settings;

  useEffect(() => {
    if (!isOwner || !auto) return;
    let alive = true;
    supabase.rpc("desk_review_status").then(({ data }) => { if (alive && data) setStatus(data as Status); });
    codex("usage").then((r) => { if (alive) setPaused(r.note ?? ""); });
    return () => { alive = false; };
  }, [supabase, isOwner, auto, refreshKey]);

  async function save(patch: Partial<DeskSettings>) {
    setBusy(true); setError(""); setSaving(patch);
    const { error } = await supabase.from("alert_settings").update(patch).eq("id", 1);
    setBusy(false); setAsking(null); setAskingWeek(null); setSaving({});
    if (error) setError("Couldn't save: " + error.message); else onChanged({ ...saved, ...patch });
  }
  /** Deleting can't be undone, so the owner first sees how much would go. Also when a higher score would delete more than before. */
  async function askDelete(score: number) {
    setBusy(true); setError("");
    const { data, error } = await supabase.rpc("desk_other_news", { p_min: score });
    setBusy(false);
    const count = data as { stories: number; empty: number } | null;
    if (error || typeof count?.stories !== "number") return setError("Couldn't count the news. Nothing was changed. Try again.");
    setAsking({ min: score, stories: count.stories, empty: count.empty });
  }
  async function askWeek(days: number) {
    setBusy(true); setError("");
    const { data, error } = await supabase.rpc("desk_old_news", { p_days: days });
    setBusy(false);
    const count = data as { news: number; scripted: number } | null;
    if (error || typeof count?.news !== "number") return setError("Couldn't count the news. Nothing was changed. Try again.");
    setAskingWeek({ days, ...count });
  }
  /** Fewer days delete more, so that is asked again. */
  function chooseDays(n: number) {
    setAskingWeek(null);
    if (week && n < days) askWeek(n); else save({ clear_days: n });
  }
  const chooseScore = (score: number) => deleteOther && score > min ? askDelete(score) : save({ top_min: score });
  async function background() {
    setBusy(true); setError("");
    const r = await codex("worker-on");
    setBusy(false);
    if (r.error) setError(r.error); else setStatus((s) => s && { ...s, background: true });
  }

  if (!isOwner) return topOnly ? <div className="autobar note">Showing top news only: {min} or more out of 10 for importance, trend or viral interest. Search also finds lower scores, {HERE}</div> : null;
  return (
    <div className="autobar">
      <div className="row">
        <Switch on={topOnly} label="Top news only" disabled={busy} onClick={() => save({ top_only: !topOnly })} />
        {(topOnly || deleteOther) && (
          <select className="inp" aria-label="Lowest score that counts as top news" value={min} disabled={busy} onChange={(e) => chooseScore(Number(e.target.value))}>
            {SCORES.map(([n, label]) => <option key={n} value={n}>{label}</option>)}
          </select>
        )}
        <div className="other" role="group" aria-label="Other news">
          <span>Other news</span>
          <span className="seg mini">
            <button type="button" className={deleteOther ? "" : "on"} aria-pressed={!deleteOther} disabled={busy} onClick={() => { setAsking(null); if (deleteOther) save({ delete_other: false }); }}>Keep</button>
            <button type="button" className={deleteOther ? "on" : ""} aria-pressed={deleteOther} disabled={busy} onClick={() => { if (!deleteOther) askDelete(min); }}>Delete</button>
          </span>
        </div>
        <div className="other">
          <Switch on={week} label="Delete old news after" disabled={busy} onClick={() => { if (week) save({ weekly_clear: false }); else askWeek(days); }} />
          <select className="inp" aria-label="Days until news is deleted" value={askingWeek?.days ?? days} disabled={busy} onChange={(e) => chooseDays(Number(e.target.value))}>
            {DAYS.map((n) => <option key={n} value={n}>{n} days</option>)}
          </select>
        </div>
        <div className="other">
          <Switch on={auto} label="Codex auto-review" disabled={busy} onClick={() => save({ codex_auto: !auto })} />
          <ModelPicker small value={settings.auto_review_model} label="AI model for Codex auto-review" disabled={busy} onChange={(m) => save({ auto_review_model: m })} />
        </div>
      </div>
      <div className="note">
        {topOnly ? `Showing news that scores ${min} or more out of 10. Search also finds lower scores, ${HERE} ` : `Showing news with any score, ${HERE} `}
        {deleteOther ? `Other news (under ${min} out of 10) is deleted for good 2 days after it was last reported. ` : !week && `Other news (under ${min} out of 10) is kept for 14 days. `}
        {week && `News without a script is deleted for good ${days} days after it came in, and stories with a script 15 days after the last change to the script. `}
        {!auto ? "Codex checks a story only when you ask." : paused || (status
          ? `Codex has checked ${status.checked.toLocaleString("en-IN")} recent stories, ${status.waiting.toLocaleString("en-IN")} waiting.` : "Codex checks new stories by itself.")}
        {auto && !paused && status && (status.background ? " It works in the background." : <> It works while a desk page is open. <button type="button" className="linkbtn" disabled={busy} onClick={background}>Keep it running in the background</button></>)}

      </div>
      {error && <div className="msg err" role="alert">{error}</div>}
      {askingWeek && (
        <div className="ai-switch-confirm" role="group" aria-label="Delete old news?">
          <strong>Delete news after {askingWeek.days} days?</strong>
          <p>News without a script is <b>deleted for good</b> {askingWeek.days} days after it came in, also when it was shortlisted or commented on. Stories with a script are deleted, with the script, 15 days after the last change to the script.</p>
          <p>Right now that is {askingWeek.news.toLocaleString("en-IN")} stories without a script and {askingWeek.scripted.toLocaleString("en-IN")} with a script. They go within the next few hours and don&apos;t come back. The learned writing style and the change requests stay.</p>
          <div className="row">
            <button type="button" className="btn" disabled={busy} onClick={() => setAskingWeek(null)}>Cancel</button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => save({ weekly_clear: true, clear_days: askingWeek.days })}>Delete after {askingWeek.days} days</button>
          </div>
        </div>
      )}
      {asking && (
        <div className="ai-switch-confirm" role="group" aria-label="Delete other news?">
          <strong>Delete other news?</strong>
          <p>News that scores under {asking.min} out of 10, and news you ignored, will be <b>deleted for good</b> 2 days after it was last reported. Right now that is {asking.stories.toLocaleString("en-IN")} stories{asking.empty > 0 && <> and {asking.empty.toLocaleString("en-IN")} empty entries</>}, which go within the next few hours.</p>
          <p>Stories you shortlist, assign, comment on or write scripts for are kept. You can choose Keep again at any time, but deleted news doesn&apos;t come back.</p>
          <div className="row">
            <button type="button" className="btn" disabled={busy} onClick={() => setAsking(null)}>{deleteOther ? "Cancel" : "Keep other news"}</button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => save({ delete_other: true, top_min: asking.min })}>Delete other news</button>
          </div>
        </div>
      )}
    </div>
  );
}

export function Switch({ on, label, disabled, onClick }: { on: boolean; label: string; disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" className="toggle" role="switch" aria-checked={on} disabled={disabled} onClick={onClick}>
      <span className={`sw ${on ? "on" : ""}`} />{label}
    </button>
  );
}
