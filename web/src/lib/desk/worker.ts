import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DeskError } from "./codex";
import { backupDue, dailyBackup } from "./backup";
import { autoFailed, failed, lessonsPaused, requireLogin, reviewsPaused, runJob, state, type Calls } from "./engine";
import { DATA_DIR } from "./server";
import type { Job, Work } from "./editor";
import type { Lesson } from "./style";

// Writes scripts and reviews stories from the server itself, so no browser page has to stay open.
const FILE = join(DATA_DIR, "worker.json");
const TICK_MS = 15_000;
// A new script can be taken once its reports are read, within half a minute. If it waits much longer, another desk holds the queue: then the usual pace is enough and other work goes on.
const SOON_MS = 3_000, READING_MS = 120_000;
type Worker = { token: string | null; timer: ReturnType<typeof setInterval> | null; soon: ReturnType<typeof setTimeout> | null; waitingSince: number; ticking: boolean; note: string; heir: Calls | null };
const store = globalThis as typeof globalThis & { __deskWorker?: Worker };
const w: Worker = (store.__deskWorker ??= { token: null, timer: null, soon: null, waitingSince: 0, ticking: false, note: "", heir: null });

export const workerStatus = () => ({ on: !!w.token, note: w.note || (state.retryAt > Date.now() ? state.message : "") });
export const workerOn = () => !!w.token;

async function call<T>(action: string, args: object = {}): Promise<T> {
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, token = w.token;
  const r = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/desk_worker_run`, {
    method: "POST", headers: { apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({ p_token: token, p_action: action, p_args: args }), cache: "no-store", signal: AbortSignal.timeout(30_000),
  });
  if (r.ok) return await r.json() as T;
  if (/Unknown worker/.test(await r.text()) && w.token === token) {
    // Another server was switched on, or the owner's access changed. A late answer about an earlier key changes nothing.
    await stopWorker("Background work moved to another desk or was switched off. Turn it on here to use this one.");
  }
  throw new DeskError("Cannot reach the script queue. It will retry shortly.");
}
/** Saves for the worker. If it was switched off meanwhile, the owner who did that saves what was already being written. */
const save = <K extends "checking" | "finish" | "save" | "style">(kind: K, action: string) => (async (args: never) => {
  if (w.heir) return w.heir[kind](args);
  try { return await call(action, args); } catch (e) { if (w.heir) return (w.heir as Calls)[kind](args); throw e; }
}) as Calls[K];
const calls: Calls = {
  claim: async () => w.token ? call<Job | null>("claim") : null,
  checking: save("checking", "checking"), finish: save("finish", "finish"), save: save("save", "checks"), style: save("style", "style"),
};

/** One extra look. A later one replaces it, so there is never more than one, and none once the worker is off. */
function lookSoon() {
  if (w.soon) clearTimeout(w.soon);
  w.soon = w.token ? setTimeout(() => { void tick(); }, SOON_MS) : null;
}
export async function tick() {
  if (!w.token || w.ticking || state.busy || state.switching || Date.now() < state.retryAt) return;
  w.ticking = true;
  try {
    if (backupDue()) await dailyBackup(() => call("backup"));
    const due = await call<{ script: boolean; review: boolean; learn?: boolean }>("pending");
    w.waitingSince = due.script ? w.waitingSince || Date.now() : 0;
    // A new script goes first: nothing that would hold it up starts while its reports are still being read.
    const first = due.script && Date.now() - w.waitingSince < READING_MS;
    const review = !first && due.review && !await reviewsPaused();
    const learn = !first && due.learn && !await lessonsPaused();
    if ((!due.script && !review && !learn) || state.busy || state.switching) return;
    state.busy = true;
    try {
      await requireLogin();
      if (!w.token) return; // switched off meanwhile
      const job = due.script ? await call<Job | null>("claim") : null;
      if (job) w.waitingSince = 0; else if (first) return lookSoon();
      const lesson = !job && learn ? await call<Lesson | null>("learn") : null;
      const work = !job && !lesson && review ? await call<Work | null>("next").catch((e) => { autoFailed(e, true); return null; }) : null;
      if (job || lesson || work) await runJob(calls, job, lesson, work);
    } finally { state.busy = false; }
  } catch (e) { if (w.token) failed(e); } finally { w.ticking = false; }
}

function run(token: string) {
  w.token = token; w.note = ""; w.waitingSince = 0; w.heir = null;
  w.timer ??= setInterval(() => { void tick(); }, TICK_MS);
  void tick();
}
export async function startWorker(token: string) {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(FILE, JSON.stringify({ token }), { mode: 0o600 });
  state.retryAt = 0; state.message = "";
  run(token);
}
export async function resumeWorker() {
  if (w.token) return;
  const saved = await readFile(FILE, "utf8").then((t) => JSON.parse(t) as { token?: string }).catch(() => null);
  if (saved?.token) run(saved.token);
}
export async function stopWorker(note = "", heir: Calls | null = null) {
  if (w.timer) clearInterval(w.timer);
  if (w.soon) clearTimeout(w.soon);
  w.timer = null; w.soon = null; w.token = null; w.note = note; w.heir = heir;
  await rm(FILE, { force: true });
}
