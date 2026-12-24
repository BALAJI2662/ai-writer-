// Visible choices from the installed Codex model catalog. Keep the database
// request constraint in sync with this allowlist; never accept arbitrary CLI flags.
export const DESK_MODELS = [
  { id: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
  { id: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
  { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
  { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
  { id: "gpt-6.1-sol", label: "GPT-6.1 Sol" },
  { id: "gpt-6-astra", label: "GPT-6 Astra" },
  { id: "gpt-6-sol", label: "GPT-6 Sol" },
  { id: "gpt-6-luna", label: "GPT-6 Luna" },
  { id: "gpt-5.6-luna", label: "GPT-5.6 Luna" },
] as const;

export type DeskModel = (typeof DESK_MODELS)[number]["id"];
export const DEFAULT_MODEL: DeskModel = "gpt-6.3-astra";
export const EFFORTS = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"] as const;
export type DeskEffort = (typeof EFFORTS)[number];
export const DEFAULT_EFFORT: DeskEffort = "low";
export const EFFORT_LABEL: Record<DeskEffort,string> = {low:"Low",medium:"Medium",high:"High",xhigh:"Extra high",max:"Max",ultra:"Ultra",persistent:"Persistent"};
export function effortsFor(model:DeskModel): readonly DeskEffort[] {
  return EFFORTS.slice(0,model==="gpt-6.3-astra"?7:model.endsWith("luna")?5:6);
}
export function isDeskEffort(model:DeskModel,value:unknown):value is DeskEffort {
  return effortsFor(model).some(e=>e===value);
}

export function isDeskModel(value: unknown): value is DeskModel {
  return DESK_MODELS.some(model => model.id === value);
}

export function modelLabel(value: string): string {
  const id = value.replace(/^codex\s*\/\s*/, "");
  return DESK_MODELS.find(model => model.id === id)?.label ?? value;
}
