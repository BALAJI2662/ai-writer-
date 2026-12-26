"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { codex, type DeviceLogin } from "@/components/CodexDesk";
import { Switch } from "@/components/ReviewBar";
import { useMember } from "@/components/Shell";
import ThinkingSlider from "@/components/ThinkingSlider";
import { DEFAULT_EFFORT, DEFAULT_MODEL, DESK_MODELS, isDeskEffort, modelLabel, type DeskModel } from "@/lib/desk/models";
import { chosenPreferences, defaultPreferences, saveDeskPreferences } from "@/lib/desk/preferences";
import { useReturns } from "@/lib/desk/connection";
import { createClient } from "@/lib/supabase/client";
import type { BackupStatus } from "@/lib/desk/backup";
import { ago } from "@/lib/types";
import type { ChatGPTAccount, Usage } from "@/lib/desk/account";

type Connection = "checking" | "connected" | "disconnected" | "waiting" | "error";

const statusLabels: Record<Connection, string> = {
  checking: "Checking connection",
  connected: "Connected",
  disconnected: "Not connected",
  waiting: "Waiting for sign-in",
  error: "Unable to check",
};

function AccountConnection() {
  const [connection, setConnection] = useState<Connection>("checking");
  const [message, setMessage] = useState("");
  const [launching, setLaunching] = useState(false);
  const [request, setRequest] = useState<{ action: "account" | "sync-account" | "wait"; version: number }>({ action: "account", version: 0 });
  const [account, setAccount] = useState<ChatGPTAccount | null>(null);
  const [lastSynced, setLastSynced] = useState<Date | null>(null);
  const [confirmSwitch, setConfirmSwitch] = useState(false);
  const [device, setDevice] = useState<DeviceLogin | null>(null);
  const [usage, setUsage] = useState<Usage | null>(); // undefined = still asking
  useEffect(() => {
    if (connection !== "connected") return;
    let alive = true;
    codex("usage").then((r) => { if (alive) setUsage(r.usage ?? null); });
    return () => { alive = false; };
  }, [connection, lastSynced]);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = Date.now() + (device ? 900_000 : 180_000);

    async function check() {
      let result = await codex(request.action === "wait" ? "status" : request.action);
      if (!alive) return;
      if (request.action === "wait" && result.signedIn) {
        result = await codex("account");
        if (!alive) return;
      }
      if (result.error) {
        setAccount(null);
        setLastSynced(null);
        setMessage(result.error);
        setConnection("error");
        return;
      }
      if (result.signedIn) {
        setAccount(result.account ?? null);
        setDevice(null);
        setLastSynced(new Date());
        setMessage(result.detailsUnavailable ? "ChatGPT is connected. This Codex installation could not provide the account email and plan." : "");
        setConnection("connected");
        return;
      }
      setAccount(null);
      setLastSynced(null);
      if (request.action === "wait" && Date.now() < deadline) {
        setConnection("waiting");
        timer = setTimeout(check, 5000);
        return;
      }
      setConnection("disconnected");
      setMessage(request.action === "wait" ? "Sign-in has not completed. Try connecting again." : "");
    }

    void check();
    return () => { alive = false; clearTimeout(timer); };
  }, [request, device]);

  async function connect(switching = false) {
    setLaunching(true);
    setMessage("");
    setConfirmSwitch(false);
    const result = await codex(switching ? "switch-account" : "login", switching ? { confirmed: true } : {});
    setLaunching(false);
    if (result.error) {
      setAccount(null);
      setLastSynced(null);
      setConnection("error");
      setMessage(result.error);
      return;
    }
    setAccount(null);
    setLastSynced(null);
    setDevice(result.device ?? null);
    setConnection("waiting");
    setRequest(previous => ({ action: "wait", version: previous.version + 1 }));
  }

  function checkAgain() {
    setMessage("");
    setConfirmSwitch(false);
    const action = connection === "waiting" ? "wait" : "sync-account";
    setConnection("checking");
    setRequest(previous => ({ action, version: previous.version + 1 }));
  }

  return (
    <section className="box ai-settings-card" aria-labelledby="account-title">
      <div className="bh"><h3 id="account-title">ChatGPT account</h3></div>
      <div className="bb">
        <div className="ai-account-row">
          <div className="ai-account-icon" aria-hidden="true">AI</div>
          <div className="ai-account-text">
            <h4>OpenAI Codex</h4>
            <p>{connection === "connected" && account?.email ? account.email : "Use your ChatGPT account to write and fact-check scripts."}</p>
          </div>
          <span className={`ai-connection-status ${connection}`} role="status"><span className="ai-status-dot" />{statusLabels[connection]}</span>
        </div>
        {connection === "connected" && <dl className="ai-account-details">
          <div><dt>ChatGPT plan</dt><dd>{account?.plan ? account.plan.replace(/[_-]/g, " ") : "Unavailable"}</dd></div>
          <div><dt>Allowance used</dt><dd>{usage ? `${usage.used}%${usage.resetsAt ? " · resets " + new Date(usage.resetsAt).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short" }) : ""}` : usage === undefined ? "Checking…" : "Unavailable"}</dd></div>
          <div><dt>Last synced</dt><dd>{lastSynced ? lastSynced.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : "—"}</dd></div>
        </dl>}
        <p className="ai-settings-help">
          {connection === "connected" ? "Codex is signed in with ChatGPT. Script generation uses your account's allowance."
          : connection === "waiting" ? "Finish the official ChatGPT sign-in in your browser. Choose the account you want to use. This page will sync automatically."
            : connection === "checking" ? "Checking the Codex session."
            : "Connect ChatGPT to enable script generation."}
        </p>
        {connection === "waiting" && device && <div className="ai-switch-confirm">
          <strong>Enter this code: <code>{device.code}</code></strong>
          <p>Open the ChatGPT sign-in page on any device, sign in, and type the code. It works once and expires in 15 minutes. Don&apos;t share it.</p>
          <a className="btn primary" href={device.url} target="_blank" rel="noopener noreferrer">Open ChatGPT sign-in</a>
        </div>}
        {message && <div className={`msg ${connection === "error" ? "err" : ""}`} role={connection === "error" ? "alert" : "status"}>{message}</div>}
        <div className="row ai-settings-actions">
          {connection !== "connected" && <button className="btn primary" type="button" onClick={() => connect()} disabled={launching || connection === "checking" || connection === "waiting"}>
            {launching ? "Opening sign-in…" : "Sign in with ChatGPT"}
          </button>}
          <button className={`btn ${connection === "connected" ? "primary" : ""}`} type="button" onClick={checkAgain} disabled={launching || connection === "checking"}>{connection === "connected" ? "Sync account" : connection === "waiting" ? "Check again" : "Check connection"}</button>
          {connection === "connected" && <button className="btn" type="button" onClick={() => setConfirmSwitch(true)} disabled={launching || confirmSwitch}>Switch account</button>}
        </div>
        {confirmSwitch && <div className="ai-switch-confirm" role="group" aria-label="Confirm account switch">
          <strong>Switch ChatGPT account?</strong>
          <p>This signs Codex out where the desk runs. On your own PC, that includes other tools using the same Codex login. Queued scripts will wait for the new account. Your News Desk login is separate.</p>
          <div className="row">
            <button type="button" className="btn" onClick={() => setConfirmSwitch(false)}>Cancel</button>
            <button type="button" className="btn primary" onClick={() => connect(true)}>Sign out and switch</button>
          </div>
        </div>}
        <p className="note">Authentication happens in the official ChatGPT browser flow. News Desk does not receive your ChatGPT password or API key.</p>
      </div>
    </section>
  );
}

