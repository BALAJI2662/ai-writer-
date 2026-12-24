import { DEFAULT_EFFORT, DEFAULT_MODEL, isDeskEffort, isDeskModel, type DeskEffort, type DeskModel } from "./models";

export type DeskPreferences = { model: DeskModel; effort: DeskEffort };
export const defaultPreferences: DeskPreferences = { model: DEFAULT_MODEL, effort: DEFAULT_EFFORT };

const preferenceKey = (memberId: string) => `news-desk:ai-preferences:${memberId}`;

// Store only non-sensitive choices, scoped to the owner and browser origin.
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
}
