import type { ScriptFormat, ScriptLang } from "../types";

/** Words a presenter reads aloud in a minute. The same pace is used to write a script to a time and to show how long it takes. */
export const PACE: Record<ScriptLang, number> = { te: 95, en: 150 };
/** The times a script can have, in seconds. The database refuses anything else. */
export const TIMES: Record<ScriptFormat, { min: number; max: number; usual: number; quick: number[] }> = {
  short: { min: 15, max: 180, usual: 60, quick: [30, 45, 60, 90] },
  long: { min: 120, max: 1800, usual: 600, quick: [300, 480, 600, 900] },
};

// The longer a script runs, the more it covers. Each number is a section's share of the time.
type Plan = { upTo: number; parts: [name: string, share: number][] };
const PLANS: Record<ScriptFormat, Plan[]> = {
  short: [
    { upTo: 35, parts: [["Hook", 0.15], ["Key facts", 0.6], ["Punchline", 0.25]] },
    { upTo: 100, parts: [["Hook", 0.07], ["Key facts", 0.6], ["Why it matters", 0.2], ["Punchline", 0.13]] },
    { upTo: Infinity, parts: [["Hook", 0.04], ["Key facts", 0.5], ["Background", 0.14], ["Why it matters", 0.14], ["What happens next", 0.09], ["Punchline", 0.09]] },
  ],
  long: [
    { upTo: 240, parts: [["Hook", 0.07], ["What happened", 0.42], ["Background", 0.17], ["Why it matters to us", 0.17], ["What happens next", 0.11], ["Outro", 0.06]] },
    { upTo: 420, parts: [["Hook", 0.05], ["What happened", 0.25], ["Background", 0.16], ["Timeline", 0.14], ["Why it matters to us", 0.14], ["The other side", 0.12],
      ["What happens next", 0.09], ["Outro", 0.05]] },
    { upTo: 840, parts: [["Hook", 0.03], ["What happened", 0.2], ["Background", 0.18], ["Timeline", 0.17], ["Why it matters to us", 0.14], ["The other side", 0.13],
      ["What happens next", 0.11], ["Outro", 0.04]] },
    { upTo: Infinity, parts: [["Hook", 0.02], ["What happened", 0.16], ["In detail", 0.17], ["Background", 0.15], ["Timeline", 0.13], ["Why it matters to us", 0.11],
      ["The other side", 0.1], ["Questions viewers will ask", 0.08], ["What happens next", 0.05], ["Outro", 0.03]] },
  ],
};

export type Part = { name: string; share: number; items: number };
/** The sections for a time. items = how many facts or timeline moments fit in it. */
export function sectionsFor(format: ScriptFormat, seconds: number): Part[] {
  return PLANS[format].find((p) => seconds <= p.upTo)!.parts.map(([name, share]) => ({
    name, share,
    items: name === "Key facts" ? Math.max(1, Math.round((share * seconds) / 12)) : name === "Timeline" ? Math.min(14, Math.max(3, Math.round((share * seconds) / 10))) : 0,
  }));
}
/** What a script of this time covers, in one line for the desk. */
export const outline = (format: ScriptFormat, seconds: number) => sectionsFor(format, seconds)
  .map((p) => p.name === "Key facts" ? `${p.items} key fact${p.items === 1 ? "" : "s"}` : p.name === "Timeline" ? `up to ${p.items} key moments` : p.name.toLowerCase()).join(", ");

export const inLimits = (format: ScriptFormat, seconds: number) => Math.round(Math.min(TIMES[format].max, Math.max(TIMES[format].min, seconds)));
export const wordsFor = (seconds: number, language: ScriptLang) => Math.round((seconds / 60) * PACE[language]);
export const secondsFor = (words: number, language: ScriptLang) => Math.round((words / PACE[language]) * 60);
/** 45 → "45 sec" for a Short, 450 → "7.5 min" for a Long. */
export const timeText = (format: ScriptFormat, seconds: number) => format === "short" ? `${Math.round(seconds)} sec` : `${+(seconds / 60).toFixed(1)} min`;
/** "Long · 10 min", or only "Long" for scripts written before times could be chosen. */
export const formatLabel = (format: ScriptFormat, seconds?: number | null) => (format === "long" ? "Long" : "Short") + (seconds ? ` · ${timeText(format, seconds)}` : "");
