"use client";

import { createContext, useContext, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { CodexDesk } from "@/components/CodexDesk";
import type { Member, TeamMember } from "@/lib/types";

const MemberCtx = createContext<Member | null>(null);
export const useMember = () => useContext(MemberCtx);
const TeamCtx = createContext<TeamMember[]>([]);
/** Everyone on the team (including removed people, so old comments keep their names). */
export const useTeam = () => useContext(TeamCtx);

const NAV = [
  { href: "/", icon: "📰", label: "News desk" },
  { href: "/shortlisted", icon: "⭐", label: "Shortlisted" },
  { href: "/work", icon: "📥", label: "My work" },
  { href: "/scripts", icon: "📝", label: "Scripts" },
  { href: "/sources", icon: "🔗", label: "Sources" },
  { href: "/alerts", icon: "🔔", label: "Alerts" },
  { href: "/telegram", icon: "✈️", label: "Telegram" },
  { href: "/whatsapp", icon: "💬", label: "WhatsApp" },
  { href: "/team", icon: "👥", label: "Team" },
];
const LATER: { icon: string; label: string; phase: string }[] = [];

export default function Shell({ children }: { children: React.ReactNode }) {
  const [supabase] = useState(createClient);
  const router = useRouter();
  const path = usePathname();
  const [state, setState] = useState<{ member: Member | null; email: string | null; loading: boolean }>({ member: null, email: null, loading: true });
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [todo, setTodo] = useState(0);
  const [shortlisted, setShortlisted] = useState(0);

  useEffect(() => {
    (async () => {
      const { data: u } = await supabase.auth.getUser();
      const { data } = await supabase.rpc("whoami");
      setState({ member: (data as Member[] | null)?.[0] ?? null, email: u.user?.email ?? null, loading: false });
      const { data: t } = await supabase.from("team_members").select("id,name,email,role,active").order("created_at");
      setTeam((t as TeamMember[] | null) ?? []);
    })();
  }, [supabase]);

  // Badge on "My work": my unfinished stories, plus scripts waiting for the owner.
  const memberId = state.member?.member_id ?? null;
  const owner = state.member?.role === "owner";
  useEffect(() => {
    if (!memberId) return;
    let alive = true;
    const count = () => Promise.all([
      supabase.from("stories").select("id", { count: "exact", head: true }).eq("assigned_to", memberId)
        .in("status", ["shortlisted", "scripting", "script_ready"]),
      owner
        ? supabase.from("stories").select("id", { count: "exact", head: true }).eq("status", "script_ready").is("changes_requested_at", null)
        : Promise.resolve({ count: 0 }),
      supabase.from("stories").select("id", { count: "exact", head: true }).eq("status", "shortlisted"),
    ]).then(([a, b, c]) => { if (alive) { setTodo((a.count ?? 0) + (b.count ?? 0)); setShortlisted(c.count ?? 0); } });
    count();
    const i = setInterval(count, 60000);
    return () => { alive = false; clearInterval(i); };
  }, [supabase, memberId, owner, path]);

  async function signOut() {
    await supabase.auth.signOut();
    router.replace("/login");
    router.refresh();
  }

  // While loading, the frame and page still render (data is protected by the database rules),
  // so Next.js can prerender the page. Only a signed-in non-member sees the message below.
  if (!state.loading && !state.member) {
    return (
      <div className="center">
        <div style={{ maxWidth: 440 }}>
          <h2>You&apos;re not on the team yet</h2>
          <p className="muted" style={{ lineHeight: 1.6 }}>
            You are signed in as <b>{state.email}</b>, but this email hasn&apos;t been added to the desk.
            Ask the owner to add it on the Team page, then sign in again.
          </p>
          <button className="btn" onClick={signOut}>Sign out</button>
        </div>
      </div>
    );
  }

  const m = state.member;
  return (
    <MemberCtx.Provider value={m}><TeamCtx.Provider value={team}>
      <div className="app">
        <aside>
          <div className="brand"><div className="logo">ND</div>AI News Desk</div>
          <nav className="nav">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} className={path === n.href ? "on" : ""}><span>{n.icon}</span>{n.label}
                {n.href === "/work" && todo > 0 && <span className="badge">{todo}</span>}
                {n.href === "/shortlisted" && shortlisted > 0 && <span className="badge">{shortlisted}</span>}</Link>
            ))}
              {owner && <Link href="/ai-settings" className={path === "/ai-settings" ? "on" : ""}><span aria-hidden="true">⚙</span>AI Settings</Link>}
            {LATER.map((n) => (
              <a key={n.label} style={{ opacity: 0.45, cursor: "default" }} title={`Coming in ${n.phase}`}><span>{n.icon}</span>{n.label}<span className="soon">{n.phase}</span></a>
            ))}
          </nav>
          <div className="aside-foot">
            {m && (
              <div className="me">
                <span className="avatar">{(m.name || m.email)[0].toUpperCase()}</span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ color: "#fff", overflow: "hidden", textOverflow: "ellipsis" }}>{m.name || m.email}</div>
                  <div style={{ color: "#8a90a0", textTransform: "capitalize" }}>{m.role}</div>
                </div>
              </div>
            )}
            <div className="row" style={{ gap: 12, marginTop: 6 }}>
              <Link href="/reset-password" style={{ color: "#8a90a0", fontSize: 13, textDecoration: "none" }}>Change password</Link>
              <button className="btn ghost sm" style={{ color: "#8a90a0", padding: 0 }} onClick={signOut}>Sign out</button>
            </div>
          </div>
        </aside>
        <main><CodexDesk owner={owner}>{children}</CodexDesk></main>
      </div>
    </TeamCtx.Provider></MemberCtx.Provider>
  );
}
