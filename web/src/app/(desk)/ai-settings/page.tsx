"use client";

import { useEffect, useState } from "react";
import { codex, type DeviceLogin } from "@/components/CodexDesk";
import { useMember } from "@/components/Shell";
import ThinkingSlider from "@/components/ThinkingSlider";
import { DEFAULT_EFFORT, DESK_MODELS, isDeskEffort, type DeskModel } from "@/lib/desk/models";
import { defaultPreferences, readDeskPreferences, saveDeskPreferences } from "@/lib/desk/preferences";
import type { ChatGPTAccount } from "@/lib/desk/account";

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
        <p className="note">Uses your ChatGPT allowance. Automatic reviews cover up to 12 stories every 10 minutes and pause during quiet hours; turn them off on the Alerts page. Only one desk can do background work: turning it on here turns it off anywhere else.</p>
      </div>
    </section>
  );
}

function ModelPreferences({ memberId }: { memberId: string }) {
  const [saved, setSaved] = useState(() => readDeskPreferences(memberId) ?? defaultPreferences);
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
        <p className="note">Saved for your account in this browser and port. You can change these choices for each request. Automatic reviews and Telegram requests keep their existing defaults.</p>
        <div className="row ai-settings-actions">
          <button className="btn primary" type="button" onClick={save} disabled={!changed}>Save preferences</button>
          <button className="btn" type="button" onClick={() => { setPreferences(defaultPreferences); setFeedback(null); }}>Reset to Astra 6.3</button>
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
            <ModelPreferences memberId={member.member_id} />
          </div>
        ) : <div className="empty">{member ? "Only the desk owner can manage the ChatGPT connection and default AI settings." : "Loading settings…"}</div>}
      </div>
    </>
  );
}
