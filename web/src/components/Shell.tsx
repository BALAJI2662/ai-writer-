"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { CodexDesk } from "@/components/CodexDesk";
import { SIGN_IN_ENDED, connectionBack, connectionLost, useConnectionLost, useReturns } from "@/lib/desk/connection";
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
  { href: "/style", icon: "🎨", label: "Writing style" },
  { href: "/sources", icon: "🔗", label: "Sources" },
  { href: "/alerts", icon: "🔔", label: "Alerts" },
  { href: "/telegram", icon: "✈️", label: "Telegram" },
  { href: "/whatsapp", icon: "💬", label: "WhatsApp" },
  { href: "/team", icon: "👥", label: "Team" },
];
/** Pages in the bottom bar on phones and tablets. Everything else is under Menu. */
const BAR = NAV.slice(0, 4);
const LATER: { icon: string; label: string; phase: string }[] = [];
type Counts = { todo: number; shortlisted: number; problems: string[] };

export default function Shell({ children }: { children: React.ReactNode }) {
  const [supabase] = useState(createClient);
  const path = usePathname();
  const [state, setState] = useState<{ member: Member | null; email: string | null; loading: boolean }>({ member: null, email: null, loading: true });
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [counts, setCounts] = useState<Counts>({ todo: 0, shortlisted: 0, problems: [] });
  const lost = useConnectionLost();
  const returns = useReturns();
  const [menu, setMenu] = useState(false);

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const { data, error } = await supabase.rpc("whoami");
      if (!alive) return;
      if (error) return connectionLost(); // no answer says nothing about the team: keep the page and ask again below
      const { data: s } = await supabase.auth.getSession();
      if (!alive) return;
      setState({ member: (data as Member[] | null)?.[0] ?? null, email: s.session?.user.email ?? null, loading: false });
      const { data: t } = await supabase.from("team_members").select("id,name,email,role,active").order("created_at");
      if (alive && t) setTeam(t as TeamMember[]);
    })();
    return () => { alive = false; };
  }, [supabase, returns]);

  // While the database can't be reached, ask again every few seconds. Once it answers, every page loads again by itself.
  useEffect(() => {
    if (!lost) return;
    const ask = () => void supabase.rpc("whoami").then(({ error }) => { if (!error) connectionBack(); });
    const i = setInterval(ask, 5000);
    window.addEventListener("online", ask);
    return () => { clearInterval(i); window.removeEventListener("online", ask); };
  }, [supabase, lost]);

  // Badge on "My work": my unfinished stories, plus scripts waiting for the owner.
  const memberId = state.member?.member_id ?? null;
  const owner = state.member?.role === "owner";
  useEffect(() => {
    if (!memberId) return;
    let alive = true;
    const count = () => void supabase.rpc("desk_counts").then(({ data }) => { if (alive && data) setCounts(data as Counts); });
    count();
    const i = setInterval(count, 60000);
    return () => { alive = false; clearInterval(i); };
  }, [supabase, memberId, path, returns]);

  // The sign-in ended here, in another tab or on another device: show the sign-in page instead of an old or empty desk.
  const [ended, setEnded] = useState(false);
  const leaving = useRef(false);
  useEffect(() => {
    const leave = () => {
      if (leaving.current) return;
      // Text that isn't saved stays on screen: after signing in again in a new tab, it can still be saved here.
      const unsaved = !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
      if (unsaved) setEnded(true); else window.location.replace("/login?ended=1");
    };
    const gone = async () => { const { data, error } = await supabase.auth.getSession(); return !data.session && !error; };
    // No event comes when the desk's server was the first to notice, so this page also looks by itself.
    const look = async () => {
      if (!await gone()) return setEnded(false);
      await new Promise((r) => setTimeout(r, 1000));
      if (await gone()) leave();
    };
    const { data } = supabase.auth.onAuthStateChange((event) => { if (event === "SIGNED_OUT") leave(); });
    const i = setInterval(look, 20000);
    window.addEventListener(SIGN_IN_ENDED, look);
    document.addEventListener("visibilitychange", look);
    return () => {
      data.subscription.unsubscribe(); clearInterval(i);
      window.removeEventListener(SIGN_IN_ENDED, look); document.removeEventListener("visibilitychange", look);
    };
  }, [supabase]);

  async function signOut() {
    leaving.current = true;
    // Only this device: signing out on a phone must not sign out the desk on the PC.
    await supabase.auth.signOut({ scope: "local" });
    window.location.replace("/login");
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
  const badge = (href: string) => (href === "/work" ? counts.todo : href === "/shortlisted" ? counts.shortlisted : 0);
  const closeMenu = () => setMenu(false);
  return (
    <MemberCtx.Provider value={m}><TeamCtx.Provider value={team}>
      <div className="app">
        {menu && <div className="menu-shade" onClick={closeMenu} />}
        <aside id="desk-menu" className={menu ? "open" : ""}>
          <div className="brand"><div className="logo">ND</div>AI News Desk
            <button type="button" className="menu-close" aria-label="Close menu" onClick={closeMenu}>✕</button></div>
          <nav className="nav">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} onClick={closeMenu} className={path === n.href ? "on" : ""}><span>{n.icon}</span>{n.label}
                {badge(n.href) > 0 && <span className="badge">{badge(n.href)}</span>}</Link>
            ))}
              {owner && <Link href="/ai-settings" onClick={closeMenu} className={path === "/ai-settings" ? "on" : ""}><span aria-hidden="true">⚙</span>AI Settings</Link>}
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
        <main>
          {ended ? <div className="desk-notice" role="status">Your sign-in on this device has ended, so changes can&apos;t be saved. <a href="/login" target="_blank" rel="noreferrer">Sign in again in a new tab</a>, then come back here and save your text.</div>
            : lost ? <div className="desk-notice" role="status">Can&apos;t reach the desk&apos;s database right now. What you see may be out of date, and changes can&apos;t be saved. It connects again by itself.</div>
            : path === "/" && counts.problems.length > 0 && <div className="desk-notice" role="status"><b>Needs your attention:</b> {counts.problems.join(" ")}</div>}
          <CodexDesk owner={owner}>{children}</CodexDesk>
        </main>
        <nav className="bottombar" aria-label="Main pages">
          {BAR.map((n) => (
            <Link key={n.href} href={n.href} onClick={closeMenu} className={path === n.href ? "on" : ""}>
              <span className="ic" aria-hidden="true">{n.icon}{badge(n.href) > 0 && <span className="badge">{badge(n.href)}</span>}</span>{n.label}
            </Link>
          ))}
          <button type="button" className={menu || !BAR.some((n) => n.href === path) ? "on" : ""} aria-expanded={menu} aria-controls="desk-menu" onClick={() => setMenu(!menu)}>
            <span className="ic" aria-hidden="true">☰</span>Menu
          </button>
        </nav>
      </div>
    </TeamCtx.Provider></MemberCtx.Provider>
  );
}
