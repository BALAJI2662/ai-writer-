"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useMember } from "@/components/Shell";
import { Power } from "@/components/Power";
import { ModelPicker } from "@/components/ModelButton";
import { TimeInput } from "@/components/TimePicker";
import type { DeskModel } from "@/lib/desk/models";
import { ago } from "@/lib/types";

type Prefs = { whatsapp_breaking: boolean; whatsapp_trending: boolean; whatsapp_digest: boolean; whatsapp_team_activity: boolean; whatsapp_script_formats: string[]; whatsapp_script_languages: string[]; whatsapp_short_seconds: number; whatsapp_long_seconds: number; whatsapp_script_model: DeskModel };
type Status = { phase: "off" | "connecting" | "qr" | "connected"; qr: string | null; me: string | null; note: string; lastSent: string | null; people: string[]; person: boolean; group: { id: string; name: string } | null; groupOn: boolean; enabled: boolean; digestTime: string; prefs: Prefs; deliveries: { id: string; name: string; status: "sending" | "sent" | "delivered" | "refused"; reason: string; at: string }[] };
type Group = { id: string; name: string; adminsOnly: boolean };

async function call(action: string, extra: object = {}): Promise<Status & { error?: string; groups?: Group[] }> {
  try {
    const r = await fetch("/api/whatsapp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
    return await r.json();
  } catch { return { error: "Couldn't reach the desk." } as Status & { error: string }; }
}

export function WhatsAppPanel() {
  const me = useMember();
  return (
    <>
      <div className="topbar"><h2>WhatsApp</h2><span className="grow" /></div>
      <div className="content">{!me ? <div className="empty">Loading…</div> : me.role === "owner" ? <WhatsAppBox /> : <div className="note">Only the owner can manage WhatsApp.</div>}</div>
    </>
  );
}

function WhatsAppBox() {
  const [s, setS] = useState<Status | null>(null);
  const [to, setTo] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [down, setDown] = useState(""); // shown until the desk answers again
  const [busy, setBusy] = useState(false);
  const [groups, setGroups] = useState<Group[] | null>(null);
  const loadGroups = useCallback(async () => {
    const r = await call("groups");
    if (r.groups) setGroups(r.groups); else setMsg({ ok: false, text: r.error ?? "Couldn't load your groups." });
  }, []);
  const phase = s?.phase;

  useEffect(() => {
    let alive = true;
    const load = async () => {
      const r = await call("status");
      if (!alive) return;
      setDown(r.error ?? "");
      if (!r.error) setS(r);
    };
    void load();
    const t = setInterval(load, phase === "qr" || phase === "connecting" ? 2500 : 15000);
    return () => { alive = false; clearInterval(t); };
  }, [phase]);

  const act = useCallback(async (action: string, extra: object = {}, done = "") => {
    setBusy(true); setMsg(null);
    const r = await call(action, extra);
    setBusy(false);
    if (r.error) { setMsg({ ok: false, text: r.error }); const now = await call("status"); if (!now.error) setS(now); }
    else { setS(r); if (done) setMsg({ ok: true, text: done }); }
    return !r.error;
  }, []);

  const alert = <>
    {down && <div className="msg err" role="status" style={{ marginTop: 0, marginBottom: 14 }}>{down}</div>}
    {msg && <div className={`msg ${msg.ok ? "ok" : "err"}`} role="status" style={{ marginTop: 0, marginBottom: 14 }}>{msg.text}</div>}
  </>;
  if (!s) return <>{alert}<div className="empty">Loading…</div></>;
  const connected = phase === "connected";
  const pref = (patch: Partial<Prefs>) => act("prefs", { prefs: patch });
  const pick = (key: "whatsapp_script_formats" | "whatsapp_script_languages", v: string, on: boolean) => {
    const next = on ? [...s.prefs[key], v] : s.prefs[key].filter((x) => x !== v);
    if (next.length) void pref({ [key]: next });
  };
  const canSend = connected && s.enabled && ((s.person && s.people.length > 0) || (s.groupOn && !!s.group));
  return (
    <>
      {alert}
      <div className="two">
        <div>
          <Power name="WhatsApp" on={s.enabled} disabled={busy} onClick={() => act("power", { enabled: !s.enabled }, `WhatsApp is ${s.enabled ? "off" : "on"}.`)}
            text={s.enabled ? "News goes to WhatsApp automatically, even if Telegram is off." : "Nothing is sent to WhatsApp. The number stays connected, so you won't need to scan again."} />

          <div className="box">
            <div className="bh"><h3>Act on a story from WhatsApp</h3><p>Reply to an alert with a number. It works like the Telegram buttons.</p></div>
            <div className="bb">
              <div className="row"><b>1</b> Shortlist &nbsp; <b>2</b> Write script &nbsp; <b>3</b> Ignore</div>
              <div className="note">Use WhatsApp&apos;s Reply on the alert itself, then send only the number. Anyone who gets the news can do this.</div>
            </div>
          </div>

          <div className="box">
            <div className="bh"><h3>What gets sent</h3><p>For WhatsApp only. Changes save straight away.</p></div>
            <div className="bb">
              {([["whatsapp_breaking", "Breaking news"], ["whatsapp_trending", "Trending and viral news"], ["whatsapp_digest", `Morning digest at ${s.digestTime}`], ["whatsapp_team_activity", "Team activity"]] as const).map(([k, l]) => (
                <div key={k} style={{ marginBottom: 8 }}><button type="button" className="toggle" disabled={busy} onClick={() => pref({ [k]: !s.prefs[k] })}>
                  <span className={`sw ${s.prefs[k] ? "on" : ""}`} />{l}</button></div>
              ))}
              <div className="note">Team activity means comments, scripts sent back or approved, and assigned stories. The digest time, quiet hours and what counts as breaking, trending or viral are shared with Telegram: <Link href="/alerts">change them on Alerts</Link>.</div>
            </div>
          </div>

          <div className="box">
            <div className="bh"><h3>&ldquo;Write script&rdquo; from WhatsApp</h3><p>What gets written when someone replies 2 to an alert.</p></div>
            <div className="bb grid2">
              {([["Format and time", "whatsapp_script_formats", [["long", "Long"], ["short", "Short"]]], ["Language", "whatsapp_script_languages", [["te", "Telugu"], ["en", "English"]]]] as const).map(([title, key, options]) => (
                <div key={key}>
                  <label className="f" style={{ marginTop: 0 }}>{title}</label>
                  {options.map(([v, l]) => (
                    <div key={v} className="row" style={{ gap: 10, marginBottom: 4 }}>
                      <label className="row" style={{ gap: 6 }}><input type="checkbox" disabled={busy} checked={s.prefs[key].includes(v)} onChange={(e) => pick(key, v, e.target.checked)} />{l}</label>
                      {(v === "long" || v === "short") && s.prefs[key].includes(v) && <TimeInput late format={v} seconds={s.prefs[`whatsapp_${v}_seconds` as const]} disabled={busy}
                        label={`Time for a ${l}`} onChange={(n) => void pref({ [`whatsapp_${v}_seconds`]: n })} />}
                    </div>
                  ))}
                </div>
              ))}
              <div>
                <label className="f" style={{ marginTop: 0 }}>AI model</label>
                <ModelPicker value={s.prefs.whatsapp_script_model} label="AI model for scripts from WhatsApp" disabled={busy} onChange={(m) => void pref({ whatsapp_script_model: m })} />
              </div>
            </div>
          </div>

          <div className="box">
            <div className="bh"><h3>Who gets the news</h3><p>One or more numbers, a group, or both.</p></div>
            <div className="bb">
              {!connected && <div className="note" style={{ marginTop: 0 }}>Connect a number first.</div>}
              <button type="button" className="toggle" disabled={busy} onClick={() => act("switches", { person: !s.person, groupOn: s.groupOn })}>
                <span className={`sw ${s.person ? "on" : ""}`} />Send to personal numbers</button>
              <label className="f">Personal numbers · {s.people.length}</label>
              {s.people.length === 0 && <div className="note" style={{ marginTop: 0 }}>No numbers yet.</div>}
              {s.people.map((n) => (
                <div key={n} className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                  <span>+{n}{n === s.me && <span className="muted"> · the sender, won&apos;t ring</span>}</span>
                  <button type="button" className="linkbtn" disabled={busy} aria-label={`Remove +${n}`} onClick={() => act("remove", { to: n }, `+${n} removed.`)}>Remove</button>
                </div>
              ))}
              <form onSubmit={async (e) => { e.preventDefault(); if (await act("add", { to }, "Added.")) setTo(""); }}>
                <label className="f" htmlFor="wa-to">Add a number</label>
                <input id="wa-to" className="inp" type="text" inputMode="tel" placeholder="10-digit number" disabled={!connected} value={to} onChange={(e) => setTo(e.target.value)} />
                <button type="submit" className="btn full" disabled={busy || !connected || !to.trim()}>Add number</button>
              </form>
              <div className="note">To add several at once, put commas between them. Up to 20 numbers. Each person gets the news in a private chat and can&apos;t see the others.</div>
              <button type="button" className="toggle" disabled={busy} style={{ marginTop: 18 }} onClick={() => act("switches", { person: s.person, groupOn: !s.groupOn })}>
                <span className={`sw ${s.groupOn ? "on" : ""}`} />Send to a group</button>
              <label className="f" htmlFor="wa-group">Group</label>
              {groups ? <select id="wa-group" className="inp" disabled={busy} value={s.group?.id ?? ""} onChange={(e) => act("group", { group: e.target.value }, e.target.value ? "Group saved." : "Group removed.")}>
                <option value="">No group</option>
                {s.group && !groups.some((g) => g.id === s.group?.id) && <option value={s.group.id}>{s.group.name} (not a member now)</option>}
                {groups.map((g) => <option key={g.id} value={g.id}>{g.name}{g.adminsOnly ? " (only admins can send)" : ""}</option>)}
              </select> : <div className="row">{s.group?.name ?? "No group chosen"}</div>}
              <button type="button" className="btn full" disabled={busy || !connected} onClick={loadGroups}>{groups ? "Refresh groups" : "Choose a group"}</button>
              <div className="note">Lists the groups the connected number belongs to. Add it to your group first.</div>
            </div>
          </div>
        </div>

        <div>
          <div className="box">
            <div className="bh"><h3>Connected number</h3><p>The WhatsApp number that sends the news.</p></div>
            <div className="bb">
              <div className="row"><span className={`okdot ${connected ? "" : "bad"}`} />
                {connected ? `Connected as +${s.me}` : phase === "qr" ? "Waiting for you to scan" : phase === "connecting" ? "Connecting…" : "Not connected"}</div>
              {s.note && <div className="note">{s.note}</div>}
              {phase === "off" && <button type="button" className="btn full" disabled={busy} onClick={() => act("connect")}>Show QR code</button>}
              {phase === "qr" && s.qr && <>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={s.qr} alt="WhatsApp QR code" width={240} height={240} style={{ display: "block", margin: "12px auto", background: "#fff" }} />
                <div className="note">On the phone that will send the news, open WhatsApp → Settings → Linked devices → Link a device, then scan this code.</div>
              </>}
              {connected && <button type="button" className="btn full" disabled={busy}
                onClick={() => { if (window.confirm("Disconnect this number and show a new QR code? No news goes to WhatsApp until you scan it.")) { setGroups(null); void act("change"); } }}>Change number</button>}
              {phase !== "off" && <button type="button" className="linkbtn" disabled={busy} onClick={() => act("disconnect")}>{connected ? "Disconnect" : "Cancel"}</button>}
              <div className="note">Use a spare number. This isn&apos;t an official WhatsApp connection, so WhatsApp can ban the number that scans.</div>
            </div>
          </div>

          <div className="box">
            <div className="bh"><h3>Send now</h3><p>Real news, sent to everyone switched on under Who gets the news.</p></div>
            <div className="bb">
              <button type="button" className="btn full" disabled={busy || !canSend} onClick={() => act("test")}>Send a test with the top story</button>
              <button type="button" className="btn full" disabled={busy || !canSend} onClick={() => act("digest")}>Send today&apos;s top news</button>
              {s.deliveries.map((d) => (
                <div key={d.id} className={`msg ${d.status === "refused" ? "err" : d.status === "delivered" ? "ok" : ""}`} role="status">
                  <b>{d.name}</b>: {d.status === "refused" ? d.reason
                    : d.status === "delivered" ? `delivered ${ago(d.at)}`
                    : d.status === "sent" ? `WhatsApp accepted it ${ago(d.at)}, but no phone has confirmed it yet` : "sending…"}
                </div>
              ))}
              <div className="note">Works while the desk is running. Alerts missed for over 2 hours aren&apos;t sent late.</div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