function BackgroundWork() {
  const [worker, setWorker] = useState<{ on: boolean; note: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    codex("worker").then((r) => { if (!alive) return; if (r.worker) setWorker(r.worker); else setError(r.error ?? "Couldn't check background work."); });
    return () => { alive = false; };
  }, []);
  async function toggle() {
    setBusy(true); setError("");
    const r = await codex(worker?.on ? "worker-off" : "worker-on");
    setBusy(false);
    if (r.worker) setWorker(r.worker); else setError(r.error ?? "Couldn't change background work. Try again.");
  }
  return (
    <section className="box ai-settings-card" aria-labelledby="worker-title">
      <div className="bh"><h3 id="worker-title">Background work</h3><p>Write scripts and review stories without keeping a desk page open.</p></div>
      <div className="bb">
        <div className="row">
          <span className={`ai-connection-status ${worker?.on ? "connected" : ""}`} role="status"><span className="ai-status-dot" />{worker ? worker.on ? "On" : "Off" : error ? "Unavailable" : "Checking"}</span>
          <button className={`btn ${worker?.on ? "" : "primary"}`} type="button" onClick={toggle} disabled={busy || !worker}>{busy ? "Saving…" : worker?.on ? "Turn off" : "Turn on"}</button>
        </div>
        {(error || worker?.note) && <div className="msg err" role="alert">{error || worker?.note}</div>}
        <p className="note">Uses your ChatGPT allowance. With Codex auto-review on, it also checks new stories every few minutes, except during quiet hours, and stops at 85% of the allowance so scripts can still be written. Only one desk can do background work: turning it on here turns it off anywhere else.</p>
      </div>
    </section>
  );
}

