"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import WriteScriptModal from "@/components/WriteScriptModal";
import ModelButton from "@/components/ModelButton";
import { useCanWork } from "@/components/AssignBox";
import { useTeam } from "@/components/Shell";
import { useReturns } from "@/lib/desk/connection";
import { REGIONS, STORY_COLS, ago, nameOf, type Activity, type Region, type Story } from "@/lib/types";

type Picked = { by: string | null; name: string | null; at: string };

/** Every shortlisted story, from all regions, however old. They stay until a script is written or someone removes them. */
export default function ShortlistedPage() {
  const [supabase] = useState(createClient);
  const router = useRouter();
  const [region, setRegion] = useState<Region | "all">("all");
  const [stories, setStories] = useState<Story[] | null>(null);
  const [picked, setPicked] = useState<Record<number, Picked>>({});
  const [writeFor, setWriteFor] = useState<Story | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(null), 3000); };

  const load = useCallback(async () => {
    const { data, error: failed } = await supabase.from("stories").select(STORY_COLS).eq("status", "shortlisted")
      .order("importance", { ascending: false, nullsFirst: false }).order("last_seen_at", { ascending: false }).limit(200);
    if (failed) return setError(true);
    const list = (data as Story[] | null) ?? [];
    setError(false);
    setStories(list);
    if (!list.length) return;
    const { data: log } = await supabase.from("story_activity").select("*").eq("kind", "status")
      .in("story_id", list.map((s) => s.id)).order("created_at", { ascending: true }).limit(1000);
    const next: Record<number, Picked> = {};
    for (const a of (log as Activity[] | null) ?? []) if (a.meta?.to === "shortlisted") next[a.story_id] = { by: a.member_id, name: a.actor_name, at: a.created_at };
    setPicked(next);
  }, [supabase]);
  const returns = useReturns();
  useEffect(() => {
    const first = setTimeout(load, 0), i = setInterval(load, 60000);
    return () => { clearTimeout(first); clearInterval(i); };
  }, [load, returns]);

  async function remove(s: Story) {
    const { error: failed } = await supabase.from("stories").update({ status: "new" }).eq("id", s.id);
    flash(failed ? "Couldn't update: " + failed.message : "Removed from shortlist");
    void load();
  }

  const shown = (stories ?? []).filter((s) => region === "all" || s.region === region);
  return (
    <>
      <div className="topbar">
        <h2>Shortlisted</h2>
        <div className="tabs">
          {[{ id: "all" as const, label: "All" }, ...REGIONS].map((r) => (
            <button key={r.id} className={region === r.id ? "on" : ""} onClick={() => setRegion(r.id)}>
              {r.label}<span className="n">{(stories ?? []).filter((s) => r.id === "all" || s.region === r.id).length}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="content work">
        {error && <div className="msg err" role="status" style={{ marginTop: 0, marginBottom: 14 }}>Couldn&apos;t load the shortlist. Check your connection.</div>}
        {stories === null ? <div className="empty">{error ? "" : "Loading…"}</div> : shown.length === 0 ? (
          <div className="empty">{region === "all" ? <>Nothing shortlisted yet.<br />On the News desk, open a story and click Shortlist.</> : "Nothing shortlisted in this region."}</div>
        ) : (
          <div className="box"><div className="bb" style={{ padding: 0 }}>
            {shown.map((s) => <Item key={s.id} s={s} picked={picked[s.id]} onWrite={() => setWriteFor(s)} onRemove={() => remove(s)} />)}
          </div></div>
        )}
        <div className="note">Stories stay here until you write a script or remove them. After that, find the script under Scripts.</div>
      </div>
      {toast && <div className="toast">{toast}</div>}
      {writeFor && (
        <WriteScriptModal storyId={writeFor.id} title={writeFor.title} onClose={() => setWriteFor(null)}
          onStarted={() => router.push(`/scripts?story=${writeFor.id}`)} />
      )}
    </>
  );
}

function Item({ s, picked, onWrite, onRemove }: { s: Story; picked?: Picked; onWrite: () => void; onRemove: () => void }) {
  const team = useTeam();
  const canWork = useCanWork(s.assigned_to);
  const who = picked ? (picked.by ? nameOf(team, picked.by) : picked.name) : null;
  return (
    <div className="feed" style={{ cursor: "default" }}>
      <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 320px", minWidth: 0 }}>
          <Link href={`/?story=${s.id}`} className={s.language === "te" ? "te" : ""} style={{ fontWeight: 600, color: "inherit" }}>{s.title}</Link>
          {s.title_en && s.title_en !== s.title && <div className="muted">{s.title_en}</div>}
          <div className="muted" style={{ marginTop: 4 }}>
            {REGIONS.find((r) => r.id === s.region)?.label} · {s.topic}{s.importance !== null && ` · Importance ${s.importance}/10`} · {s.outlet_count} outlet{s.outlet_count === 1 ? "" : "s"} · last report {ago(s.last_seen_at)}
          </div>
          {(picked || s.assigned_to) && <div className="muted">
            {picked && <>Shortlisted{who ? ` by ${who}` : ""} {ago(picked.at)}</>}{picked && s.assigned_to && " · "}{s.assigned_to && <>{canWork ? "" : "🔒 "}Assigned to {nameOf(team, s.assigned_to)}</>}
          </div>}
        </div>
        <button className="btn sm" disabled={!canWork} onClick={onRemove}>Remove</button>
        <button className="btn primary sm" disabled={!canWork} onClick={onWrite}>✍️ Write script</button>
        <ModelButton small disabled={!canWork} />
      </div>
    </div>
  );
}
