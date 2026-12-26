"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useMember } from "@/components/Shell";
import WriteScriptModal from "@/components/WriteScriptModal";
import ModelButton from "@/components/ModelButton";
import ScriptRevisionComposer, { type Unmet } from "@/components/ScriptRevisionComposer";
import { codex, useCodex } from "@/components/CodexDesk";
import ScriptVersions, { CompareVersions, useVersions } from "@/components/ScriptVersions";
import StoryThread from "@/components/StoryThread";
import AssignBox, { useCanWork } from "@/components/AssignBox";
import { joinSections, parseSections, plainText, withTimings, wordCount, type Section } from "@/lib/script";
import { useReturns } from "@/lib/desk/connection";
import { formatLabel, secondsFor, timeText } from "@/lib/desk/duration";
import { modelLabel, EFFORT_LABEL, type DeskModel, type DeskEffort } from "@/lib/desk/models";
import {
  LANG_LABEL, REGIONS, SCRIPT_COLS, STATUS_LABEL, ago, inUse,
  type FactCheck, type Script, type ScriptFormat, type ScriptLang, type ScriptVersion, type StoryStatus, type Verdict, type LiveScriptPreview,
} from "@/lib/types";

type StoryLite = {
  id: number; title: string; title_en: string | null; region: string; topic: string; status: StoryStatus; language: string;
  outlet_count: number; assigned_to: string | null; changes_requested_at: string | null;
};
type ChangeNote = { body: string | null; member_id: string | null; created_at: string };
type Column = { key: string; label: string; script: Script; text: string; editable: boolean; lang: ScriptLang };

const ACTIVE = ["queued", "writing", "checking"];
const stamps = (list: Pick<Script, "id" | "stage" | "updated_at">[]) => list.map((s) => `${s.id} ${s.stage} ${s.updated_at}`).sort().join();
const clean = (body: string | undefined) => joinSections(parseSections(body));
const sentence = (text: string) => text.trim().replace(/[^.!?]$/, "$&.");
const VERDICT: Record<Verdict, { icon: string; label: string; cls: string }> = {
  confirmed: { icon: "✓", label: "Confirmed", cls: "ok" },
  partly: { icon: "⚠", label: "Partly", cls: "warn" },
  not_found: { icon: "?", label: "Not in sources", cls: "warn" },
  contradicted: { icon: "✕", label: "Contradicted", cls: "bad" },
};

