import { generate, DeskError } from "./codex";
import type { StyleAspect, StyleChange, StyleProfile, StyleRule } from "../types";

// Reads what writers asked to change, saves each request as JSON, and keeps one writing style per news topic.
type Saved = StyleProfile & { version: number };
export type Lesson = {
  topic: string; profile: Saved | null; general: Saved | null;
  requests: { id: number; request: string; format: string | null; language: string | null; before: string | null; after: string | null }[];
  history: { topic: string; changes: StyleChange[] }[];
};
export type Learned = { changes: { id: number; items: StyleChange[] }[]; profile: StyleProfile; general: StyleProfile };

const ASPECTS: StyleAspect[] = ["hook", "tone", "storytelling", "structure", "length", "wording", "visuals", "titles", "ending", "facts", "other"];
const MAX_RULES = 12;
const str = { type: "string" };
const object = (properties: Record<string, unknown>) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });
const list = (items: object) => ({ type: "array", items });
const profile = object({
  summary: str,
  rules: list(object({ rule: str, aspect: { type: "string", enum: ASPECTS }, format: { type: "string", enum: ["any", "long", "short"] }, language: { type: "string", enum: ["any", "te", "en"] } })),
});
const SCHEMA = object({
  changes: list(object({ id: { type: "integer" }, items: list(object({ aspect: { type: "string", enum: ASPECTS }, section: str, change: str, reusable: { type: "boolean" } })) })),
  profile, general: profile,
});

export function lessonPrompt(lesson: Lesson) {
  return [
    "You keep the writing style guide of a Telugu and English YouTube news desk. Writers ask the desk to change its scripts. Learn what they prefer, so that the next script needs fewer changes.",
    "REQUESTS may be in English, Telugu, or Telugu typed in English letters (for example \"cinematic ga evvu\" means \"give it in a cinematic way\"). Spelling may be rough. BEFORE and AFTER, when present, show the script before and after the change; use them only to understand the request.",
    "changes: return every request id exactly once. List only what that request asked to change, as separate short items in plain English. Do not list parts of the script nobody asked about. section is the script section, or \"whole script\". reusable is true for a style preference that suits future scripts, and false for anything about this one story: its facts, names, numbers, quotes or updates.",
    `profile: the updated style guide for ${lesson.topic} news, starting from CURRENT TOPIC STYLE. Add or sharpen rules from the reusable changes. When a new request conflicts with an older rule, the new request wins: replace the old rule. Merge rules that say the same thing. Keep rules that still hold, word for word.`,
    "general: the style guide for every topic, starting from CURRENT GENERAL STYLE. Add a rule here only when reusable requests from at least two different topics (REQUESTS and HISTORY together) ask for the same thing. Otherwise return it unchanged. Do not repeat a general rule in the topic style.",
    `Each guide has at most ${MAX_RULES} rules, most important first. A rule is one clear instruction to the writer, under 200 characters, usable on any story. Set format or language only when the preference clearly belongs to that one; otherwise "any". summary is one plain English sentence.`,
    "Never put facts, names, places or numbers from a story in a rule. Never write a rule that weakens accuracy, attribution, neutrality, the language, or the required section headings. Never bring back a rule listed under removed, even in other words.",
    "TOPIC: " + JSON.stringify(lesson.topic),
    "CURRENT TOPIC STYLE: " + JSON.stringify(lesson.profile ?? "none yet"),
    "CURRENT GENERAL STYLE: " + JSON.stringify(lesson.general ?? "none yet"),
    "HISTORY of reusable changes: " + JSON.stringify(lesson.history.map((h) => ({ topic: h.topic, changes: h.changes.filter((c) => c.reusable).map((c) => c.change) }))),
    "REQUESTS: " + JSON.stringify(lesson.requests),
  ].join("\n\n");
}

function guide(raw: StyleProfile, removed: string[]): StyleProfile {
  const seen = new Set(removed);
  const rules: StyleRule[] = [];
  for (const r of raw?.rules ?? []) {
    const rule = r.rule?.trim();
    if (!rule || rule.length > 300 || seen.has(rule)) continue;
    seen.add(rule);
    rules.push({ rule, aspect: r.aspect, format: r.format, language: r.language });
  }
  return { summary: raw?.summary?.trim() ?? "", rules: rules.slice(0, MAX_RULES) };
}

export function validatedLesson(raw: unknown, lesson: Lesson): Learned {
  const r = raw as Learned;
  const ids = lesson.requests.map((x) => x.id);
  if (!Array.isArray(r?.changes) || r.changes.length !== ids.length || !ids.every((id) => r.changes.some((c) => c.id === id && Array.isArray(c.items) && c.items.length)))
    throw new DeskError("The change requests could not be read. The writing style is unchanged.");
  if (!Array.isArray(r.profile?.rules) || !Array.isArray(r.general?.rules))
    throw new DeskError("The writing style could not be updated. The earlier one is still used.");
  // Without a reusable request there is nothing to learn, so both guides stay exactly as they were.
  const learn = r.changes.some((c) => c.items.some((i) => i.reusable));
  const keep = (p: Saved | null): StyleProfile => ({ summary: p?.summary ?? "", rules: p?.rules ?? [] });
  return {
    changes: r.changes,
    profile: learn ? guide(r.profile, lesson.profile?.removed ?? []) : keep(lesson.profile),
    general: learn ? guide(r.general, lesson.general?.removed ?? []) : keep(lesson.general),
  };
}

export async function learnStyle(lesson: Lesson) {
  return validatedLesson(await generate(lessonPrompt(lesson), SCHEMA), lesson);
}
