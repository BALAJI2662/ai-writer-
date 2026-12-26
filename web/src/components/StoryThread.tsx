"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useMember, useTeam } from "@/components/Shell";
import { useReturns } from "@/lib/desk/connection";
import { formatLabel } from "@/lib/desk/duration";
import { FORMAT_LABEL, LANG_LABEL, STATUS_LABEL, ago, nameOf, type Activity, type ScriptFormat, type ScriptLang, type StoryStatus, type TeamMember } from "@/lib/types";

const unsent = new Map<number, string>(); // comments typed but not posted yet, by story

/** Comments and history of one story, newest at the bottom, with a box to add a comment. */
export default function StoryThread({ storyId, refreshKey = 0 }: { storyId: number; refreshKey?: number }) {
  const [supabase] = useState(createClient);
  const me = useMember();
  const team = useTeam();
  const [loaded, setLoaded] = useState<{ storyId: number; rows: Activity[] } | null>(null);
  const [onlyComments, setOnlyComments] = useState(false);
  const [text, setText] = useState(() => unsent.get(storyId) ?? "");
  const [failed, setFailed] = useState(false);
  const returns = useReturns();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    supabase.from("story_activity").select("*").eq("story_id", storyId).order("created_at", { ascending: false }).limit(300)
      .then(({ data, error }) => {
        if (!alive) return;
        setFailed(!!error);
        if (data) setLoaded({ storyId, rows: (data as Activity[]).reverse() });
      });
    return () => { alive = false; };
  }, [supabase, storyId, tick, refreshKey, returns]);
  useEffect(() => { const i = setInterval(() => setTick((n) => n + 1), 20000); return () => clearInterval(i); }, []);

  const rows = loaded?.storyId === storyId ? loaded.rows : null;
  const shown = (rows ?? []).filter((r) => !onlyComments || r.kind === "comment" || r.kind === "changes" || r.kind === "resubmit");
  const comments = (rows ?? []).filter((r) => r.kind === "comment").length;

  function write(t: string) {
    setText(t);
    if (t.trim()) unsent.set(storyId, t); else unsent.delete(storyId);
  }
  async function post() {
    if (!text.trim()) return;
    setBusy(true); setErr(null);
    const { error } = await supabase.rpc("add_comment", { p_story: storyId, p_body: text });
    setBusy(false);
    if (error) return setErr(error.message);
    write("");
    setTick((n) => n + 1);
  }
  async function remove(id: number) {
    if (!window.confirm("Delete this comment for everyone?")) return;
    const { error } = await supabase.rpc("delete_comment", { p_id: id });
    if (error) return setErr(error.message);
    setTick((n) => n + 1);
  }

  return (
    <div className="thread">
      <div className="row-between" style={{ marginBottom: 8 }}>
        <h4 style={{ margin: 0 }}>Comments{comments ? ` (${comments})` : ""} &amp; history</h4>
        <button className="toggle" onClick={() => setOnlyComments(!onlyComments)}>
          <span className={`sw ${onlyComments ? "on" : ""}`} />Comments only
        </button>
      </div>
      {rows === null ? <div className="muted">{failed ? "Couldn't load the comments. Trying again…" : "Loading…"}</div> : shown.length === 0 ? (
        <div className="muted" style={{ fontSize: 13 }}>Nothing yet. Leave a note for the team below.</div>
      ) : (
        <div className="events">
          {shown.map((r) => {
            const who = actor(r, team);
            const mine = r.member_id && r.member_id === me?.member_id;
            if (r.kind === "comment" || r.kind === "changes" || r.kind === "resubmit") {
              return (
                <div key={r.id} className={`cmt ${r.kind}`}>
                  <div className="cmt-h">
                    <span className="avatar sm">{who[0]?.toUpperCase()}</span>
                    <b>{who}</b>
                    {r.kind === "changes" && <span className="pill st-shortlisted">Asked for changes</span>}
                    {r.kind === "resubmit" && <span className="pill st-script_ready">Changes done</span>}
                    <span className="muted">{ago(r.created_at)}</span>
                    {r.kind === "comment" && (mine || me?.role === "owner") && (
                      <button className="linkbtn del" title="Delete comment" onClick={() => remove(r.id)}>Delete</button>
                    )}
                  </div>
                  {r.body ? <div className="cmt-b">{r.body}</div> : r.kind === "resubmit" && <div className="cmt-b muted">Sent the script back for approval.</div>}
                </div>
              );
            }
            return <div key={r.id} className="ev"><span>{icon(r)}</span><span><b>{who}</b> {describe(r)}</span><span className="muted">{ago(r.created_at)}</span></div>;
          })}
        </div>
      )}
      <div className="cmt-new">
        <textarea className="inp" rows={2} placeholder="Write a comment for the team…" value={text} maxLength={4000}
          onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) post(); }} />
        <div className="row-between" style={{ marginTop: 6 }}>
          <span className="muted keys" style={{ fontSize: 12 }}>Ctrl + Enter to post</span>
          <button className="btn sm primary" disabled={busy || !text.trim()} onClick={post}>{busy ? "Posting…" : "Post comment"}</button>
        </div>
        {err && <div className="msg err" style={{ marginTop: 8 }}>{err}</div>}
      </div>
    </div>
  );
}

