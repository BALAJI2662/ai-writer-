"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { useMember } from "@/components/Shell";
import { Power } from "@/components/Power";
import { ModelPicker } from "@/components/ModelButton";
import { TimeInput } from "@/components/TimePicker";
import { useReturns } from "@/lib/desk/connection";
import type { DeskModel } from "@/lib/desk/models";
import { REGIONS, ago, type Region } from "@/lib/types";

type Settings = {
  alerts_enabled: boolean; outlet_threshold: number; window_minutes: number; min_importance: number;
  quiet_enabled: boolean; quiet_start: string; quiet_end: string; quiet_override_importance: number; team_activity_enabled: boolean;
  digest_enabled: boolean; digest_time: string; regions: Region[]; telegram_chat_id: number | null; updated_at: string;
  tg_script_formats: string[]; tg_script_languages: string[]; tg_short_seconds: number; tg_long_seconds: number; tg_script_model: DeskModel; codex_auto: boolean;
  telegram_paused_chat_id: number | null; whatsapp_enabled: boolean; trend_enabled: boolean; trend_outlets: number; viral_min: number | null;
};
type Status = { name: string; is_set: boolean; updated_at: string | null };
type Chat = { chat_id: number; type: string; title: string | null; last_seen_at: string };
type AlertRow = { id: number; kind: string; title: string | null; sent_at: string; action: string | null; action_by: string | null };

const hhmm = (t: string) => t.slice(0, 5);