export default function ScriptView({ storyId }: { storyId: number }) {
  const router = useRouter();
  const [supabase] = useState(createClient);
  const me = useMember();
  const brain = useCodex();
  const [story, setStory] = useState<StoryLite | null | undefined>(undefined);
  const [scripts, setScripts] = useState<Script[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [tab, setTab] = useState<ScriptFormat | null>(null);
  const [showSecond, setShowSecond] = useState(true);
  const [reportLang, setReportLang] = useState<ScriptLang | null>(null);
  const [drafts, setDrafts] = useState<Record<number, Section[]> | null>(null);
  const [base, setBase] = useState<Record<number, Script>>({}); // the scripts as they were when editing began
  const [clash, setClash] = useState(false); // someone else saved in the meantime
  const [failed, setFailed] = useState(false);
  const returns = useReturns();
  const [modal, setModal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [preview, setPreview] = useState<LiveScriptPreview|null>(null);
  const [changeNote, setChangeNote] = useState<ChangeNote | null>(null);
  const [backOpen, setBackOpen] = useState<"send" | "done" | null>(null);
  const [backText, setBackText] = useState("");
  const [openVersion, setOpenVersion] = useState<number | null>(null);
  const { versions, fresh } = useVersions(scripts);
  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(null), 3500); };

  const fetchAll = useCallback(() => Promise.all([
    supabase.from("stories").select("id,title,title_en,region,topic,status,language,outlet_count,assigned_to,changes_requested_at").eq("id", storyId).maybeSingle(),
    supabase.from("scripts").select(SCRIPT_COLS).eq("story_id", storyId),
    supabase.from("story_activity").select("body,member_id,created_at").eq("story_id", storyId).eq("kind", "changes").order("created_at", { ascending: false }).limit(1),
  ]), [supabase, storyId]);

  useEffect(() => {
    let alive = true;
    fetchAll().then(([st, sc, ch]) => {
      if (!alive) return;
      setFailed(!!(st.error || sc.error));
      if (st.error || sc.error) return; // keep what is on screen
      if (!ch.error) setChangeNote((ch.data as ChangeNote[])[0] ?? null);
      setStory(st.data as StoryLite | null);
      setScripts((sc.data as unknown as Script[]).sort((a, b) => a.format.localeCompare(b.format) || b.language.localeCompare(a.language)));
    });
    return () => { alive = false; };
  }, [fetchAll, tick, returns]);
  useEffect(() => {
    let alive = true;
    supabase.from("team_members").select("id,name,email").then(({ data }) => {
      if (alive && data) setNames(Object.fromEntries(data.map((m) => [m.id, m.name || m.email.split("@")[0]])));
    });
    return () => { alive = false; };
  }, [supabase, returns]);

  const anyActive = scripts.some((s) => ACTIVE.includes(s.stage));
  const activeIds = scripts.filter(s=>ACTIVE.includes(s.stage)).map(s=>s.id).join(",");
  const canWork = useCanWork(story?.assigned_to);
  useEffect(()=>{
    if(!brain.owner || !activeIds)return;
    let alive=true;
    let timer:ReturnType<typeof setTimeout>;
    async function follow(){
      const r=await codex("preview",{ids:activeIds.split(",").map(Number)});
      if(!alive)return;
      setPreview(r.preview??null);
      timer=setTimeout(follow,750);
    }
    void follow();
    return()=>{alive=false;clearTimeout(timer);};
  },[brain.owner,activeIds]);
  const seen = stamps(scripts);
  useEffect(() => {
    if (drafts) return; // don't refresh under someone who is editing
    let alive = true;
    const i = setInterval(async () => {
      if (anyActive && !failed) {
        // While a script is being written, ask only whether something changed, not for every text.
        const { data, error } = await supabase.from("scripts").select("id,stage,updated_at").eq("story_id", storyId);
        if (!alive || error || stamps(data as Script[]) === seen) return;
      }
      setTick((n) => n + 1);
    }, failed ? 10000 : anyActive ? 2000 : 60000);
    return () => { alive = false; clearInterval(i); };
  }, [anyActive, drafts, failed, seen, storyId, supabase]);

  const dirty = !!drafts && Object.entries(drafts).some(([id, secs]) => joinSections(secs) !== clean(base[Number(id)]?.body));
  useEffect(() => {
    if (!dirty) return;
    const leave = (e: BeforeUnloadEvent) => e.preventDefault();
    const link = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (!a || e.button || e.ctrlKey || e.metaKey || e.shiftKey || a.getAttribute("target") === "_blank") return;
      if (!confirm("Leave without saving your changes to this script?")) { e.preventDefault(); e.stopPropagation(); }
    };
    window.addEventListener("beforeunload", leave);
    document.addEventListener("click", link, true);
    return () => { window.removeEventListener("beforeunload", leave); document.removeEventListener("click", link, true); };
  }, [dirty]);

  if (story === undefined) return <div className="content"><div className="empty">{failed ? "Couldn't load this script. Trying again…" : "Loading…"}</div></div>;
  if (story === null) return <div className="content"><div className="empty">This story is no longer on the desk. <Link href="/scripts">Back to Scripts</Link></div></div>;

  const formats = (["long", "short"] as ScriptFormat[]).filter((f) => scripts.some((s) => s.format === f));
  const fmt = tab && formats.includes(tab) ? tab : formats[0] ?? null;
  const te = scripts.find((s) => s.format === fmt && s.language === "te");
  const en = scripts.find((s) => s.format === fmt && s.language === "en");
  const primary = te ?? en ?? null;

  const cols: Column[] = [];
  if (te) cols.push({ key: "te", label: "Telugu script", script: te, text: te.body, editable: true, lang: "te" });
  if (te && en && showSecond) cols.push({ key: "en", label: "English script", script: en, text: en.body, editable: true, lang: "en" });
  if (te && !en && showSecond && te.body_en) cols.push({ key: "check", label: "English check view (translation, read-only)", script: te, text: te.body_en, editable: false, lang: "en" });
  if (!te && en) cols.push({ key: "en", label: "English script", script: en, text: en.body, editable: true, lang: "en" });

  const parsed = cols.map((c) => (drafts && c.editable && drafts[c.script.id]) ? drafts[c.script.id] : parseSections(c.text));
  const rowCount = Math.max(0, ...parsed.map((p) => p.length));
  const editing = drafts !== null;
  const canEdit = canWork && cols.some((c) => c.editable && !ACTIVE.includes(c.script.stage));
  const revisionTargets = [te, en].filter((s): s is Script => !!s && !!s.body?.trim());
  const liveTarget = preview && [te,en].find(s=>s?.id===preview.id && ACTIVE.includes(s.stage));

  const history = [te, en].filter((s): s is Script => !!s).map((s) => {
    const list = versions.filter((v) => v.script_id === s.id);
    return { script: s, list, now: inUse(list) };
  });
  const compared = editing ? undefined : history.find((h) => h.now && h.now.id !== openVersion && h.list.some((v) => v.id === openVersion));
  const oldVersion = compared?.list.find((v) => v.id === openVersion);
  // A change request that led to no new text goes back into the Refine box: no saved version has the number it was given.
  const unmet: Record<number, Unmet> = {};
  for (const { script: s, list } of history) {
    const prompt = s.script_requests?.revision_prompt;
    if (!prompt || !fresh || !list.length || ACTIVE.includes(s.stage) || list.some((v) => v.version === s.version)) continue;
    if (s.stage === "ready" && ["approved", "used"].includes(story.status)) continue; // the story went on without it
    unmet[s.id] = { prompt, seconds: s.script_requests?.seconds?.[s.format] ?? null };
  }

  const reportScript = (reportLang === "en" ? en : reportLang === "te" ? te : null) ?? primary;
  const isOwner = me?.role === "owner";

  function startEdit() {
    const d: Record<number, Section[]> = {};
    for (const c of cols) if (c.editable && !ACTIVE.includes(c.script.stage)) d[c.script.id] = parseSections(c.script.body);
    setDrafts(d);
    setBase(Object.fromEntries(scripts.map((s) => [s.id, s])));
    setClash(false);
  }
  /** Ends editing. Asks first when there are unsaved changes. */
  function stopEdit() {
    if (dirty && !confirm("Discard your changes to this script?")) return false;
    setDrafts(null); setClash(false);
    return true;
  }
  function setDraft(id: number, i: number, text: string) {
    setDrafts((d) => (d ? { ...d, [id]: d[id].map((s, j) => (j === i ? { ...s, text } : s)) } : d));
  }
  /** Saves only over the version this person was editing, so nobody's newer text is lost without notice. */
  async function saveEdit(from = base) {
    if (!drafts) return;
    setBusy(true);
    const now = { ...from };
    for (const [id, secs] of Object.entries(drafts)) {
      const s = from[Number(id)], text = joinSections(secs);
      if (!s || text === clean(s.body)) continue;
      const { data, error } = await supabase.from("scripts").update({ body: withTimings(text, s.language) }).eq("id", s.id).eq("updated_at", s.updated_at).select("id,body,updated_at");
      if (error) { setBusy(false); setBase(now); return flash("Couldn't save: " + error.message); }
      if (!data.length) { setBusy(false); setBase(now); return setClash(true); }
      now[s.id] = { ...s, ...data[0] };
    }
    setBusy(false);
    setDrafts(null); setClash(false);
    flash("Script saved");
    setTick((n) => n + 1);
  }
  /** After a clash: puts this person's text on top as the newest version. The other text stays among the versions. */
  async function saveMine() {
    const { data, error } = await supabase.from("scripts").select(SCRIPT_COLS).eq("story_id", storyId);
    if (error) return flash("Couldn't save: " + error.message);
    const latest = data as unknown as Script[];
    if (latest.some((s) => ACTIVE.includes(s.stage))) return flash("A new version is being written. Save yours when it has finished.");
    const next = Object.fromEntries(latest.map((s) => [s.id, s]));
    setBase(next); setClash(false);
    await saveEdit(next);
  }
  /** Puts another version into use. An approval was given for the text in use now, so it is taken away first. */
  async function applyVersion() {
    if (!compared || !oldVersion) return;
    setBusy(true);
    const approval = await supabase.from("stories").update({ status: "script_ready" }).eq("id", storyId).eq("status", "approved").select("id");
    if (approval.error) {
      setBusy(false);
      setTick((n) => n + 1);
      return flash(/^Only the owner/.test(approval.error.message) ? "This script is approved. Only an owner can use another version of it." : "Couldn't switch: " + approval.error.message);
    }
    const { data, error } = await supabase.from("scripts").update({ body: oldVersion.body, body_en: oldVersion.body_en })
      .eq("id", compared.script.id).eq("updated_at", compared.script.updated_at).select("id");
    setBusy(false);
    setTick((n) => n + 1);
    const gone = approval.data.length ? " The approval is taken away." : "";
    if (error) return flash("Couldn't switch: " + sentence(error.message) + gone);
    if (!data.length) return flash("Someone else just changed this script. Look at the newest version first." + gone);
    setOpenVersion(null);
    flash(`Version ${oldVersion.version} is in use now.${gone} Check facts again before you approve it.`);
  }
  async function setStatus(status: StoryStatus, msg: string) {
    const { error } = await supabase.from("stories").update({ status }).eq("id", storyId);
    if (error) return flash(error.message);
    flash(msg);
    setTick((n) => n + 1);
  }
  /** Deletes the script of one language with its saved versions. */
  async function remove(s: Script) {
    if (!confirm(`Delete this ${LANG_LABEL[s.language]} script (${formatLabel(s.format, s.target_seconds)}) and all its versions? It can't be brought back.`)) return;
    setBusy(true);
    const { error } = await supabase.rpc("delete_script", { p_id: s.id });
    setBusy(false);
    if (error) return flash("Couldn't delete: " + error.message);
    if (scripts.length === 1) return router.push("/scripts");
    flash("Script deleted"); setOpenVersion(null); setTick((n) => n + 1);
  }
  async function recheck(id: number) {
    if (!await brain.ensure()) return;
    const { data, error } = await supabase.rpc("recheck_script", { p_id: id });
    if (!error) brain.kick();
    flash(error ? error.message : String(data));
    setTick((n) => n + 1);
  }
  async function regenerate(script: Script, prompt: string, model: DeskModel, effort:DeskEffort, seconds: number | null) {
    if (!await brain.ensure()) return "Sign in to Codex on the owner's PC before regenerating.";
    const { error } = await supabase.rpc("request_script_revision_with_settings", {
      p_id: script.id, p_prompt: prompt, p_model: model, p_expected_updated_at: script.updated_at, p_effort:effort,
      ...(seconds ? { p_seconds: seconds } : {}),
    });
    if (error) { setTick(n => n + 1); return error.message; }
    setScripts(prev => prev.map(s => s.id === script.id ? { ...s, stage: "queued", error: null } : s));
    brain.kick();
    flash("Revision queued");
    setTick(n => n + 1);
    return null;
  }
  async function sendBack() {
    const { error } = backOpen === "send"
      ? await supabase.rpc("request_changes", { p_story: storyId, p_note: backText })
      : await supabase.rpc("resubmit_story", { p_story: storyId, p_note: backText });
    if (error) return flash(error.message);
    flash(backOpen === "send" ? "Sent back for changes" : "Sent for approval");
    setBackOpen(null); setBackText("");
    setTick((n) => n + 1);
  }
  function copy() {
    if (!primary) return;
    navigator.clipboard?.writeText(plainText(primary.body)).then(() => flash("Copied the script text"), () => flash("Couldn't copy"));
  }

  return (
    <>
      <div className="topbar">
        <Link className="btn sm" href="/scripts">← Scripts</Link>
        <span className="topic">{REGIONS.find((r) => r.id === story.region)?.label} · {story.topic}</span>
        <span className={`pill st-${story.status}`}>{STATUS_LABEL[story.status]}</span>
        <span className="grow" />
        <Link className="btn sm ghost" href="/">Open News desk</Link>
      </div>
      <div className="content">
        <div className="script-head">
          <h2 className={story.language === "te" ? "te" : ""}>{story.title}</h2>
        </div>
        {story.language !== "en" && story.title_en && <div className="en-sub" style={{ marginTop: -8, marginBottom: 12 }}>{story.title_en}</div>}

        {!primary ? (
          <div className="empty">
            No script for this story yet.<br />
            <div className="row" style={{ justifyContent: "center", marginTop: 12 }}>
              <button className="btn primary" onClick={() => setModal(true)}>✍️ Write script</button><ModelButton />
            </div>
          </div>
        ) : (
          <>
            <div className="toolbar">
              {formats.map((f) => (
                <button key={f} className={`chip ${fmt === f ? "on" : ""}`} onClick={() => { if (editing && !stopEdit()) return; setTab(f); setOpenVersion(null); }}>{formatLabel(f, scripts.find((s) => s.format === f)?.target_seconds)}</button>
              ))}
              <span className="grow" />
              {te && (en || te.body_en) && (
                <button className="toggle" onClick={() => setShowSecond(!showSecond)}>
                  <span className={`sw ${showSecond ? "on" : ""}`} />{en ? "Show English script" : "English check view"}
                </button>
              )}
              {editing ? (
                <>
                  <button className="btn sm" onClick={stopEdit}>Cancel</button>
                  <button className="btn sm primary" disabled={busy} onClick={() => saveEdit()}>{busy ? "Saving…" : "✓ Save changes"}</button>
                </>
              ) : (
                <button className="btn sm" disabled={!canEdit} onClick={() => { setOpenVersion(null); startEdit(); }} title={canEdit ? "" : canWork ? "Available once writing has finished" : "Locked: assigned to someone else"}>✎ Edit</button>
              )}
            </div>

            <Meta cols={cols} names={names} versions={versions} canWork={canWork} />
            {editing && clash && (
              <div className="msg err" role="alert" style={{ marginBottom: 12 }}>
                Someone else changed this script while you were editing, so your text isn&apos;t saved yet. It is still below.
                <div className="row" style={{ marginTop: 8 }}>
                  <button className="btn sm primary" disabled={busy} onClick={saveMine}>Save mine as the newest version</button>
                  <button className="btn sm" disabled={busy} onClick={() => { if (stopEdit()) setTick((n) => n + 1); }}>Show theirs</button>
                </div>
              </div>
            )}
            {!editing && history.map((h) => <ScriptVersions key={h.script.id} versions={h.list} language={history.length > 1 ? h.script.language : null} names={names}
              openId={compared?.script.id === h.script.id ? openVersion : null} onOpen={setOpenVersion} />)}
            {story.changes_requested_at && (
              <div className="changes-box">
                <div><b>✏️ Changes requested</b>{changeNote && <> by {names[changeNote.member_id ?? ""] ?? "the owner"} · {ago(changeNote.created_at)}</>}</div>
                {changeNote?.body && <div className="cmt-b">{changeNote.body}</div>}
                {canWork && !isOwner && <button className="btn sm primary" style={{ marginTop: 8 }} onClick={() => { setBackText(""); setBackOpen("done"); }}>✓ Changes done: send for approval</button>}
                {isOwner && <div className="muted" style={{ marginTop: 6, fontSize: 12.5 }}>Waiting for {story.assigned_to ? names[story.assigned_to] ?? "the assignee" : "someone"} to make the changes.</div>}
              </div>
            )}
            {(te && ACTIVE.includes(te.stage)) || (en && ACTIVE.includes(en.stage)) ? <Progress scripts={[te, en].filter(Boolean) as Script[]} /> : null}
            {history.filter((h) => h.script.stage === "failed").map((h) => (
              <div key={h.script.id} className="msg err" style={{ marginBottom: 12 }}><Failed script={h.script} versions={h.list} fresh={fresh} status={story.status} /></div>
            ))}

            <div className="script-grid">
              <div className="script-main">
                {compared?.now && oldVersion && <CompareVersions old={oldVersion} latest={compared.now} language={compared.script.language}
                  canUse={canWork && !anyActive} busy={busy} onUse={applyVersion} onClose={() => setOpenVersion(null)} />}
                {!compared && <div className={`colhead ${cols.length === 1 ? "one" : ""}`}>{cols.map((c) => <div key={c.key}>{c.label}</div>)}</div>}
                {rowCount === 0 && <div className="sblock"><div className="cols one"><div className="col muted">The script appears here as it is written…</div></div></div>}
                {!compared && Array.from({ length: rowCount }, (_, i) => {
                  const head = parsed[0][i] ?? parsed.find((p) => p[i])?.[i];
                  return (
                    <div className="sblock" key={i}>
                      <div className="lab">{head?.label}{head?.timing && <span>{head.timing}</span>}</div>
                      <div className={`cols ${cols.length === 1 ? "one" : ""}`}>
                        {cols.map((c, ci) => {
                          const sec = parsed[ci][i];
                          if (editing && c.editable && drafts?.[c.script.id]) {
                            return (
                              <div key={c.key} className="col edit" data-label={c.label}>
                                <textarea className={c.lang === "te" ? "te" : ""} value={sec?.text ?? ""} rows={Math.max(3, (sec?.text ?? "").split("\n").length + 1)}
                                  onChange={(e) => setDraft(c.script.id, i, e.target.value)} />
                              </div>
                            );
                          }
                          return <div key={c.key} data-label={c.label} className={`col ${c.lang === "te" ? "te" : ""}`}><Lines text={sec?.text ?? ""} /></div>;
                        })}
                      </div>
                    </div>
                  );
                })}
                {liveTarget && preview && <LiveDraft key={preview.id} preview={preview} language={liveTarget.language} first={!liveTarget.body?.trim()} />}
                {canWork && revisionTargets.length > 0 && (
                  <div className="revision-dock"><ScriptRevisionComposer key={fmt} scripts={revisionTargets} unmet={unmet} locked={anyActive} editing={editing} saving={busy} canEdit={canEdit}
                    onEdit={() => { startEdit(); requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".sblock .col.edit textarea")?.focus()); }} onSave={() => saveEdit()} onCancel={stopEdit} onRegenerate={regenerate} /></div>
                )}
              </div>

              <div>
                <div className="box">
                  <div className="bh"><h3>Who&apos;s working on it</h3></div>
                  <div className="bb"><AssignBox storyId={story.id} assignedTo={story.assigned_to} onChanged={(m) => { flash(m); setTick((n) => n + 1); }} /></div>
                </div>
                <Report script={reportScript} te={te} en={en} reportLang={reportScript?.language ?? null} setReportLang={setReportLang} onRecheck={canWork && !editing ? recheck : undefined} />
                <div className="box">
                  <div className="bh"><h3>Next step</h3></div>
                  <div className="bb" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {story.status === "script_ready" && (isOwner
                      ? <>
                        <button className="btn green" disabled={anyActive || editing} onClick={() => setStatus("approved", "Script approved")}>✓ Approve script</button>
                        <button className="btn" disabled={anyActive || editing} onClick={() => { setBackText(""); setBackOpen("send"); }}>✏️ Send back for changes</button>
                      </>
                      : <div className="note" style={{ margin: 0 }}>{story.changes_requested_at ? "Make the changes, then send it back for approval." : "Waiting for the owner to approve it."}</div>)}
                    {story.status === "approved" && (isOwner
                      ? <>
                        <button className="btn" disabled={editing} onClick={() => setStatus("used", "Marked as used")}>🎬 Mark as used in a video</button>
                        <button className="btn ghost sm" disabled={editing} onClick={() => { setBackText(""); setBackOpen("send"); }}>Send back for changes</button>
                        <button className="btn ghost sm" disabled={editing} onClick={() => setStatus("script_ready", "Approval removed")}>Undo approval</button>
                      </>
                      : <div className="note" style={{ margin: 0 }}>✅ Approved by the owner.</div>)}
                    {story.status === "used" && <div className="muted">Used in a video.</div>}
                    <button className="btn" onClick={copy} disabled={!primary.body}>Copy {LANG_LABEL[primary.language]} script text</button>
                    <button className="btn" disabled={anyActive || editing || !canWork} title={canWork ? "" : "Locked: assigned to someone else"} onClick={() => setModal(true)}>↻ Write again</button>
                    {[te, en].map((s) => s && (
                      <button key={s.id} className="btn ghost danger" disabled={busy || editing || !canWork || ACTIVE.includes(s.stage) || (!isOwner && ["approved", "used"].includes(story.status))} onClick={() => remove(s)}>🗑 Delete {LANG_LABEL[s.language]} script</button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
            <div className="box" style={{ marginTop: 16, maxWidth: 900 }}><div className="bb"><StoryThread storyId={story.id} refreshKey={tick} /></div></div>
          </>
        )}
      </div>
      {backOpen && (
        <div className="overlay" onClick={() => setBackOpen(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="mb"><h3 style={{ marginTop: 0 }}>{backOpen === "send" ? "Send back for changes" : "Send for approval"}</h3>
            <p className="muted" style={{ marginTop: 0 }}>{backOpen === "send"
              ? "Say what should change. It appears on the script page and in the story's comments."
              : "Optional: say what you changed."}</p>
            <textarea className="inp" rows={4} autoFocus value={backText} maxLength={4000} onChange={(e) => setBackText(e.target.value)}
              placeholder={backOpen === "send" ? "For example: shorten the hook, add the CM's statement, check the death toll." : "For example: shortened the hook and updated the toll to 42."} />
            <div className="row" style={{ justifyContent: "flex-end", marginTop: 12 }}>
              <button className="btn" onClick={() => setBackOpen(null)}>Cancel</button>
              <button className="btn primary" disabled={backOpen === "send" && !backText.trim()} onClick={sendBack}>{backOpen === "send" ? "Send back" : "Send for approval"}</button>
            </div></div>
          </div>
        </div>
      )}
      {modal && (
        <WriteScriptModal storyId={story.id} title={story.title} rewrite={scripts.length > 0}
          times={Object.fromEntries(scripts.flatMap((s) => (s.target_seconds ? [[s.format, s.target_seconds]] : [])))}
          onClose={() => setModal(false)} onStarted={() => { setModal(false); setDrafts(null); flash("Writing started"); setTick((n) => n + 1); }} />
      )}
      {toast && <div className="toast">{toast}</div>}
    </>
  );
}

function Lines({ text }: { text: string }) {
  if (!text) return <span className="muted">…</span>;
  return (
    <>
      {text.split("\n").map((line, i) =>
        /^\s*\[.*\]\s*$/.test(line) ? <div key={i} className="cue">{line.trim()}</div>
          : line.trim() === "" ? <div key={i} style={{ height: 8 }} />
          : <div key={i}>{line}</div>
      )}
    </>
  );
}

/** Why the last request failed and what is in use now. A text that was written has the number of that request among the versions. */
function Failed({ script: s, versions, fresh, status }: { script: Script; versions: ScriptVersion[]; fresh: boolean; status: StoryStatus }) {
  const lang = LANG_LABEL[s.language], why = s.error ? `: ${sentence(s.error)}` : ".";
  const now = inUse(versions), unchecked = !s.fact_check || (!!s.edited_at && s.edited_at > (s.checked_at ?? ""));
  const check = <>Use <b>Check facts again</b> before you approve it.</>;
  if (!s.body?.trim()) return <>The {lang} script couldn&apos;t be finished{why} Use <b>Write again</b> to retry.</>;
  if (s.desk_check_only) return <>The facts of the {lang} script couldn&apos;t be checked{why} The script stays as it is. {check}</>;
  if (!fresh) return <>The new {lang} version couldn&apos;t be finished{why}</>;
  if (unchecked && (!now || now.version === s.version)) return <>The {lang} draft is saved, but its facts aren&apos;t checked yet{why} {check}</>;
  const hint = (unchecked || ["new", "shortlisted"].includes(status)) && <> Use <b>Check facts again</b> before you approve a script.</>;
  if (versions.some((v) => v.version === s.version && v !== now)) return <>A new {lang} version was written, but its facts couldn&apos;t be checked{why} The earlier script and its report stay in use. The new text
    is <b>version {s.version}</b> above: open it to compare it or to use it.{hint}</>;
  return <>The new {lang} version couldn&apos;t be finished{why} The current script stays in use. Use <b>Refine script</b> to try again, or <b>Write again</b> for a new draft.{hint}</>;
}

function LiveDraft({preview,language,first}:{preview:LiveScriptPreview;language:ScriptLang;first:boolean}) {
  const [shown,setShown]=useState("");
  const bodyRef=useRef<HTMLDivElement>(null);
  const followEnd=useRef(true);
  useEffect(()=>{
    const timer=setInterval(()=>setShown(old=>{
      if(old===preview.text)return old;
      const prefix=preview.text.startsWith(old)?old:"";
      const remaining=preview.text.length-prefix.length;
      return preview.text.slice(0,prefix.length+Math.min(remaining,Math.max(4,Math.ceil(remaining/20))));
    }),35);
    return()=>clearInterval(timer);
  },[preview.text]);
  useEffect(()=>{
    if(followEnd.current&&bodyRef.current)bodyRef.current.scrollTop=bodyRef.current.scrollHeight;
  },[shown]);
  return <section className="live-draft" aria-label="Live provisional draft">
    <div className="live-draft-head"><span className="spin"/><b>{preview.phase==="writing"?"Writing the draft":"Draft received · Checking sources"}</b><span className="live-model">{modelLabel(preview.model)} · {EFFORT_LABEL[preview.effort as DeskEffort]??preview.effort}</span></div>
    <div ref={bodyRef} onScroll={e=>{const el=e.currentTarget;followEnd.current=el.scrollHeight-el.clientHeight-el.scrollTop<50;}} className={`live-draft-body ${language==="te"?"te":""}`}>
      {shown ? <>{shown}<span className="live-caret" aria-hidden="true"/></> : <span className="muted">{preview.phase==="writing"?"Preparing the script from your instructions and sources…":"Checking the new draft…"}</span>}
    </div>
    <div className="live-draft-note">{first?"Preview only. The script is saved when the check is over.":"Preview only. The current script stays in use until the check is over."}</div>
  </section>;
}

function Meta({ cols, names, versions, canWork }: { cols: Column[]; names: Record<string, string>; versions: ScriptVersion[]; canWork: boolean }) {
  const seen = new Set<number>();
  const items = cols.filter((c) => c.editable && !seen.has(c.script.id) && seen.add(c.script.id)).map((c) => {
    const s = c.script;
    const words = wordCount(s.body), read = secondsFor(words, s.language), asked = s.target_seconds;
    const off = !asked || s.stage !== "ready" || s.edited_at ? "" : read < asked * 0.85 ? "shorter" : read > asked * 1.15 ? "longer" : "";
    return (
      <span key={s.id}>
        <b>{LANG_LABEL[s.language]}</b>: {words.toLocaleString("en-IN")} words read aloud (~{timeText(s.format, read)}{asked ? `, ${timeText(s.format, asked)} asked for` : ""}) · version {inUse(versions.filter((v) => v.script_id === s.id))?.version ?? s.version}
          {off && ` · ${off} than the time asked for${canWork ? " (to change it, type the time you want under Refine script)" : ""}`}
          {s.model ? ` · ${modelLabel(s.model)}` : ""}
          {s.created_by && names[s.created_by] ? ` · requested by ${names[s.created_by]}` : ""}
        {s.edited_at ? ` · edited by ${(s.edited_by && names[s.edited_by]) || "someone"} ${ago(s.edited_at)}` : ""}
      </span>
    );
  });
  return <div className="meta">{items}</div>;
}

function Progress({ scripts }: { scripts: Script[] }) {
  return (
    <div className="progress">
      {scripts.map((s) => {
        const at = s.stage === "queued" ? 0 : s.stage === "writing" ? 1 : s.stage === "checking" ? 2 : 3;
        const steps = ["Queued · waiting for the owner’s desk", `Writing the ${LANG_LABEL[s.language]} script`, s.language === "te" ? "Checking claims and translating" : "Checking claims against sources"];
        return (
          <div key={s.id} className="prow">
            <b>{formatLabel(s.format, s.target_seconds)} · {LANG_LABEL[s.language]}</b>
            {steps.map((t, i) => (
              <span key={i} className={i < at ? "done" : i === at ? "now" : ""}>{i < at ? "✓" : i === at ? <span className="spin" /> : "○"} {t}</span>
            ))}
            {s.error && ACTIVE.includes(s.stage) && <span className="muted">Retrying after an error…</span>}
          </div>
        );
      })}
    </div>
  );
}

function Report({ script, te, en, reportLang, setReportLang, onRecheck }: {
  script: Script | null; te?: Script; en?: Script; reportLang: ScriptLang | null;
  setReportLang: (l: ScriptLang) => void; onRecheck?: (id: number) => void;
}) {
  const fc: FactCheck | null = script?.fact_check ?? null;
  const both = te && en;
  const stale = script && script.edited_at && script.checked_at && script.edited_at > script.checked_at;
  const confirmed = fc ? fc.claims.filter((c) => c.verdict === "confirmed").length : 0;
  const src = new Map((fc?.sources ?? []).map((s) => [s.n, s]));
  return (
    <div className="box">
      <div className="bh">
        <div className="row-between"><h3>Fact-check report</h3>
          {both && (
            <div className="seg mini">
              {(["te", "en"] as ScriptLang[]).map((l) => <button key={l} className={reportLang === l ? "on" : ""} onClick={() => setReportLang(l)}>{LANG_LABEL[l]}</button>)}
            </div>
          )}
        </div>
        {fc ? <p><b>{confirmed} of {fc.claims.length}</b> claims confirmed by the sources. {fc.summary}</p>
          : <p>{script && ACTIVE.includes(script.stage) ? "Runs automatically after writing." : "No report yet."}</p>}
      </div>
      {script && !ACTIVE.includes(script.stage) && script.body && (
        <div className="bb" style={{ background: "var(--amber-soft)" }}>
          {stale ? "Edited since the last check." : "Refresh the source check with Codex."}
          {onRecheck && <button className="btn sm" style={{ marginLeft: 8 }} onClick={() => onRecheck(script.id)}>Check facts again</button>}
        </div>
      )}
      {fc && (
        <div className="fc">
          {fc.claims.map((c, i) => {
            const v = VERDICT[c.verdict];
            return (
              <div key={i} className="it">
                <span className={v.cls}>{v.icon} {v.label}</span> {c.claim}
                {c.quote && <div className={`quote ${script?.language === "te" ? "te" : ""}`}>“{c.quote}”</div>}
                {c.note && <div className="why">{c.note}</div>}
                {c.sources.length > 0 && <div className="src">{c.sources.map((n) => src.get(n)?.outlet ?? `[${n}]`).join(" · ")}</div>}
              </div>
            );
          })}
          {fc.conflicts.length > 0 && (
            <div className="it" style={{ background: "#fffaf0" }}>
              <b>Sources disagree</b>
              {fc.conflicts.map((c, i) => <div key={i} className="why"><b>{c.about}:</b> {c.detail}</div>)}
            </div>
          )}
          <div className="it">
            <b>Sources read ({fc.sources.length})</b>
            {fc.sources.map((s) => (
              <div key={s.n} className="src">
                [{s.n}] <a href={s.url} target="_blank" rel="noopener noreferrer">{s.outlet}</a> · {s.full ? "article excerpt" : "headline / summary"}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