function Backup() {
  const [supabase] = useState(createClient);
  const [backup, setBackup] = useState<BackupStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    let alive = true;
    codex("backup").then((r) => { if (alive && r.backup) setBackup(r.backup); });
    return () => { alive = false; };
  }, []);
  async function download() {
    setBusy(true); setMsg(null);
    const { data, error } = await supabase.rpc("desk_backup", { p_all: true });
    setBusy(false);
    if (error) return setMsg({ ok: false, text: error.message });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
    link.download = `news-desk-${new Date().toLocaleDateString("en-CA")}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    setMsg({ ok: true, text: "Downloaded. The file contains your team's email addresses, so keep it private." });
  }
  return (
    <section className="box ai-settings-card" aria-labelledby="backup-title">
      <div className="bh"><h3 id="backup-title">Backup</h3><p>Your team&apos;s work is saved once a day: stories, scripts with every version, comments, sources, writing style and settings.</p></div>
      <div className="bb">
        <div className="row">
          <span className="muted">{backup ? backup.last ? `Last copy ${ago(backup.last)} · ${backup.kept} kept` : "The first copy is saved within an hour." : "Checking…"}</span>
          <button className="btn" type="button" onClick={download} disabled={busy}>{busy ? "Preparing…" : "Download a full copy"}</button>
        </div>
        {msg && <div className={`msg ${msg.ok ? "ok" : "err"}`} role="status">{msg.text}</div>}
        <p className="note">Copies are made while an owner&apos;s desk is open or Background work is on. The last 14 days and the first copy of each month are kept{backup && <> in <code>{backup.folder}</code></>}.</p>
      </div>
    </section>
  );
}

type ReviewChoice = { codex_auto: boolean; auto_review_model: DeskModel; manual_review_model: DeskModel };
/** One model for the reviews Codex does by itself, and one for the reviews someone asks for. Shared by all owners, on every device. */
function CodexReview() {
  const [supabase] = useState(createClient);
  const [choice, setChoice] = useState<ReviewChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const returns = useReturns();
  useEffect(() => {
    let alive = true;
    supabase.from("alert_settings").select("codex_auto,auto_review_model,manual_review_model").eq("id", 1).maybeSingle().then(({ data }) => {
      if (!alive) return;
      if (data) setChoice(data as ReviewChoice);
      setFeedback(data ? null : { ok: false, text: "Couldn't load these settings. Check your connection." });
    });
    return () => { alive = false; };
  }, [supabase, returns]);

  async function save(patch: Partial<ReviewChoice>, text: string) {
    if (!choice) return;
    setChoice({ ...choice, ...patch }); setBusy(true); setFeedback(null);
    const { error } = await supabase.from("alert_settings").update(patch).eq("id", 1);
    setBusy(false);
    if (error) setChoice(choice);
    setFeedback(error ? { ok: false, text: "Couldn't save: " + error.message } : { ok: true, text });
  }
  const picker = (id: string, value: DeskModel | undefined, onPick: (model: DeskModel) => void) => (
    <select id={id} className="script-model" value={value ?? DEFAULT_MODEL} disabled={!choice || busy} onChange={(e) => onPick(e.target.value as DeskModel)}>
      {DESK_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
    </select>
  );

  return (
    <section className="box ai-settings-card" aria-labelledby="review-title">
      <div className="bh"><h3 id="review-title">Codex review</h3><p>Choose the AI model that reads the reports and scores the news. The News desk has the same choices.</p></div>
      <div className="bb">
        <div className="row-between">
          <label className="f ai-settings-label" htmlFor="auto-review-model">Automatic review</label>
          {choice && <Switch on={choice.codex_auto} label={choice.codex_auto ? "On" : "Off"} disabled={busy}
            onClick={() => save({ codex_auto: !choice.codex_auto }, choice.codex_auto ? "Automatic review is off." : "Automatic review is on.")} />}
        </div>
        {picker("auto-review-model", choice?.auto_review_model, (m) => save({ auto_review_model: m }, `Saved. Automatic review uses ${modelLabel(m)} from its next check.`))}
        <p className="note">Codex checks new stories by itself, while an owner&apos;s desk is open or Background work is on.</p>
        <label className="f" htmlFor="manual-review-model">Manual review</label>
        {picker("manual-review-model", choice?.manual_review_model, (m) => save({ manual_review_model: m }, `Saved. Review with Codex uses ${modelLabel(m)} now.`))}
        <p className="note">Used when you press Review with Codex on a story. Changes here are saved at once, for all owners.</p>
        {feedback && <div className={`msg ${feedback.ok ? "ok" : "err"}`} role={feedback.ok ? "status" : "alert"}>{feedback.text}</div>}
      </div>
    </section>
  );
}

function ModelPreferences({ memberId }: { memberId: string }) {
  const [saved, setSaved] = useState(() => chosenPreferences(memberId));
  const [preferences, setPreferences] = useState(saved);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const changed = preferences.model !== saved.model || preferences.effort !== saved.effort;

  function changeModel(model: DeskModel) {
    setPreferences(previous => ({ model, effort: isDeskEffort(model, previous.effort) ? previous.effort : DEFAULT_EFFORT }));
    setFeedback(null);
  }

  function save() {
    try {
      saveDeskPreferences(memberId, preferences);
      setSaved(preferences);
      setFeedback({ ok: true, text: "AI preferences saved." });
    } catch {
      setFeedback({ ok: false, text: "Could not save your preferences. Check your browser storage settings and try again." });
    }
  }

  return (
    <section className="box ai-settings-card" aria-labelledby="preferences-title">
      <div className="bh"><h3 id="preferences-title">Default script settings</h3><p>Choose the model and thinking level to preselect when you write or revise a script.</p></div>
      <div className="bb">
        <label className="f ai-settings-label" htmlFor="default-ai-model">Default AI model</label>
        <select id="default-ai-model" className="script-model" value={preferences.model} onChange={event => changeModel(event.target.value as DeskModel)}>
          {DESK_MODELS.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
        </select>
        <div className="modal-thinking ai-settings-thinking">
          <ThinkingSlider model={preferences.model} effort={preferences.effort} onChange={effort => { setPreferences(previous => ({ ...previous, effort })); setFeedback(null); }}/>
        </div>
        <p className="note">Saved for your account in this browser. The model button beside Write script changes the same choice, and you can still pick another model for each script. Scripts asked for from Telegram or WhatsApp have their own model: change it on the <Link href="/telegram">Telegram</Link> or <Link href="/whatsapp">WhatsApp</Link> page.</p>
        <div className="row ai-settings-actions">
          <button className="btn primary" type="button" onClick={save} disabled={!changed}>Save preferences</button>
          <button className="btn" type="button" onClick={() => { setPreferences(defaultPreferences); setFeedback(null); }}>Reset to {modelLabel(DEFAULT_MODEL)}</button>
        </div>
        {feedback && <div className={`msg ${feedback.ok ? "ok" : "err"}`} role={feedback.ok ? "status" : "alert"}>{feedback.text}</div>}
      </div>
    </section>
  );
}

export default function AISettingsPage() {
  const member = useMember();
  return (
    <>
      <div className="topbar"><h2>AI Settings</h2></div>
      <div className="content">
        {member?.role === "owner" ? (
          <div className="ai-settings-layout" key={member.member_id}>
            <AccountConnection />
            <BackgroundWork />
            <Backup />
            <ModelPreferences memberId={member.member_id} />
            <CodexReview />
          </div>
        ) : <div className="empty">{member ? "Only the desk owner can manage the ChatGPT connection and default AI settings." : "Loading settings…"}</div>}
      </div>
    </>
  );
}
