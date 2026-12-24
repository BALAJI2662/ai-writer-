import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DeskError } from "./codex";
import { failed, requireLogin, runJob, state, type Calls } from "./engine";
import { DATA_DIR } from "./server";
import type { Candidate, Job } from "./editor";

// Writes scripts and reviews stories from the server itself, so no browser page has to stay open.
const FILE = join(DATA_DIR, "worker.json");
const TICK_MS = 15_000;
type Worker = { token: string | null; timer: ReturnType<typeof setInterval> | null; ticking: boolean; note: string };
const store = globalThis as typeof globalThis & { __deskWorker?: Worker };
const w: Worker = (store.__deskWorker ??= { token: null, timer: null, ticking: false, note: "" });

export const workerStatus = () => ({ on: !!w.token, note: w.note || (state.retryAt > Date.now() ? state.message : "") });
export const workerOn = () => !!w.token;

async function call<T>(action: string, args: object = {}): Promise<T> {
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
  const r = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/rpc/desk_worker_run`, {
    method: "POST", headers: { apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({ p_token: w.token, p_action: action, p_args: args }), cache: "no-store", signal: AbortSignal.timeout(30_000),
  });
  if (r.ok) return await r.json() as T;
  if (/Unknown worker/.test(await r.text())) {
    // Another server was switched on, or the owner's access changed.
    await stopWorker("Background work moved to another desk or was switched off. Turn it on here to use this one.");
  }
  throw new DeskError("Cannot reach the script queue. It will retry shortly.");
}
const calls: Calls = {
  checking: (args) => call("checking", args), finish: (args) => call("finish", args), save: (args) => call("save", args),
};

export async function tick() {
  if (!w.token || w.ticking || state.busy || state.switching || Date.now() < state.retryAt) return;
  w.ticking = true;
  try {
    const due = await call<{ script: boolean; review: boolean }>("pending");
    if ((!due.script && !due.review) || state.busy || state.switching) return;
    state.busy = true;
    try {
      await requireLogin();
      const job = due.script ? await call<Job | null>("claim") : null;
      const batch = !job && due.review ? await call<Candidate[]>("batch") : [];
      if (job || batch.length) await runJob(calls, job, batch);
    } finally { state.busy = false; }
  } catch (e) { if (w.token) failed(e); } finally { w.ticking = false; }
}

function run(token: string) {
  w.token = token; w.note = "";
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
export async function stopWorker(note = "") {
  if (w.timer) clearInterval(w.timer);
  w.timer = null; w.token = null; w.note = note;
  await rm(FILE, { force: true });
}
