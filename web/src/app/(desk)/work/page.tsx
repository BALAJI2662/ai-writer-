"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { useMember, useTeam } from "@/components/Shell";
import { useReturns } from "@/lib/desk/connection";
import { REGIONS, STATUS_LABEL, STORY_COLS, ago, nameOf, type Activity, type Story } from "@/lib/types";

type Feed = { a: Activity; story: Pick<Story, "id" | "title" | "language" | "status"> | null };

/** One place for what needs you: your stories, scripts to approve, and recent comments. */
export default function WorkPage() {
  const [supabase] = useState(createClient);
  const me = useMember();
  const team = useTeam();
  const isOwner = me?.role === "owner";
  const myId = me?.member_id ?? null;
  const [mine, setMine] = useState<Story[] | null>(null);
  const [approve, setApprove] = useState<Story[]>([]);
  const [sentBack, setSentBack] = useState<Story[]>([]);
  const [feed, setFeed] = useState<Feed[]>([]);
  const [tick, setTick] = useState(0);
  const [failed, setFailed] = useState(false);
  const returns = useReturns();

  useEffect(() => {
    if (!myId) return;
    let alive = true;
    Promise.all([
      supabase.from("stories").select(STORY_COLS).eq("assigned_to", myId).not("status", "in", "(ignored,used)")
        .order("changes_requested_at", { ascending: false, nullsFirst: false }).order("last_seen_at", { ascending: false }).limit(100),
      isOwner
        ? supabase.from("stories").select(STORY_COLS).in("status", ["script_ready"]).order("updated_at", { ascending: true }).limit(500)
        : Promise.resolve({ data: [], error: null }),
      supabase.from("story_activity").select("*, stories(id,title,language,status)")
        .in("kind", ["comment", "changes", "resubmit"]).neq("member_id", myId)
        .gte("created_at", new Date(Date.now() - 7 * 86400e3).toISOString())
        .order("created_at", { ascending: false }).limit(30),
    ]).then(([a, b, c]) => {
      if (!alive) return;
      setFailed(!!(a.error || b.error || c.error));
      if (a.error || b.error || c.error) return; // keep what is on screen
      setMine(a.data as Story[]);
      const ready = b.data as Story[];
      setApprove(ready.filter((s) => !s.changes_requested_at));
      // One of the owner's own stories is already listed under "Changes requested".
      setSentBack(ready.filter((s) => s.changes_requested_at && s.assigned_to !== myId));
      setFeed((c.data as unknown as (Activity & { stories: Feed["story"] })[]).map((x) => ({ a: x, story: x.stories })));
    });
    return () => { alive = false; };
  }, [supabase, myId, isOwner, tick, returns]);
  useEffect(() => { const i = setInterval(() => setTick((n) => n + 1), failed ? 10000 : 60000); return () => clearInterval(i); }, [failed]);

  const todo = (mine ?? []).filter((s) => s.changes_requested_at);
  // The owner sees finished scripts under "Waiting for your approval", so they aren't listed twice.
  const rest = (mine ?? []).filter((s) => !s.changes_requested_at && !(isOwner && s.status === "script_ready"));

  return (
    <>
      <div className="topbar"><h1 style={{ margin: 0, fontSize: 18 }}>My work</h1></div>
      <div className="content work">
        {mine === null ? <div className="empty">{failed ? "Couldn't load your work. Trying again…" : "Loading…"}</div> : (
          <>
            {isOwner && (
              <Section title="Waiting for your approval" hint="Finished scripts. Open one to approve it or send it back." count={approve.length}
                empty="Nothing to approve right now.">
                {approve.map((s) => <Row key={s.id} s={s} href={`/scripts?story=${s.id}`} extra={s.assigned_to ? `by ${nameOf(team, s.assigned_to)}` : undefined} />)}
              </Section>
            )}
            {todo.length > 0 && (
              <Section title="Changes requested" hint="The owner sent these back. Make the changes, then send them for approval." count={todo.length}>
                {todo.map((s) => <Row key={s.id} s={s} href={`/scripts?story=${s.id}`} />)}
              </Section>
            )}
            <Section title="Assigned to me" hint="Stories you took or were given. Others can't change them until you release them." count={rest.length}
              empty="Nothing assigned to you. On the News desk, open a story and click Take this story.">
              {rest.map((s) => <Row key={s.id} s={s} href={["scripting", "script_ready", "approved"].includes(s.status) ? `/scripts?story=${s.id}` : `/?story=${s.id}`} />)}
            </Section>
            {isOwner && sentBack.length > 0 && (
              <Section title="Sent back, waiting for changes" count={sentBack.length}>
                {sentBack.map((s) => <Row key={s.id} s={s} href={`/scripts?story=${s.id}`} extra={s.assigned_to ? `with ${nameOf(team, s.assigned_to)}` : "nobody assigned"} />)}
              </Section>
            )}
            <Section title="Recent comments from the team" hint="Last 7 days." count={feed.length} empty="No comments from others yet.">
              {feed.map(({ a, story }) => (
                <Link key={a.id} className="feed" href={story && ["scripting", "script_ready", "approved", "used"].includes(story.status) ? `/scripts?story=${a.story_id}` : `/?story=${a.story_id}`}>
                  <div className="row" style={{ gap: 8 }}>
                    <b>{a.member_id ? nameOf(team, a.member_id) : a.actor_name ?? "Desk"}</b>
                    <span className="muted">{a.kind === "changes" ? "asked for changes on" : a.kind === "resubmit" ? "sent for approval" : "commented on"}</span>
                    <span className={`t ${story?.language === "te" ? "te" : ""}`}>{story?.title ?? "a story that is no longer on the desk"}</span>
                    <span className="grow" /><span className="muted">{ago(a.created_at)}</span>
                  </div>
                  {a.body && <div className="cmt-b">{a.body.length > 300 ? a.body.slice(0, 300) + "…" : a.body}</div>}
                </Link>
              ))}
            </Section>
          </>
        )}
      </div>
    </>
  );
}

function Section({ title, hint, count, empty, children }: { title: string; hint?: string; count: number; empty?: string; children: React.ReactNode }) {
  return (
    <div className="box" style={{ marginBottom: 16 }}>
      <div className="bh"><h3>{title} <span className="muted">({count})</span></h3>{hint && <p>{hint}</p>}</div>
      <div className="bb" style={{ padding: 0 }}>{count === 0 ? <div className="muted" style={{ padding: "12px 16px" }}>{empty}</div> : children}</div>
    </div>
  );
}

function Row({ s, href, extra }: { s: Story; href: string; extra?: string }) {
  return (
    <Link className="feed" href={href}>
      <div className="row" style={{ gap: 8 }}>
        <span className={`pill st-${s.status}`}>{STATUS_LABEL[s.status]}</span>
        {s.changes_requested_at && <span className="pill st-shortlisted">Changes requested</span>}
        <span className={`t ${s.language === "te" ? "te" : ""}`}>{s.title}</span>
        <span className="grow" />
        <span className="muted">{REGIONS.find((r) => r.id === s.region)?.label} · {s.topic}{extra ? ` · ${extra}` : ""}</span>
      </div>
    </Link>
  );
}
