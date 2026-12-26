import { useSyncExternalStore } from "react";

// One place that knows whether the desk's database can be reached. Pages keep what they show,
// the frame shows one message, and everything loads again once the connection is back.
const EVENT = "desk:connection";
let down = false;
let returns = 0;
const listen = (cb: () => void) => { window.addEventListener(EVENT, cb); return () => window.removeEventListener(EVENT, cb); };
const tell = () => window.dispatchEvent(new Event(EVENT));

/** Sent by any part of a page that learns the sign-in has ended. The frame then looks, and shows the sign-in page. */
export const SIGN_IN_ENDED = "desk:sign-in-ended";

export function connectionLost() { if (!down) { down = true; tell(); } }
export function connectionBack() { if (down) { down = false; returns++; tell(); } }
export const useConnectionLost = () => useSyncExternalStore(listen, () => down, () => false);
/** Goes up each time the connection is back. A page that has it among its dependencies then loads again. */
export const useReturns = () => useSyncExternalStore(listen, () => returns, () => 0);

const GONE = [502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 530, 540]; // no database behind the gateway, or the project is paused
/** fetch for the browser's database client: notices when no answer comes and says so in plain words. */
export const watchedFetch: typeof fetch = async (input, init) => {
  try {
    const answer = await fetch(input, init);
    if (GONE.includes(answer.status)) connectionLost();
    return answer;
  } catch (e) {
    if (init?.signal?.aborted) throw e;
    connectionLost();
    throw Object.assign(new Error("check your internet and try again."), { name: "No connection" });
  }
};
