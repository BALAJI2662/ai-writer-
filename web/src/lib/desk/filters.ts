import { REGIONS, STATUS_LABEL, TOPICS, type Region, type StoryStatus } from "../types";

export const SORTS = ["score", "trend", "viral", "breaking", "covered", "newest"] as const;
export const LANGUAGES = ["en", "te", "all"] as const;
export const SCRIPTS = ["all", "written", "unwritten"] as const;
export type DeskFilters = {
  region: Region; topic: string; lang: (typeof LANGUAGES)[number];
  status: "active" | "mine" | StoryStatus; sort: (typeof SORTS)[number]; script: (typeof SCRIPTS)[number];
};
/** What was typed, as a filter on both headline columns. null: nothing to search for. */
export function searchFilter(typed: string): string | null {
  // "_" stands for any one character: quotes can't break the filter, and India's also finds India’s.
  const term = typed.normalize().slice(0, 100).replace(/["'“”‘’\\]/g, "_").replace(/\s+/g, " ").trim();
  return /[\p{L}\p{N}]/u.test(term) ? `title.ilike."%${term}%",title_en.ilike."%${term}%"` : null;
}

export const defaultFilters: DeskFilters = { region: "ap", topic: "All", lang: "en", status: "active", sort: "score", script: "all" };

const KEY = "news-desk:filters";
const known: Record<keyof DeskFilters, readonly string[]> = {
  region: REGIONS.map((r) => r.id), topic: TOPICS, lang: LANGUAGES, sort: SORTS, script: SCRIPTS,
  status: ["active", "mine", ...Object.keys(STATUS_LABEL)],
};

/** Saved choices, with the default for anything missing or no longer offered. */
export function parseFilters(raw: string | null): DeskFilters {
  const out: Record<string, string> = { ...defaultFilters };
  try {
    const saved = JSON.parse(raw ?? "{}") as Record<string, unknown> | null;
    for (const [name, allowed] of Object.entries(known)) {
      const choice = saved?.[name];
      if (typeof choice === "string" && allowed.includes(choice)) out[name] = choice;
    }
  } catch { /* unreadable: use the defaults */ }
  return out as DeskFilters;
}

// Read from the browser once per visit, so two open tabs don't change each other's filters.
let current: DeskFilters | null = null;
const listeners = new Set<() => void>();

export function getFilters(): DeskFilters {
  if (!current) {
    let raw: string | null = null;
    try { raw = window.localStorage.getItem(KEY); } catch { /* storage is blocked */ }
    current = parseFilters(raw);
  }
  return current;
}
export function changeFilters(patch: Partial<DeskFilters>) {
  current = { ...getFilters(), ...patch };
  try { window.localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* kept for this visit only */ }
  listeners.forEach((changed) => changed());
}
export function onFiltersChange(changed: () => void) {
  listeners.add(changed);
  return () => { listeners.delete(changed); };
}
