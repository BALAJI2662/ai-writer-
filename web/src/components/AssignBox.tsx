"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useMember, useTeam } from "@/components/Shell";
import { nameOf } from "@/lib/types";

/** Who is working on a story: take it, release it, or (owner) assign it to anyone. */
export default function AssignBox({ storyId, assignedTo, onChanged }: { storyId: number; assignedTo: string | null; onChanged: (msg: string) => void }) {
  const [supabase] = useState(createClient);
  const me = useMember();
  const team = useTeam();
  const [busy, setBusy] = useState(false);
  const isOwner = me?.role === "owner";
  const mine = assignedTo !== null && assignedTo === me?.member_id;

  async function assign(to: string | null, msg: string) {
    setBusy(true);
    const { error } = await supabase.from("stories").update({ assigned_to: to }).eq("id", storyId);
    setBusy(false);
    onChanged(error ? "Couldn't change: " + error.message : msg);
  }

  return (
    <div className="assign">
      {assignedTo === null ? (
        <span className="muted">Nobody is working on this yet.</span>
      ) : mine ? (
        <span>👤 <b>You</b> are working on this.</span>
      ) : (
        <span>🔒 <b>{nameOf(team, assignedTo)}</b> is working on this.{!isOwner && " Only they or the owner can change it."}</span>
      )}
      <span className="grow" />
      {assignedTo === null && me && <button className="btn sm" disabled={busy} onClick={() => assign(me.member_id, "You're working on this story")}>Take this story</button>}
      {mine && <button className="btn sm ghost" disabled={busy} onClick={() => assign(null, "Story released")}>Release</button>}
      {isOwner && (
        <select className="inp sm" disabled={busy} value="" onChange={(e) => {
          const v = e.target.value;
          if (v === "none") assign(null, "Nobody is assigned now");
          else if (v) assign(v, `Assigned to ${nameOf(team, v)}`);
        }}>
          <option value="">{assignedTo ? "Reassign…" : "Assign to…"}</option>
          {team.filter((t) => t.active && t.id !== assignedTo).map((t) => <option key={t.id} value={t.id}>{t.id === me?.member_id ? "Me" : t.name || t.email}</option>)}
          {assignedTo && <option value="none">Nobody</option>}
        </select>
      )}
    </div>
  );
}

/** True when the signed-in person may change this story (not locked to someone else). */
export function useCanWork(assignedTo: string | null | undefined) {
  const me = useMember();
  return !assignedTo || me?.role === "owner" || assignedTo === me?.member_id;
}
