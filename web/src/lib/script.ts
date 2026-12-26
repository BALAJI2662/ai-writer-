import { secondsFor } from "./desk/duration";
import type { ScriptLang } from "./types";

// Scripts are stored as plain text with "## Label | timing" section headers.
export type Section = { label: string; timing: string; text: string };

export function parseSections(body: string | null | undefined): Section[] {
  const out: Section[] = [];
  let cur: Section | null = null;
  for (const line of (body ?? "").split("\n")) {
    const m = /^##\s*(.*?)\s*(?:\|\s*(.*))?$/.exec(line);
    if (m) {
      if (cur) out.push(cur);
      cur = { label: m[1] || "Section", timing: (m[2] ?? "").trim(), text: "" };
    } else {
      if (!cur) cur = { label: "Intro", timing: "", text: "" };
      cur.text += (cur.text ? "\n" : "") + line;
    }
  }
  if (cur) out.push(cur);
  return out.map((s) => ({ ...s, text: s.text.trim() })).filter((s) => s.text || s.label !== "Intro");
}

export function joinSections(sections: Section[]): string {
  return sections.map((s) => `## ${s.label}${s.timing ? ` | ${s.timing}` : ""}\n${s.text.trim()}`).join("\n\n");
}

export function plainText(body: string): string {
  return parseSections(body).map((s) => `${s.label.toUpperCase()}${s.timing ? ` (${s.timing})` : ""}\n${s.text}`).join("\n\n");
}

const spoken = (s: Section) => !/^titles?\b/i.test(s.label); // title and thumbnail ideas aren't read aloud
const words = (text: string) => text.replace(/\[[^\]]*\]/g, " ").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
/** The words a presenter reads aloud: no headers, visual cues or title ideas. */
export function wordCount(body: string): number {
  return parseSections(body).filter(spoken).reduce((n, s) => n + words(s.text), 0);
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;
/** Puts into each header when its section starts and ends, worked out from the words in it. */
export function withTimings(body: string, language: ScriptLang): string {
  let read = 0;
  return joinSections(parseSections(body).map((s) => {
    if (!spoken(s)) return { ...s, timing: "" };
    const from = clock(secondsFor(read, language));
    read += words(s.text);
    return { ...s, timing: `${from}–${clock(secondsFor(read, language))}` };
  }));
}
