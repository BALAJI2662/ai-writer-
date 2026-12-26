import { DEFAULT_EFFORT, DEFAULT_MODEL, isDeskEffort, isDeskModel, type DeskEffort, type DeskModel } from "./models";

export type DeskPreferences = { model: DeskModel; effort: DeskEffort };
export const defaultPreferences: DeskPreferences = { model: DEFAULT_MODEL, effort: DEFAULT_EFFORT };

const preferenceKey = (memberId: string) => `news-desk:ai-preferences:${memberId}`;

// Store only non-sensitive choices, scoped to the member and browser origin.
export function readDeskPreferences(memberId: string | null | undefined): DeskPreferences | null {
  if (!memberId || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(preferenceKey(memberId));
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object" || !("model" in value) || !("effort" in value)) return null;
    if (!isDeskModel(value.model) || !isDeskEffort(value.model, value.effort)) return null;
    return { model: value.model, effort: value.effort };
  } catch {
    return null;
  }
}

export function saveDeskPreferences(memberId: string, preferences: DeskPreferences) {
  if (!isDeskModel(preferences.model) || !isDeskEffort(preferences.model, preferences.effort)) {
    throw new Error("Choose a supported model and thinking level.");
  }
  window.localStorage.setItem(preferenceKey(memberId), JSON.stringify(preferences));
  unsaved.delete(memberId);
  listeners.forEach((changed) => changed());
}

const unsaved = new Map<string, DeskPreferences>(); // choices the browser refused to store: kept until the page is reloaded
const listeners = new Set<() => void>();
export function onPreferencesChange(changed: () => void) {
  listeners.add(changed);
  window.addEventListener("storage", changed); // chosen in another tab
  return () => { listeners.delete(changed); window.removeEventListener("storage", changed); };
}
/** What a new script starts with for this person: their own choice, or the desk's defaults. */
export function chosenPreferences(memberId: string | null | undefined): DeskPreferences {
  return (memberId && unsaved.get(memberId)) || readDeskPreferences(memberId) || defaultPreferences;
}
/** The model button beside Write script. The thinking level stays, unless the new model doesn't have it. */
export function chooseModel(memberId: string, model: DeskModel) {
  const { effort } = chosenPreferences(memberId);
  const next = { model, effort: isDeskEffort(model, effort) ? effort : DEFAULT_EFFORT };
  try { saveDeskPreferences(memberId, next); } catch { unsaved.set(memberId, next); listeners.forEach((changed) => changed()); }
}
