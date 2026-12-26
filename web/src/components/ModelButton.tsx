"use client";

import { useSyncExternalStore } from "react";
import { useMember } from "@/components/Shell";
import { DEFAULT_MODEL, DESK_MODELS, type DeskModel } from "@/lib/desk/models";
import { chooseModel, chosenPreferences, onPreferencesChange } from "@/lib/desk/preferences";

/** A button that shows the AI model in use and opens the list of models. */
export function ModelPicker({ value, label, small, disabled, onChange }: {
  value: DeskModel; label: string; small?: boolean; disabled?: boolean; onChange: (model: DeskModel) => void;
}) {
  return (
    <span className="model-btn">
      <select className={`btn ${small ? "sm" : ""}`} aria-label={label} title={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as DeskModel)}>
        {DESK_MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
      </select>
    </span>
  );
}

/** Stands beside each Write script button. The choice is remembered for this person and preselected in the script box. */
export default function ModelButton({ small, disabled }: { small?: boolean; disabled?: boolean }) {
  const id = useMember()?.member_id;
  const model = useSyncExternalStore(onPreferencesChange, () => chosenPreferences(id).model, () => DEFAULT_MODEL);
  return <ModelPicker value={model} label="AI model for scripts" small={small} disabled={disabled || !id} onChange={(m) => { if (id) chooseModel(id, m); }} />;
}
