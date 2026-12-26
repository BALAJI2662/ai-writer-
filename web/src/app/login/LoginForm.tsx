"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient, createRecoveryClient } from "@/lib/supabase/client";
import PasswordInput from "@/components/PasswordInput";

type Mode = "magic" | "password" | "signup" | "forgot";

// Email links always open on the desk's own PC, so other devices sign in with a password only.
const subscribe = () => () => {};
const isOtherDevice = () => !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname);

function friendly(m: string): string {
  if (/rate limit/i.test(m)) return "Too many emails were sent in the last hour, so no new email can go out yet. If you already have an account, use the Password tab. Otherwise, try again in about an hour.";
  if (/failed to fetch|check your internet|network ?error|load failed/i.test(m)) return "No connection to the sign-in service. Check your internet and try again.";
  if (/invalid login credentials/i.test(m)) return "Wrong email or password.";
  if (/email not confirmed/i.test(m)) return "Please confirm your email first: click the link in the confirmation email.";
  if (/already registered/i.test(m)) return "This email already has an account. Use the Password tab to sign in.";
  return m || "Something went wrong.";
}

export default function LoginForm({ linkError, ended }: { linkError: boolean; ended?: boolean }) {
  const [supabase] = useState(createClient);
  const router = useRouter();
  const [picked, setMode] = useState<Mode>("magic");
  const other = useSyncExternalStore(subscribe, isOtherDevice, () => false);
  const mode: Mode = other ? "password" : picked;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [signedInAs, setSignedInAs] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    supabase.auth.getUser().then(({ data }) => { if (alive) setSignedInAs(data.user?.email ?? null); })
      .catch(() => { if (alive) setSignedInAs(null); });
    return () => { alive = false; };
  }, [supabase]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [showLinkError, setShowLinkError] = useState(linkError);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setShowLinkError(false);
    setMsg(null);
    const mail = email.trim().toLowerCase();
    if (!mail) return setMsg({ ok: false, text: "Enter your email." });
    setBusy(true);
    const redirect = `${window.location.origin}/auth/callback`;
    try {
      if (mode === "magic") {
        const { error } = await supabase.auth.signInWithOtp({ email: mail, options: { emailRedirectTo: redirect } });
        if (error) throw error;
        setMsg({ ok: true, text: "Sign-in link sent. Open the newest link once in this same browser and browser profile." });
      } else if (mode === "forgot") {
        const { error } = await createRecoveryClient().auth.resetPasswordForEmail(mail, { redirectTo: `${window.location.origin}/reset-password` });
        if (error) throw error;
        setMsg({ ok: true, text: "If this email has an account, a reset link is on its way. Click it once: it opens the page to choose a new password." });
      } else if (mode === "password") {
        const { error } = await supabase.auth.signInWithPassword({ email: mail, password });
        if (error) throw error;
        router.replace("/");
        router.refresh();
      } else {
        if (password.length < 8) throw new Error("Use a password of at least 8 characters.");
        const { data, error } = await supabase.auth.signUp({ email: mail, password, options: { emailRedirectTo: redirect } });
        if (error) throw error;
        if (data.session) { router.replace("/"); router.refresh(); }
        else setMsg({ ok: true, text: "Account created. Check your email and click the confirmation link, then sign in." });
      }
    } catch (err) {
      setMsg({ ok: false, text: friendly(err instanceof Error ? err.message : "") });
    } finally {
      setBusy(false);
    }
  }

  const label = mode === "magic" ? "Send sign-in link" : mode === "password" ? "Sign in" : mode === "forgot" ? "Send reset link" : "Create account";
  const go = (m: Mode) => { setMode(m); setMsg(null); setShowLinkError(false); };

  if (showLinkError && signedInAs !== null) {
    return <div className="login-wrap"><div className="login-card">
      <h1>AI News Desk</h1>
      {signedInAs === undefined ? <p role="status">Checking your Desk session…</p> : <>
        <p className="msg ok">You’re signed in as <b>{signedInAs}</b>. You can continue without a new email link.</p>
        <Link href="/" className="btn primary full">Go to the desk →</Link>
        <button type="button" className="linkbtn" style={{marginTop:16}} onClick={()=>go("password")}>Use a different account</button>
      </>}
    </div></div>;
  }

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="brand" style={{ color: "var(--ink)", padding: "0 0 14px" }}><div className="logo">ND</div>AI News Desk</div>
        <h1>{mode === "signup" ? "Create your account" : mode === "forgot" ? "Reset your password" : "Sign in"}</h1>
        {signedInAs && (
          <div className="msg ok" style={{ marginTop: 0, marginBottom: 14 }}>
            You&apos;re already signed in as <b>{signedInAs}</b>. <Link href="/">Go to the desk →</Link>
          </div>
        )}
        <p className="sub">{mode === "forgot" ? "We'll email you a link to choose a new password." : ended ? "Your sign-in on this device has ended. Sign in again to carry on." : "Team members only."}</p>
        {!other && (mode === "magic" || mode === "password") && (
          <div className="seg">
            <button type="button" className={mode === "magic" ? "on" : ""} onClick={() => go("magic")}>Email link</button>
            <button type="button" className={mode === "password" ? "on" : ""} onClick={() => go("password")}>Password</button>
          </div>
        )}
        <label className="f" htmlFor="email">Email</label>
        <input id="email" className="inp" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
        {(mode === "password" || mode === "signup") && (
          <>
            <div className="row-between">
              <label className="f" htmlFor="pw">Password</label>
              {!other && mode === "password" && <button type="button" className="linkbtn" style={{ marginTop: 6 }} onClick={() => go("forgot")}>Forgot password?</button>}
            </div>
            <PasswordInput id="pw" value={password} onChange={setPassword} autoComplete={mode === "signup" ? "new-password" : "current-password"} />
          </>
        )}
        <button className="btn primary full" disabled={busy}>{busy ? "Please wait…" : label}</button>
        {showLinkError && <div className="msg err">This link couldn’t sign you in. Open the newest link in the browser that requested it, or sign in with your password.</div>}
        {msg && <div className={`msg ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
        <div className="note">
          {other ? "No password yet, or forgot it? Ask the desk owner to set one for you on the Team page."
            : mode === "signup" || mode === "forgot"
            ? <>Back to <button type="button" className="linkbtn" onClick={() => go("password")}>Sign in</button></>
            : <>First time with a password? <button type="button" className="linkbtn" onClick={() => go("signup")}>Create an account</button></>}
        </div>
      </form>
    </div>
  );
}