function actor(r: Activity, team: TeamMember[]) {
  if (r.member_id) return nameOf(team, r.member_id);
  if (r.actor_name) return r.actor_name.endsWith("(WhatsApp)") ? r.actor_name : `${r.actor_name} (Telegram)`;
  return "Desk";
}

function icon(r: Activity) {
  if (r.kind === "assign") return "👤";
  if (r.kind === "script") return "✍️";
  if (r.kind === "edit") return "✎";
  const to = r.meta.to as StoryStatus;
  return to === "approved" ? "✅" : to === "used" ? "🎬" : to === "ignored" ? "🚫" : to === "script_ready" ? "📝" : "•";
}

function describe(r: Activity): string {
  const m = r.meta as Record<string, string | string[] | null>;
  switch (r.kind) {
    case "status": {
      const to = m.to as StoryStatus;
      if (to === "shortlisted") return m.from === "ignored" ? "restored and shortlisted the story" : "shortlisted the story";
      if (to === "new") return m.from === "ignored" ? "restored the story" : "moved it back to New";
      if (to === "ignored") return "ignored the story";
      if (to === "script_ready") return r.member_id || r.actor_name ? "marked the script ready" : "finished writing the script";
      if (to === "approved") return "approved the script";
      if (to === "used") return "marked it as used in a video";
      return `moved it to ${STATUS_LABEL[to] ?? to}`;
    }
    case "assign": {
      if (!m.to) return m.from === r.member_id ? "stopped working on this story" : `removed ${m.from_name ?? "the assignee"} from the story`;
      if (m.to === r.member_id) return "took the story";
      return `assigned the story to ${m.to_name ?? "someone"}`;
    }
    case "script": {
      const times = (r.meta as { seconds?: Partial<Record<ScriptFormat, number>> | null }).seconds;
      const f = ((m.formats as string[]) ?? []).map((x) => formatLabel(x as ScriptFormat, times?.[x as ScriptFormat]).replace(" ·", "")).join(" + ");
      const l = ((m.languages as string[]) ?? []).map((x) => LANG_LABEL[x as ScriptLang] ?? x).join(" + ");
      if ((r.meta as { deleted?: boolean }).deleted) return `deleted the script: ${f} · ${l}`;
      return `asked for ${m.refine ? "changes to the script" : "a script"}: ${f} · ${l}`;
    }
    case "edit": return `edited the ${FORMAT_LABEL[m.format as ScriptFormat]?.split(" ·")[0] ?? ""} ${LANG_LABEL[m.language as ScriptLang] ?? ""} script`;
    default: return "";
  }
}
