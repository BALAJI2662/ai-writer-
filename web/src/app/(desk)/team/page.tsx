"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { useMember } from "@/components/Shell";
import { useReturns } from "@/lib/desk/connection";
import PasswordInput from "@/components/PasswordInput";

type Row = { id: string; email: string; name: string | null; role: "owner" | "editor"; active: boolean; user_id: string | null; created_at: string };

export default function TeamPage() {
  const [supabase] = useState(createClient);
  const me = useMember();
  const isOwner = me?.role === "owner";
  const [rows, setRows] = useState<Row[]>([]);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<"editor" | "owner">("editor");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [pwFor, setPwFor] = useState<Row | null>(null);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);

  const [version, setVersion] = useState(0);
  const load = useCallback(() => setVersion((v) => v + 1), []);
  const returns = useReturns();
  useEffect(() => {
    let alive = true;
    supabase.from("team_members").select("*").order("created_at")
      .then(({ data, error }) => { if (alive && !error) setRows(data as Row[]); });
    return () => { alive = false; };
  }, [supabase, version, returns]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const mail = email.trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(mail)) return setMsg({ ok: false, text: "Enter a valid email." });
    const { error } = await supabase.from("team_members").insert({ email: mail, name: name.trim() || null, role });
    if (error) return setMsg({ ok: false, text: error.message.includes("duplicate") ? "That email is already on the team." : error.message });
    setMsg({ ok: true, text: `${mail} added. Now click Set password next to their name so they can sign in.` });
    setEmail(""); setName("");
    load();
  }
  async function update(r: Row, patch: Partial<Row>) {
    if (r.email === me?.email && (patch.active === false || patch.role === "editor")) return setMsg({ ok: false, text: "You can't remove your own owner access." });
    const who = r.name || r.email.split("@")[0];
    const ask = patch.role === "owner" ? `Make ${who} an owner? Owners can approve scripts, change every setting and manage the team.`
      : patch.role === "editor" ? `Make ${who} an editor? They can then no longer approve scripts, change settings or manage the team.`
      : patch.active === false ? `Block ${who}? They can't use the desk until you allow them again.` : "";
    if (ask && !confirm(ask)) return;
    const { error } = await supabase.from("team_members").update(patch).eq("id", r.id);
    setMsg(error ? { ok: false, text: error.message }
      : { ok: true, text: patch.role ? `${who} is now an ${patch.role}.` : patch.active ? `${who} can use the desk again.` : `${who} is blocked.` });
    load();
  }

  async function savePassword(e: React.FormEvent) {
    e.preventDefault();
    if (!pwFor) return;
    if (pw.length < 8) return setMsg({ ok: false, text: "Use a password of at least 8 characters." });
    setBusy(true); setMsg(null);
    const { error } = await supabase.functions.invoke("member-password", { body: { member: pwFor.id, password: pw } });
    let text = "";
    if (error) {
      const res = (error as { context?: unknown }).context;
      text = (res instanceof Response ? (await res.json().catch(() => null))?.error : null) ?? "Couldn't set the password. Try again.";
    }
    setBusy(false);
    if (text) return setMsg({ ok: false, text });
    setMsg({ ok: true, text: `Password set for ${pwFor.email}. Tell them privately; they can change it after signing in.` });
    setPwFor(null); setPw("");
    load();
  }

  return (
    <>
      <div className="topbar"><h2>Team</h2></div>
      <div className="content">
        <div className="two">
          <table className="tbl stack">
            <thead><tr><th>Member</th><th>Role</th><th>Signed in yet</th><th>Access</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} style={{ opacity: r.active ? 1 : 0.5 }}>
                  <td className="main"><div className="row"><span className="avatar">{(r.name || r.email)[0].toUpperCase()}</span><span><b>{r.name || r.email.split("@")[0]}</b><div className="dom">{r.email}</div>
                    {isOwner && r.active && r.email !== me?.email && !(r.role === "owner" && r.user_id) &&
                      <button type="button" className="linkbtn" onClick={() => { setPwFor(r); setPw(""); setMsg(null); }}>Set password</button>}</span></div></td>
                  <td data-label="Role">
                    {isOwner ? (
                      <select className="inp" style={{ width: "auto" }} value={r.role} onChange={(e) => update(r, { role: e.target.value as Row["role"] })}>
                        <option value="owner">Owner</option><option value="editor">Editor</option>
                      </select>
                    ) : <span style={{ textTransform: "capitalize" }}>{r.role}</span>}
                  </td>
                  <td data-label="Signed in yet">{r.user_id ? "Yes" : <span className="muted">Not yet</span>}</td>
                  <td data-label="Access">{isOwner
                    ? <button className="toggle" onClick={() => update(r, { active: !r.active })}><span className={`sw ${r.active ? "on" : ""}`} />{r.active ? "Allowed" : "Blocked"}</button>
                    : (r.active ? "Allowed" : "Blocked")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div>
            {msg && <div className={`msg ${msg.ok ? "ok" : "err"}`} role="status" style={{ marginTop: 0, marginBottom: 14 }}>{msg.text}</div>}
            {pwFor && <form className="box" onSubmit={savePassword}>
              <div className="bh"><h3>Set a password</h3><p>For {pwFor.email}. No email is sent.</p></div>
              <div className="bb">
                <label className="f" htmlFor="member-pw" style={{ marginTop: 0 }}>New password</label>
                <PasswordInput id="member-pw" value={pw} onChange={setPw} autoComplete="new-password" placeholder="At least 8 characters" />
                <button className="btn primary full" disabled={busy}>{busy ? "Saving…" : "Save password"}</button>
                <button type="button" className="linkbtn" onClick={() => setPwFor(null)}>Cancel</button>
              </div>
            </form>}
            <form className="box" onSubmit={add}>
              <div className="bh"><h3>Add a team member</h3><p>{isOwner ? "Only people on this list can see the desk." : "Only the owner can add people."}</p></div>
              <div className="bb">
                <label className="f" style={{ marginTop: 0 }}>Email</label>
                <input className="inp" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" disabled={!isOwner} />
                <label className="f">Name (optional)</label>
                <input className="inp" value={name} onChange={(e) => setName(e.target.value)} disabled={!isOwner} />
                <label className="f">Role</label>
                <select className="inp" value={role} onChange={(e) => setRole(e.target.value as typeof role)} disabled={!isOwner}>
                  <option value="editor">Editor: researches, picks stories, edits scripts</option>
                  <option value="owner">Owner: everything, including approvals</option>
                </select>
                <button className="btn primary full" disabled={!isOwner}>Add to team</button>
              </div>
            </form>
          </div>
        </div>
      </div>
    </>
  );
}
