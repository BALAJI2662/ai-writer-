"use client";

import { useState } from "react";
import { TIMES, inLimits, timeText } from "@/lib/desk/duration";
import type { ScriptFormat } from "@/lib/types";

type Times = Record<ScriptFormat, number>;
const KEY = "desk:script-times";
/** The times this browser used last. */
export function savedTimes(): Times {
  let last: Partial<Times> = {};
  try { last = JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {}; } catch { /* private window or damaged value: use the usual times */ }
  const one = (f: ScriptFormat) => inLimits(f, Number(last[f]) || TIMES[f].usual);
  return { long: one("long"), short: one("short") };
}
export function saveTimes(times: Times) {
  try { localStorage.setItem(KEY, JSON.stringify(times)); } catch { /* only remembers less */ }
}

/** A box for a script's time: seconds for a Short, minutes for a Long. late = report the time only when the person has finished typing. */
export function TimeInput({ format, seconds, onChange, disabled, label, late }: {
  format: ScriptFormat; seconds: number; onChange: (seconds: number) => void; disabled?: boolean; label: string; late?: boolean;
}) {
  const unit = format === "short" ? 1 : 60, { min, max } = TIMES[format];
  const [typed, setTyped] = useState<string | null>(null);
  const read = (text: string | null) => { const n = Number(text?.replace(",", ".")); return text?.trim() && Number.isFinite(n) ? n * unit : null; };
  const done = () => {
    const n = read(typed);
    if (n !== null && inLimits(format, n) !== seconds) onChange(inLimits(format, n));
    setTyped(null);
  };
  return (
    <span className="time-input">
      <input type="number" inputMode="decimal" min={min / unit} max={max / unit} step={format === "short" ? 5 : 0.5} aria-label={label} disabled={disabled}
        value={typed ?? String(+(seconds / unit).toFixed(2))} onBlur={done}
        onChange={(e) => { setTyped(e.target.value); const n = read(e.target.value); if (!late && n !== null && n >= min && n <= max) onChange(Math.round(n)); }}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); done(); } }} />
      {format === "short" ? "sec" : "min"}
    </span>
  );
}

/** Ready-made times plus a box for your own. */
export default function TimePicker({ format, seconds, onChange, disabled, note }: {
  format: ScriptFormat; seconds: number; onChange: (seconds: number) => void; disabled?: boolean; note?: string;
}) {
  const name = format === "short" ? "Short" : "Long";
  return (
    <div className="time-pick">
      <div className="time-row" role="group" aria-label={`Time for the ${name}`}>
        {TIMES[format].quick.map((t) => (
          <button key={t} type="button" className={`chip ${t === seconds ? "on" : ""}`} aria-pressed={t === seconds} disabled={disabled} onClick={() => onChange(t)}>{timeText(format, t)}</button>
        ))}
        <label className="time-own">Own time <TimeInput format={format} seconds={seconds} onChange={onChange} disabled={disabled}
          label={`Own time for the ${name}, ${timeText(format, TIMES[format].min)} to ${timeText(format, TIMES[format].max)}`} /></label>
      </div>
      {note && <small>{note}</small>}
    </div>
  );
}
