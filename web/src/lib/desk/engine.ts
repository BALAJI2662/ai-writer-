import { DeskError, loginNotice, signedIn } from "./codex";
import { check, classify, draft, jobEffort, jobModel, type Candidate, type Job } from "./editor";
import type { LiveScriptPreview } from "../types";

// Runs script and review jobs one at a time, for both the browser route and the background worker.
type State = { busy: boolean; switching: boolean; activeReviews: number; message: string; retryAt: number; checkAutoAt: number; live: LiveScriptPreview | null };
// Next bundles the startup hook and the API route separately; share one state between them.
const store = globalThis as typeof globalThis & { __deskEngine?: State };
export const state: State = (store.__deskEngine ??= { busy: false, switching: false, activeReviews: 0, message: "", retryAt: 0, checkAutoAt: 0, live: null });

export const failure = (e: unknown) => e instanceof DeskError ? e.message : "Desk processing failed. Check the connection and try again.";
export type Calls = {
  checking(args: { p_id: number; p_lease: string }): Promise<boolean>;
  finish(args: { p_id: number; p_lease: string; p_result: unknown; p_error: string | null }): Promise<unknown>;
  save(args: { p_reviews: unknown }): Promise<number>;
};

export async function writeJob(calls: Calls, job: Job) {
  const args = { p_id: job.id, p_lease: job.lease };
  let result;
  try {
    const model = jobModel(job), effort = jobEffort(job);
    if (!job.sources.length) throw new DeskError("No readable sources for this story.");
    state.live = job.recheck ? null : { id: job.id, text: "", phase: "writing", model, effort };
    const body = job.recheck ? job.body : await draft(job, (text) => { if (state.live?.id === job.id) state.live = { ...state.live, text }; });
    if (!body?.trim()) throw new DeskError("No draft to check. Choose Write again.");
    if (!job.recheck && !await calls.checking(args)) return;
    if (!job.recheck) state.live = { id: job.id, text: body, phase: "checking", model, effort };
    const checked = await check(job, body);
    result = { body, ...checked, model };
  } catch (e) {
    await calls.finish({ ...args, p_error: failure(e), p_result: null });
    throw e;
  }
  await calls.finish({ ...args, p_error: null, p_result: result });
}

export async function reviewBatch(calls: Calls, batch: Candidate[]) {
  return calls.save({ p_reviews: await classify(batch) });
}

// Runs one job. The caller sets state.busy first; this always clears it.
export async function runJob(calls: Calls, job: Job | null, batch: Candidate[]) {
  try {
    if (job) await writeJob(calls, job); else await reviewBatch(calls, batch);
    state.message = "";
  } catch (e) { failed(e); } finally { state.live = null; state.busy = false; }
}
export function failed(e: unknown) {
  state.message = failure(e);
  state.retryAt = Date.now() + (/usage limit/.test(state.message) ? 600_000 : state.message === loginNotice() ? 60_000 : 30_000);
}
export async function requireLogin() {
  if (!await signedIn()) throw new DeskError(loginNotice());
}
