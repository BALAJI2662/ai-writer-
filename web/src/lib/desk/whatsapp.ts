import { appendFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { WAMessage, WASocket, proto } from "baileys";
import { DATA_DIR } from "./server";
import { messageText, noteText, phoneDigits, replyAction, type Note, type OutboxItem } from "./whatsappText";

// The WhatsApp login lives outside the project, so project backups never contain it.
const DIR = join(DATA_DIR, "whatsapp");
const AUTH = join(DIR, "session");
const CONFIG = join(DIR, "config.json");
const LOG = join(DIR, "delivery.log");
const POLL_MS = 20_000;

// Every number gets its own message, and many at once looks like spam to WhatsApp, so the list is limited.
const MAX_PEOPLE = 20;
type Config = { token?: string; people: { to: string; jid: string }[]; person: boolean; group?: { id: string; name: string }; groupOn: boolean };
type Phase = "off" | "connecting" | "qr" | "connected";
// What WhatsApp said about the last message to each chat. "sent" only means WhatsApp accepted it.
export type Delivery = { id: string; name: string; status: "sending" | "sent" | "delivered" | "refused"; reason: string; at: string };
type Node = { tag: string; attrs: Record<string, string>; content?: unknown };
type State = {
  last: Map<string, Delivery>; handled: Set<string>;
  phase: Phase; qr: string | null; me: string | null; note: string; lastSent: string | null;
  sock: WASocket | null; run: number; retries: number; polling: boolean;
  timer: ReturnType<typeof setInterval> | null; sent: Map<string, proto.IMessage>; delivered: Map<number, Set<string>>;
};
// Next bundles the startup hook and the API route separately; share one connection between them.
const store = globalThis as typeof globalThis & { __deskWhatsApp?: State };
const st: State = (store.__deskWhatsApp ??= {
  last: new Map(), handled: new Set(), phase: "off", qr: null, me: null, note: "", lastSent: null, sock: null, run: 0, retries: 0, polling: false, timer: null, sent: new Map(), delivered: new Map(),
});

export class WhatsAppError extends Error {}

async function config(): Promise<Config> {
  try {
    // Earlier versions saved a single number as to/toJid.
    const { to, toJid, ...c } = JSON.parse(await readFile(CONFIG, "utf8"));
    return { person: true, groupOn: true, people: to && toJid ? [{ to, jid: toJid }] : [], ...c };
  } catch { return { person: true, groupOn: true, people: [] }; }
}
async function saveConfig(patch: Partial<Config>) {
  const next = { ...(await config()), ...patch };
  await mkdir(DIR, { recursive: true });
  await writeFile(CONFIG, JSON.stringify(next), { mode: 0o600 });
}
async function paired() {
  try { return !!JSON.parse(await readFile(join(AUTH, "creds.json"), "utf8")).me?.id; } catch { return false; }
}

export async function whatsappStatus() {
  const c = await config();
  return { phase: st.phase, qr: st.phase === "qr" ? st.qr : null, me: st.me, note: st.note, lastSent: st.lastSent,
    people: c.people.map((p) => p.to), person: c.person, group: c.group ?? null, groupOn: c.groupOn,
    deliveries: [...st.last.values()] };
}

export async function resumeWhatsApp() {
  if (st.phase === "off" && await paired()) await open();
}
// Registering starts from now, so a new connection never sends old alerts.
export async function connectWhatsApp(register: () => Promise<string>) {
  if (st.phase !== "off") return;
  st.note = "";
  if (!await paired()) await rm(AUTH, { recursive: true, force: true });
  await saveConfig({ token: await register() });
  await open();
}

async function open() {
  const run = ++st.run;
  st.phase = "connecting"; st.qr = null;
  try {
    const { default: makeWASocket, useMultiFileAuthState: fileAuth, Browsers, DisconnectReason } = await import("baileys");
    const { default: pino } = await import("pino");
    const { default: QRCode } = await import("qrcode");
    await mkdir(AUTH, { recursive: true });
    const { state, saveCreds } = await fileAuth(AUTH);
    if (run !== st.run) return;
    const sock = makeWASocket({
      auth: state, logger: pino({ level: "silent" }), browser: Browsers.windows("AI News Desk"),
      markOnlineOnConnect: false, syncFullHistory: false, shouldSyncHistoryMessage: () => false,
      getMessage: async (key) => st.sent.get(key.id ?? ""),
    });
    st.sock = sock;
    sock.ws.on("CB:ack,class:message", (n: Node) => onAck(n));
    sock.ws.on("CB:receipt", (n: Node) => onReceipt(n));
    sock.ev.on("messages.upsert", ({ messages }) => { for (const m of messages) void onMessage(m); });
    sock.ev.on("creds.update", saveCreds);
    sock.ev.on("connection.update", async (u) => {
      if (run !== st.run) return;
      if (u.qr) {
        const image = await QRCode.toDataURL(u.qr, { margin: 2, width: 280 });
        if (run === st.run && st.phase !== "connected") { st.qr = image; st.phase = "qr"; }
      }
      if (u.connection === "open") {
        st.phase = "connected"; st.qr = null; st.retries = 0; st.note = "";
        st.me = sock.user?.id?.split(/[:@]/)[0] ?? null;
        st.timer ??= setInterval(() => { void poll(); }, POLL_MS);
        void poll();
      }
      if (u.connection === "close") {
        const code = (u.lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
        st.sock = null;
        if (code === DisconnectReason.loggedOut || code === DisconnectReason.forbidden) {
          halt(code === DisconnectReason.forbidden ? "WhatsApp has blocked this number from connecting." : "WhatsApp was unlinked. Scan a new QR code to reconnect.");
          await rm(AUTH, { recursive: true, force: true });
        } else if (code === DisconnectReason.connectionReplaced) {
          halt("WhatsApp is connected from another desk window or port. Close that one, then connect here.");
        } else if (code !== DisconnectReason.restartRequired && !await paired()) {
          halt("The QR code expired. Show a new one to try again.");
        } else {
          st.phase = "connecting";
          const wait = code === DisconnectReason.restartRequired ? 0 : Math.min(300_000, 5_000 * 2 ** st.retries++);
          setTimeout(() => { if (run === st.run) void open(); }, wait);
        }
      }
    });
  } catch {
    if (run === st.run) halt("WhatsApp could not start. Restart the desk and try again.");
  }
}

function halt(note: string) {
  st.run++; st.phase = "off"; st.qr = null; st.me = null; st.note = note; st.retries = 0;
  if (st.timer) clearInterval(st.timer);
  st.timer = null; st.sock = null; st.last.clear();
}

export async function disconnectWhatsApp() {
  const sock = st.sock;
  halt("");
  try { await sock?.logout(); } catch { /* already closed; the owner can also unlink it from the phone */ }
  sock?.end(undefined);
  await rm(AUTH, { recursive: true, force: true });
  await saveConfig({ token: undefined });
}

export async function addPeople(raw: string) {
  if (st.phase !== "connected" || !st.sock) throw new WhatsAppError("Connect WhatsApp first.");
  const parts = raw.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);
  if (!parts.length) throw new WhatsAppError("Enter a number first.");
  const c = await config(), people = [...c.people], problems: string[] = [];
  let added = 0;
  for (const part of parts) {
    const to = phoneDigits(part);
    if (!to) { problems.push(`${part}: enter 10 digits, or include the country code`); continue; }
    if (people.some((p) => p.to === to)) { problems.push(`+${to} is already on the list`); continue; }
    if (people.length >= MAX_PEOPLE) { problems.push(`+${to}: the limit is ${MAX_PEOPLE} numbers; use a group for more`); continue; }
    const found = (await st.sock.onWhatsApp(to))?.[0];
    if (!found?.exists) { problems.push(`+${to} isn't on WhatsApp`); continue; }
    people.push({ to, jid: found.jid }); added++;
  }
  if (added) await saveConfig({ people });
  if (problems.length) throw new WhatsAppError(`${added ? `Added ${added}. ` : ""}Not added: ${problems.join("; ")}.`);
}
export async function removePerson(to: string) {
  const c = await config(), gone = c.people.find((p) => p.to === to);
  await saveConfig({ people: c.people.filter((p) => p.to !== to) });
  if (gone) st.last.delete(gone.jid);
}
export async function listGroups() {
  if (st.phase !== "connected" || !st.sock) throw new WhatsAppError("Connect WhatsApp first.");
  return Object.values(await st.sock.groupFetchAllParticipating())
    .filter((g) => !g.isCommunity)
    .map((g) => ({ id: g.id, name: g.subject || "Unnamed group", adminsOnly: !!g.announce }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
export async function setGroup(id: string) {
  if (!id) return saveConfig({ group: undefined });
  const g = (await listGroups()).find((x) => x.id === id);
  if (!g) throw new WhatsAppError("The connected number isn't in that group any more. Refresh the list.");
  await saveConfig({ group: { id: g.id, name: g.name } });
}
export const setSwitches = (person: boolean, groupOn: boolean) => saveConfig({ person, groupOn });
type Target = { jid: string; name: string };
function targets(c: Config) {
  const list: Target[] = [];
  if (c.person) for (const p of c.people) list.push({ jid: p.jid, name: "+" + p.to });
  if (c.groupOn && c.group) list.push({ jid: c.group.id, name: c.group.name });
  return list;
}

// Phone numbers and WhatsApp ids are cut to their last 4 digits before they reach the log.
const mask = (s = "") => s.replace(/\d+(?=\d{4})/g, "…");
async function log(line: string) {
  try {
    if (((await stat(LOG).catch(() => null))?.size ?? 0) > 200_000) await rm(LOG, { force: true });
    await appendFile(LOG, `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
  } catch { /* the log is only for troubleshooting */ }
}
const byId = (id?: string) => [...st.last.values()].find((d) => d.id === id);

function refusal(code: string) {
  if (code === "463") return "WhatsApp isn't letting the connected number start this chat. From the receiving phone, send any message to the connected number, then test again.";
  return `WhatsApp refused the message (code ${code}).`;
}
function onAck({ attrs }: Node) {
  const d = byId(attrs.id);
  if (!d) return;
  void log(`ack ${d.id.slice(-6)} from=${mask(attrs.from)} error=${attrs.error ?? "none"}`);
  if (attrs.error) { d.status = "refused"; d.reason = refusal(attrs.error); }
  else if (d.status === "sending") d.status = "sent";
}
function onReceipt({ attrs, content }: Node) {
  const ids = [attrs.id];
  for (const list of Array.isArray(content) ? content as Node[] : [])
    if (list.tag === "list" && Array.isArray(list.content)) ids.push(...(list.content as Node[]).map((i) => i.attrs?.id));
  for (const id of ids) {
    const d = byId(id);
    if (!d) continue;
    void log(`receipt ${d.id.slice(-6)} from=${mask(attrs.from)} participant=${mask(attrs.participant)} type=${attrs.type ?? "delivered"}`);
    const self = d.name === "+" + st.me;
    // "sender" comes from the connected number's own devices; "retry" means a device couldn't read it yet.
    if (!attrs.type || attrs.type === "read" || (self && attrs.type === "sender")) d.status = "delivered";
  }
}

// Someone replied to one of our alerts with 1, 2 or 3. Every other message is ignored and never stored.
async function onMessage(m: WAMessage) {
  const id = m.key.id, chat = m.key.remoteJid;
  if (!id || !chat || !m.message || st.handled.has(id) || !st.sock) return;
  const { extractMessageContent, areJidsSameUser } = await import("baileys");
  const ext = extractMessageContent(m.message)?.extendedTextMessage;
  const quoted = ext?.contextInfo?.stanzaId, action = replyAction(ext?.text ?? "");
  if (!quoted || !action || Number(m.messageTimestamp ?? 0) * 1000 < Date.now() - 2 * 3600_000) return;
  const c = await config();
  // Only the chats the desk sends alerts to may act on stories. WhatsApp may name a person by a private id instead of the number.
  const known = [chat, m.key.remoteJidAlt, chat.endsWith("@lid") ? await st.sock.signalRepository.lidMapping.getPNForLID(chat) : null];
  if (!c.token || !targets(c).some((t) => known.some((k) => k && (k === t.jid || (!t.jid.endsWith("@g.us") && areJidsSameUser(k, t.jid)))))) return;
  if (st.handled.has(id)) return;
  st.handled.add(id);
  if (st.handled.size > 500) st.handled.delete(st.handled.values().next().value!);
  let answer: string | null;
  try {
    answer = await rpc<string | null>("wa_reply", { p_token: c.token, p_message: quoted, p_action: action, p_by: m.pushName || (m.key.fromMe ? st.sock.user?.name : "") || "Someone" });
  } catch { answer = "Something went wrong. Try again from the desk."; }
  void log(`reply ${id.slice(-6)} action=${action} answered=${answer ? "yes" : "unknown alert"}`);
  if (answer) await st.sock?.sendMessage(chat, { text: answer }, { quoted: m }).catch(() => {});
}

async function send(jid: string, name: string, text: string) {
  if (st.phase !== "connected" || !st.sock) throw new WhatsAppError("WhatsApp isn't connected.");
  const { generateMessageIDV2 } = await import("baileys");
  const d: Delivery = { id: generateMessageIDV2(st.sock.user?.id), name, status: "sending", reason: "", at: new Date().toISOString() };
  st.last.set(jid, d);
  void log(`send ${d.id.slice(-6)} to=${mask(jid)}`);
  let m;
  try { m = await st.sock.sendMessage(jid, { text, linkPreview: null }, { messageId: d.id }); } catch (e) {
    d.status = "refused"; d.reason = "The desk couldn't send the message.";
    void log(`failed ${d.id.slice(-6)} ${mask(e instanceof Error ? e.message : "unknown")}`);
    throw e;
  }
  if (m?.key.id && m.message) {
    st.sent.set(m.key.id, m.message);
    if (st.sent.size > 50) st.sent.delete(st.sent.keys().next().value!);
  }
  st.lastSent = new Date().toISOString();
  return d.id;
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
// One bad number must not stop the others. If WhatsApp itself dropped, stop and retry later.
async function toEach(list: Target[], done: Set<string>, one: (t: Target) => Promise<unknown>) {
  for (const t of list) {
    if (done.has(t.jid)) continue;
    try { await one(t); } catch (e) { if (st.phase !== "connected") throw e; }
    done.add(t.jid);
    if (t !== list.at(-1)) await pause(1_000 + Math.random() * 1_500);
  }
}
// Remember which story a message was about, so replies to it work.
async function sendStory(token: string, t: { jid: string; name: string }, item: OutboxItem, head?: string) {
  const id = await send(t.jid, t.name, messageText(item, head));
  if (item.story_id) await rpc("wa_sent", { p_token: token, p_message: id, p_story: item.story_id, p_alert: item.id }).catch(() => {});
}
// Sends real news now: the top story, or the current top 5 for each tab.
export async function sendNow(kind: "story" | "digest") {
  const c = await config();
  const list = targets(c);
  if (!list.length) throw new WhatsAppError("Add a number or choose a group, and switch it on, first.");
  const { story, digest } = await rpc<{ story: OutboxItem | null; digest: OutboxItem }>("wa_latest", { p_token: c.token ?? "" });
  if (kind === "story" ? !story : !digest.stories?.length) throw new WhatsAppError("There's no recent news to send yet.");
  await toEach(list, new Set(), (t) => kind === "story" ? sendStory(c.token ?? "", t, story!, "🧪 *TEST ALERT*") : send(t.jid, t.name, messageText(digest, "📰 *Top news now*")));
  // Wait for WhatsApp's answer, so the page can say what really happened.
  const waiting = () => list.some((t) => ["sending", "sent"].includes(st.last.get(t.jid)?.status ?? ""));
  for (let i = 0; i < 24 && waiting(); i++) await new Promise((r) => setTimeout(r, 500));
}

async function rpc<T>(name: string, body: object): Promise<T> {
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
  const r = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: "POST", headers: { apikey: key, "Content-Type": "application/json" }, body: JSON.stringify(body),
    cache: "no-store", signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`${name} ${r.status}`);
  return (r.status === 204 ? null : await r.json()) as T;
}

async function poll() {
  if (st.polling || st.phase !== "connected") return;
  st.polling = true;
  try {
    const c = await config();
    // With nowhere to send, still move past alerts so they don't pile up.
    if (!c.token) return;
    const list = targets(c);
    for (const item of await rpc<OutboxItem[]>("wa_next", { p_token: c.token })) {
      // If one chat fails, the retry skips chats that already got this alert.
      const done = st.delivered.get(item.id) ?? new Set<string>();
      st.delivered.set(item.id, done);
      await toEach(list, done, (t) => sendStory(c.token!, t, item));
      await rpc("wa_done", { p_token: c.token, p_id: item.id });
      st.delivered.delete(item.id);
      await new Promise((r) => setTimeout(r, 2_000 + Math.random() * 3_000));
    }
    // Team activity and "Script ready". Negative ids keep these apart from alerts in the retry list.
    for (const n of await rpc<Note[]>("wa_notes", { p_token: c.token })) {
      const done = st.delivered.get(-n.id) ?? new Set<string>();
      st.delivered.set(-n.id, done);
      // The owner's own actions: skip when the only reader is one personal number, as Telegram does in a private chat.
      const readers = n.group_only && list.length === 1 && !list[0].jid.endsWith("@g.us") ? [] : list;
      await toEach(readers, done, (t) => send(t.jid, t.name, noteText(n)));
      await rpc("wa_note_done", { p_token: c.token, p_id: n.id });
      st.delivered.delete(-n.id);
      await new Promise((r) => setTimeout(r, 2_000 + Math.random() * 3_000));
    }
    st.note = "";
  } catch {
    st.note = "The last check for alerts failed. It will retry shortly.";
  } finally { st.polling = false; }
}
