"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createRecoveryClient } from "@/lib/supabase/client";
import PasswordInput from "@/components/PasswordInput";

// Opened from a password-reset email (#access_token=… in the link) or from "Change password" while signed in.
export default function ResetPasswordPage() {
  const [supabase] = useState(createRecoveryClient);
  const router = useRouter();
  const [state, setState] = useState<"checking" | "ready" | "nolink">("checking");
  const [email, setEmail] = useState<string | null>(null);
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    const linkError = new URLSearchParams(window.location.hash.slice(1)).get("error_description");
    // getSession waits until the link in the address bar has been read and saved.
    supabase.auth.getSession().then(({ data }) => {
      if (!alive) return;
      if (data.session) {
        setEmail(data.session.user.email ?? null);
        setState("ready");
        if (window.location.hash) history.replaceState(null, "", "/reset-password");
      } else {
        setState("nolink");
        if (linkError) setMsg({ ok: false, text: linkError.replace(/\+/g, " ") + "." });
      }
    });
    return () => { alive = false; };
  }, [supabase]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (pw.length < 8) return setMsg({ ok: false, text: "Use at least 8 characters." });
    if (pw !== pw2) return setMsg({ ok: false, text: "The two passwords don't match." });
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (error) return setMsg({ ok: false, text: /same/i.test(error.message) ? "Choose a password different from your old one." : error.message });
    setMsg({ ok: true, text: "Password changed. Taking you to the desk…" });
    setTimeout(() => { router.replace("/"); router.refresh(); }, 1200);
  }

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={save}>
        <div className="brand" style={{ color: "var(--ink)", padding: "0 0 14px" }}><div className="logo">ND</div>AI News Desk</div>
        {state === "checking" && <p className="sub">Checking your link…</p>}
        {state === "nolink" && (
          <>
            <h1>Link expired</h1>
            <p className="sub" style={{ lineHeight: 1.5 }}>
              This reset link can&apos;t be used any more. Each link works once, and only the newest one works.
              Request a new one from the sign-in page, then click it once.
            </p>
            {msg && <div className="msg err">{msg.text}</div>}
            <Link className="btn primary full" href="/login">Back to sign in</Link>
          </>
        )}
        {state === "ready" && (
          <>
            <h1>Choose a new password</h1>
            <p className="sub">{email ? <>For <b>{email}</b>. </> : null}You&apos;ll use it with the Password tab.</p>
            <label className="f" htmlFor="pw">New password</label>
            <PasswordInput id="pw" value={pw} onChange={setPw} autoComplete="new-password" placeholder="At least 8 characters" />
            <label className="f" htmlFor="pw2">Type it again</label>
            <PasswordInput id="pw2" value={pw2} onChange={setPw2} autoComplete="new-password" />
            <button className="btn primary full" disabled={busy}>{busy ? "Saving…" : "Save password"}</button>
            {msg && <div className={`msg ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
          </>
        )}
      </form>
    </div>
  );
}