export function AlertSettings({ view }: { view: "rules" | "telegram" }) {
  const [supabase] = useState(createClient);
  const me = useMember();
  const isOwner = me?.role === "owner";
  const [s, setS] = useState<Settings | null>(null);
  const [status, setStatus] = useState<Status[]>([]);
  const [chats, setChats] = useState<Chat[]>([]);
  const [log, setLog] = useState<AlertRow[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const [failed, setFailed] = useState(false);
  const returns = useReturns();
  const touched = useRef(false); // there are unsaved changes: loading again must not wipe them

  useEffect(() => {
    let alive = true;
    Promise.all([
      supabase.from("alert_settings").select("*").eq("id", 1).single(),
      supabase.rpc("integration_status"),
      supabase.from("telegram_chats").select("*").order("last_seen_at", { ascending: false }),
      supabase.from("alerts").select("id,kind,title,sent_at,action,action_by").order("sent_at", { ascending: false }).limit(25),
    ]).then(([a, b, c, d]) => {
      if (!alive) return;
      setFailed(!!a.error);
      if (!a.error) setS((old) => (old && touched.current ? old : a.data as Settings));
      if (!b.error) setStatus(b.data as Status[]);
      if (!c.error) setChats(c.data as Chat[]);
      if (!d.error) setLog(d.data as AlertRow[]);
    });
    return () => { alive = false; };
  }, [supabase, version, returns]);
  useEffect(() => {
    if (!failed) return;
    const i = setInterval(reload, 10000);
    return () => clearInterval(i);
  }, [failed, reload]);

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => { touched.current = true; setS((old) => old && { ...old, [k]: v }); };
  const telegramOn = !!s?.telegram_chat_id;
  const keySet = (n: string) => status.find((x) => x.name === n)?.is_set ?? false;

  async function save() {
    if (!s) return;
    setBusy(true); setMsg(null);
    // Each page saves only its own settings.
    const { error } = await supabase.from("alert_settings").update(view === "telegram" ? {
      ...(telegramOn || !s.telegram_paused_chat_id ? { telegram_chat_id: s.telegram_chat_id } : {}),
      team_activity_enabled: s.team_activity_enabled, tg_script_formats: s.tg_script_formats, tg_script_languages: s.tg_script_languages,
      tg_short_seconds: s.tg_short_seconds, tg_long_seconds: s.tg_long_seconds, tg_script_model: s.tg_script_model,
    } : {
      alerts_enabled: s.alerts_enabled, outlet_threshold: s.outlet_threshold, window_minutes: s.window_minutes,
      min_importance: s.min_importance, quiet_enabled: s.quiet_enabled, quiet_start: s.quiet_start, quiet_end: s.quiet_end,
      quiet_override_importance: s.quiet_override_importance, digest_enabled: s.digest_enabled,
      digest_time: s.digest_time, regions: s.regions, trend_enabled: s.trend_enabled, trend_outlets: s.trend_outlets, viral_min: s.viral_min,
    }).eq("id", 1);
    setBusy(false);
    setMsg(error ? { ok: false, text: error.message } : { ok: true, text: "Settings saved." });
    if (!error) { touched.current = false; reload(); }
  }
  // Saved at once, without touching other unsaved changes on the page.
  async function power(channel: "telegram" | "whatsapp", on: boolean) {
    if (!s) return;
    setBusy(true); setMsg(null);
    const { error } = await supabase.rpc(channel === "telegram" ? "set_telegram" : "set_whatsapp", { p_on: on });
    setBusy(false);
    if (error) return setMsg({ ok: false, text: error.message });
    setS(channel === "whatsapp" ? { ...s, whatsapp_enabled: on } : on
      ? { ...s, telegram_chat_id: s.telegram_chat_id ?? s.telegram_paused_chat_id, telegram_paused_chat_id: null }
      : { ...s, telegram_paused_chat_id: s.telegram_chat_id, telegram_chat_id: null });
    setMsg({ ok: true, text: `${channel === "telegram" ? "Telegram" : "WhatsApp"} is ${on ? "on" : "off"}.` });
  }
  async function autoReview(on: boolean) {
    if (!s) return;
    setBusy(true); setMsg(null);
    const { error } = await supabase.from("alert_settings").update({ codex_auto: on }).eq("id", 1);
    setBusy(false);
    if (error) return setMsg({ ok: false, text: error.message });
    setS({ ...s, codex_auto: on });
    setMsg({ ok: true, text: `Codex auto-review is ${on ? "on" : "off"}.` });
  }
  async function connectKeys() {
    setBusy(true); setMsg(null);
    const r = await fetch("/api/connect-keys", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).then((x) => x.json()).catch(() => ({ ok: false, error: "Couldn't reach the app." }));
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: r.message } : { ok: false, text: r.error });
    reload();
  }
  async function testAlert() {
    setMsg(null);
    const { data, error } = await supabase.rpc("request_test_alert");
    setMsg(error ? { ok: false, text: error.message } : { ok: true, text: String(data) });
    setTimeout(reload, 6000);
  }

  const chatLabel = (c: Chat) => `${c.title || "Untitled"} (${c.type === "private" ? "private chat" : c.type})`;
  const chatId = s?.telegram_chat_id ?? s?.telegram_paused_chat_id ?? null;
  const knownChat = chats.some((c) => c.chat_id === chatId);


  return (
    <>
      <div className="topbar"><h2>{view === "rules" ? "Alerts" : "Telegram"}</h2><span className="grow" />
        {s && <span className="fetchinfo">Settings changed {ago(s.updated_at)}</span>}
      </div>
      <div className="content">
        {msg && <div className={`msg ${msg.ok ? "ok" : "err"}`} style={{ marginTop: 0, marginBottom: 14 }}>{msg.text}</div>}
        {!isOwner && <div className="note" style={{ marginTop: 0, marginBottom: 14 }}>Only the owner can change these settings.</div>}
        {!s ? <div className="empty">{failed ? "Couldn't load the settings. Trying again…" : "Loading…"}</div> : (
          <div className="two">
            <div>
              {view === "rules" ? <>
              <div className="box">
                <div className="bh"><h3>Breaking alerts</h3><p>An alert goes out when enough outlets report a story in the time below, or when a very important one, such as a disaster, has 2+ outlets. Stories Codex has just read must also be urgent.</p></div>
                <div className="bb">
                  <Toggle on={s.alerts_enabled} label="Send breaking alerts" disabled={!isOwner} onClick={() => set("alerts_enabled", !s.alerts_enabled)} />
                  <div className="grid2">
                    <Num label="Outlets needed" hint="different outlets" value={s.outlet_threshold} min={2} max={20} disabled={!isOwner} onChange={(v) => set("outlet_threshold", v)} />
                    <div><label className="f">Within</label>
                      <select className="inp" disabled={!isOwner} value={s.window_minutes} onChange={(e) => set("window_minutes", Number(e.target.value))}>
                        {[30, 60, 120, 180].map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? "s" : ""}`}</option>)}
                      </select></div>
                    <Num label="Or importance at least" hint="out of 10, with 2+ outlets" value={s.min_importance} min={5} max={10} disabled={!isOwner} onChange={(v) => set("min_importance", v)} />
                    <div><label className="f">Tabs to alert on</label>
                      <div className="row" style={{ minHeight: 38 }}>
                        {REGIONS.map((r) => (
                          <label key={r.id} className="row" style={{ gap: 4, fontSize: 13 }}>
                            <input type="checkbox" disabled={!isOwner} checked={s.regions.includes(r.id)}
                              onChange={(e) => set("regions", e.target.checked ? [...s.regions, r.id] : s.regions.length > 1 ? s.regions.filter((x) => x !== r.id) : s.regions)} />
                            {r.id === "ap" ? "AP & TS" : r.label}
                          </label>
                        ))}
                      </div></div>
                  </div>
                </div>
              </div>

              <div className="box">
                <div className="bh"><h3>Trending and viral news</h3><p>Sent automatically when many outlets pick up a story within 3 hours, when 3+ outlets report a story with a high viral score, or when an important story builds up over a day. Held until quiet hours end.</p></div>
                <div className="bb grid2" style={{ alignItems: "end" }}>
                  <Toggle on={s.trend_enabled} label="Send trending and viral news" disabled={!isOwner} onClick={() => set("trend_enabled", !s.trend_enabled)} />
                  <Num label="Outlets needed" hint="within 3 hours" value={s.trend_outlets} min={4} max={30} disabled={!isOwner || !s.trend_enabled} onChange={(v) => set("trend_outlets", v)} />
                  <div />
                  <div><label className="f" htmlFor="viral-min">Viral score at least</label>
                    <select id="viral-min" className="inp" disabled={!isOwner || !s.trend_enabled} value={s.viral_min ?? ""} onChange={(e) => set("viral_min", e.target.value ? Number(e.target.value) : null)}>
                      {[5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>{n} out of 10</option>)}<option value="">Off</option>
                    </select></div>
                </div>
              </div>

              <div className="box">
                <div className="bh"><h3>Quiet hours</h3><p>No breaking alerts at night, except very important stories. India time. Collecting news, scoring and writing scripts keep running either way.</p></div>
                <div className="bb grid2">
                  <Toggle on={s.quiet_enabled} label={s.quiet_enabled ? "Quiet hours on" : "Quiet hours off: alerts any time"} disabled={!isOwner} onClick={() => set("quiet_enabled", !s.quiet_enabled)} />
                  <div />
                  <div><label className="f" style={{ marginTop: 0 }}>From</label><input className="inp" type="time" disabled={!isOwner || !s.quiet_enabled} value={hhmm(s.quiet_start)} onChange={(e) => { if (e.target.value) set("quiet_start", e.target.value); }} /></div>
                  <div><label className="f" style={{ marginTop: 0 }}>Until</label><input className="inp" type="time" disabled={!isOwner || !s.quiet_enabled} value={hhmm(s.quiet_end)} onChange={(e) => { if (e.target.value) set("quiet_end", e.target.value); }} /></div>
                  <Num label="Still alert if importance at least" hint="out of 10" value={s.quiet_override_importance} min={5} max={10} disabled={!isOwner || !s.quiet_enabled} onChange={(v) => set("quiet_override_importance", v)} />
                </div>
              </div>

              <div className="box">
                <div className="bh"><h3>Morning digest</h3><p>The top 5 stories from each tab in the last 24 hours, once a day.</p></div>
                <div className="bb grid2" style={{ alignItems: "end" }}>
                  <Toggle on={s.digest_enabled} label="Send the digest" disabled={!isOwner} onClick={() => set("digest_enabled", !s.digest_enabled)} />
                  <div><label className="f" style={{ marginTop: 0 }}>At</label><input className="inp" type="time" disabled={!isOwner} value={hhmm(s.digest_time)} onChange={(e) => { if (e.target.value) set("digest_time", e.target.value); }} /></div>
                </div>
              </div>

              </> : <>
                <Power name="Telegram" on={telegramOn} disabled={!isOwner || busy || (!telegramOn && !s.telegram_paused_chat_id)} onClick={() => power("telegram", !telegramOn)}
                  text={telegramOn ? "Alerts, the digest and team messages are being sent to Telegram." : s.telegram_paused_chat_id ? "Telegram is off. Nothing is sent there, and its buttons don't work. WhatsApp isn't affected." : "Choose a chat under Where alerts go to start."} />
              <div className="box">
                <div className="bh"><h3>Team activity</h3><p>A Telegram message when someone comments, a script is sent back or approved, or a story is assigned to someone. Your own actions aren&apos;t sent to your private chat.</p></div>
                <div className="bb">
                  <Toggle on={s.team_activity_enabled} label="Send team activity to Telegram" disabled={!isOwner} onClick={() => set("team_activity_enabled", !s.team_activity_enabled)} />
                </div>
              </div>

              <div className="box">
                <div className="bh"><h3>&ldquo;Write script&rdquo; from an alert</h3><p>What gets written when someone taps ✍️ Write script on Telegram. WhatsApp has its own choice on its page. On the desk you choose each time.</p></div>
                <div className="bb grid2">
                  <div>
                    <label className="f" style={{ marginTop: 0 }}>Format and time</label>
                    {([["long", "Long"], ["short", "Short"]] as const).map(([v, l]) => (
                      <div key={v} className="row" style={{ gap: 10, marginBottom: 4 }}><label className="row" style={{ gap: 6 }}>
                        <input type="checkbox" disabled={!isOwner} checked={s.tg_script_formats.includes(v)}
                          onChange={(e) => set("tg_script_formats", e.target.checked ? [...s.tg_script_formats, v] : s.tg_script_formats.length > 1 ? s.tg_script_formats.filter((x) => x !== v) : s.tg_script_formats)} />{l}
                      </label>
                      {s.tg_script_formats.includes(v) && <TimeInput format={v} seconds={s[`tg_${v}_seconds` as const]} disabled={!isOwner} label={`Time for a ${l}`} onChange={(n) => set(`tg_${v}_seconds` as const, n)} />}
                      </div>
                    ))}
                  </div>
                  <div>
                    <label className="f" style={{ marginTop: 0 }}>Language</label>
                    {([["te", "Telugu"], ["en", "English"]] as const).map(([v, l]) => (
                      <label key={v} className="row" style={{ gap: 6, marginBottom: 4 }}>
                        <input type="checkbox" disabled={!isOwner} checked={s.tg_script_languages.includes(v)}
                          onChange={(e) => set("tg_script_languages", e.target.checked ? [...s.tg_script_languages, v] : s.tg_script_languages.length > 1 ? s.tg_script_languages.filter((x) => x !== v) : s.tg_script_languages)} />{l}
                      </label>
                    ))}
                  </div>
                  <div>
                    <label className="f" style={{ marginTop: 0 }}>AI model</label>
                    <ModelPicker value={s.tg_script_model} label="AI model for scripts from Telegram" disabled={!isOwner} onChange={(m) => set("tg_script_model", m)} />
                  </div>
                </div>
              </div>

              </>}
              {isOwner && <button className="btn primary" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save settings"}</button>}

              {view === "rules" && <>
              <div className="box" style={{ marginTop: 18 }}>
                <div className="bh"><h3>Recent messages</h3></div>
                <div className="bb" style={{ padding: 0 }}>
                  {log.length === 0 ? <div className="note" style={{ padding: "0 16px 14px" }}>Nothing sent yet.</div> : (
                    <table className="tbl log" style={{ border: 0, boxShadow: "none" }}>
                      <tbody>
                        {log.map((a) => (
                          <tr key={a.id}>
                            <td style={{ width: 90 }}><span className={`pill ${a.kind === "breaking" ? "st-scripting" : a.kind === "digest" ? "st-shortlisted" : "st-new"}`}>{a.kind === "breaking" ? "Breaking" : a.kind === "trending" ? "Trending" : a.kind === "digest" ? "Digest" : "Test"}</span></td>
                            <td>{a.title}</td>
                            <td className="muted by" style={{ fontSize: 12 }}>{a.action ? `${a.action} by ${a.action_by}` : ""}</td>
                            <td className="muted" style={{ fontSize: 12, whiteSpace: "nowrap" }}>{ago(a.sent_at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
              </>}
            </div>

            <div>
              {view === "rules" ? <>
                <div className="box">
                  <div className="bh"><h3>Where alerts go</h3><p>These switches work straight away. Each one is separate.</p></div>
                  <div className="bb">
                    <div className="row" style={{ gap: "4px 20px" }}>
                    <Toggle on={telegramOn} label={telegramOn ? "Telegram on" : "Telegram off"} disabled={!isOwner || busy || (!telegramOn && !s.telegram_paused_chat_id)} onClick={() => power("telegram", !telegramOn)} />
                    <Toggle on={s.whatsapp_enabled} label={s.whatsapp_enabled ? "WhatsApp on" : "WhatsApp off"} disabled={!isOwner || busy} onClick={() => power("whatsapp", !s.whatsapp_enabled)} />
                    </div>
                    <div className="note"><Link href="/telegram">Telegram settings</Link> · <Link href="/whatsapp">WhatsApp settings</Link></div>
                  </div>
                </div>
                <div className="box">
                  <div className="bh"><h3>Codex reviews</h3></div>
                  <div className="bb">
                  <Toggle on={s.codex_auto} label="Codex auto-review" disabled={!isOwner || busy} onClick={() => autoReview(!s.codex_auto)} />
                  <p className="note">The same switch as on the News desk; it works straight away. Codex scores every new headline and reads the reports of likely top stories every few minutes, while the owner has a desk page open or Background work is on in AI Settings. It uses the owner’s ChatGPT allowance and stops at 85% of it, so scripts can still be written.</p>
                  </div>
                </div>
              </> : <>
              <div className="box">
                <div className="bh"><h3>Connections</h3><p>Keys are stored encrypted in Supabase and are never shown again.</p></div>
                <div className="bb">
                  <div className="row"><span className={`okdot ${keySet("telegram_bot_token") ? "" : "bad"}`} />Telegram bot</div>
                  {isOwner && (
                    <>
                      <button className="btn full" disabled={busy} onClick={connectKeys}>Connect Telegram bot</button>
                      <div className="note">Reads only TELEGRAM_BOT_TOKEN from <code>web/.env.local</code>. No AI API key is used.</div>
                    </>
                  )}
                </div>
              </div>

              <div className="box">
                <div className="bh"><h3>Where alerts go</h3><p>Your private chat with the bot, or a team group the bot was added to.</p></div>
                <div className="bb">
                  <select className="inp" disabled={!isOwner || !!s.telegram_paused_chat_id} value={chatId ?? ""} onChange={(e) => set("telegram_chat_id", e.target.value ? Number(e.target.value) : null)}>
                    <option value="">Not set</option>
                    {!knownChat && chatId && <option value={chatId}>Chat {chatId}</option>}
                    {chats.map((c) => <option key={c.chat_id} value={c.chat_id}>{chatLabel(c)}</option>)}
                  </select>
                  <div className="note">To use a group: add the bot to the group and send <code>/start</code> there. The group then appears in this list. Choose it and click Save settings.</div>
                  {isOwner && <button className="btn full" onClick={testAlert} disabled={!telegramOn || !keySet("telegram_bot_token")}>Send a test alert</button>}
                </div>
              </div>

              </>}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function Toggle({ on, label, onClick, disabled }: { on: boolean; label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="toggle" onClick={onClick} disabled={disabled} style={{ marginBottom: 4 }}>
      <span className={`sw ${on ? "on" : ""}`} />{label}
    </button>
  );
}

function Num({ label, hint, value, min, max, onChange, disabled }: { label: string; hint?: string; value: number; min: number; max: number; onChange: (v: number) => void; disabled?: boolean }) {
  const [typed, setTyped] = useState<string | null>(null); // while typing, the box shows what was typed
  const done = () => {
    if (typed?.trim() && Number.isFinite(Number(typed))) onChange(Math.round(Math.max(min, Math.min(max, Number(typed)))));
    setTyped(null);
  };
  return (
    <div>
      <label className="f">{label}{hint && <span className="muted" style={{ fontWeight: 400 }}> · {hint}</span>}</label>
      <input className="inp" type="number" min={min} max={max} value={typed ?? value} disabled={disabled} aria-label={label} onBlur={done}
        onKeyDown={(e) => { if (e.key === "Enter") done(); }}
        onChange={(e) => { setTyped(e.target.value); const n = Number(e.target.value); if (e.target.value && Number.isInteger(n) && n >= min && n <= max) onChange(n); }} />
    </div>
  );
}
