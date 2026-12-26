import { DeskError, loginNotice, signedIn, usage } from "./codex";
import { assess, check, draft, jobEffort, jobModel, soon, type Job, type Work } from "./editor";
import { learnStyle, type Learned, type Lesson } from "./style";
import type { LiveScriptPreview } from "../types";

// Runs script and review jobs one at a time, for both the browser route and the background worker.
type State = { busy: boolean; switching: boolean; activeReviews: number; message: string; retryAt: number; checkAutoAt: number; reviewNote: string; live: LiveScriptPreview | null };
// Next bundles the startup hook and the API route separately; share one state between them.
const store = globalThis as typeof globalThis & { __deskEngine?: State };
export const state: State = (store.__deskEngine ??= { busy: false, switching: false, activeReviews: 0, message: "", retryAt: 0, checkAutoAt: 0, reviewNote: "", live: null });

export const failure = (e: unknown) => e instanceof DeskError ? e.message : "Desk processing failed. Check the connection and try again.";
export type Calls = {
  claim(): Promise<Job | null>;
  checking(args: { p_id: number; p_lease: string }): Promise<boolean>;
  finish(args: { p_id: number; p_lease: string; p_result: unknown; p_error: string | null }): Promise<unknown>;
  save(args: { p_reviews: unknown; p_quick: unknown }): Promise<number>;
  style(args: { p_topic: string; p_base: number; p_general_base: number; p_result: Learned }): Promise<unknown>;
};

export async function writeJob(calls: Calls, job: Job) {
  const args = { p_id: job.id, p_lease: job.lease };
  let result, draftOnly: { body: string; model: string } | null = null;
  try {
    const model = jobModel(job), effort = jobEffort(job);
    if (!job.sources.length) throw new DeskError("No readable sources for this story.");
    state.live = job.recheck ? null : { id: job.id, text: "", phase: "writing", model, effort };
    const body = job.recheck ? job.body : await draft(job, (text) => { if (state.live?.id === job.id) state.live = { ...state.live, text }; });
    if (!body?.trim()) throw new DeskError("No draft to check. Choose Write again.");
    if (!job.recheck && !await calls.checking(args)) return;
    if (!job.recheck) { state.live = { id: job.id, text: body, phase: "checking", model, effort }; draftOnly = { body, model }; }
    const began = Date.now();
    const checked = await check(job, body).catch((e) => { if (e?.again && soon(began)) return check(job, body); throw e; });
    result = { body, ...checked, model };
  } catch (e) {
    // The draft itself is kept when only its fact check failed.
    await calls.finish({ ...args, p_error: failure(e), p_result: draftOnly });
    throw e;
  }
  await calls.finish({ ...args, p_error: null, p_result: result });
}

export async function review(calls: Calls, work: Work) {
  const { reviews, quick } = await assess(work);
  return calls.save({ p_reviews: reviews, p_quick: quick });
}

const KEEP_FOR_SCRIPTS = 15; // percent of the ChatGPT allowance that automatic work never touches
/** The allowance once only the part kept for scripts is left. Null before that, and when Codex can't tell. */
const nearlyUsed = async () => { const now = await usage(); return now && now.used >= 100 - KEEP_FOR_SCRIPTS ? now : null; };
/** Taking change requests to learn from counts as a try, and after three tries they are given up. So they wait too, without a note about auto-review. */
export const lessonsPaused = async () => !!await nearlyUsed();
export async function reviewsPaused() {
  const now = await nearlyUsed();
  state.reviewNote = now
    ? `Auto-review is paused: ${now.used}% of your ChatGPT allowance is used, and the rest is kept for scripts${now.resetsAt
      ? " until it starts again on " + new Date(now.resetsAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : ""}.` : "";
  return !!state.reviewNote;
}

export async function learn(calls: Calls, lesson: Lesson) {
  await calls.style({ p_topic: lesson.topic, p_base: lesson.profile?.version ?? 0, p_general_base: lesson.general?.version ?? 0, p_result: await learnStyle(lesson) });
}

const IN_A_ROW = 12;
// Runs what is due: the waiting scripts, or one lesson, or one round of reviews. The caller sets state.busy first; this always clears it.
export async function runJob(calls: Calls, job: Job | null, lesson: Lesson | null, work: Work | null) {
  try {
    if (job) {
      await writeJob(calls, job);
      // The other scripts of a request follow at once, without waiting for the next look at the queue. The limit only guards the allowance.
      for (let n = 1; n < IN_A_ROW; n++) {
        const next = await calls.claim();
        if (!next) break;
        await writeJob(calls, next);
      }
    } else if (lesson) await learn(calls, lesson); else if (work) await review(calls, work);
    state.message = "";
  } catch (e) { if (job) failed(e); else autoFailed(e, !!work); } finally { state.live = null; state.busy = false; }
}
/** Reviews and style learning start again by themselves, so only problems that also stop scripts are shown on every page. */
export function autoFailed(e: unknown, reviewing: boolean) {
  const text = failure(e);
  if (/usage limit/.test(text) || text === loginNotice()) return failed(e);
  console.error("[desk] automatic work failed:", text);
  if (reviewing) state.reviewNote = "Codex couldn't finish its last check. It tries again in a few minutes.";
}
export function failed(e: unknown) {
  state.message = failure(e);
  state.retryAt = Date.now() + (/usage limit/.test(state.message) ? 600_000 : state.message === loginNotice() ? 60_000 : 30_000);
}
export async function requireLogin() {
  if (!await signedIn()) throw new DeskError(loginNotice());
}
/** Signed in again: go on at once instead of waiting out the pause. */
export function loginFound() {
  if (state.message === loginNotice()) { state.message = ""; state.retryAt = 0; }
}
