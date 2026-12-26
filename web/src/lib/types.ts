import type { DeskModel } from "./desk/models";

export type Region = "ap" | "india" | "world";
export type StoryStatus = "new" | "shortlisted" | "scripting" | "script_ready" | "approved" | "used" | "ignored";

export const REGIONS: { id: Region; label: string }[] = [
  { id: "ap", label: "Andhra & Telangana" },
  { id: "india", label: "India" },
  { id: "world", label: "World" },
];
export const TOPICS = ["All", "Politics", "Business", "Tech", "Sports", "Entertainment", "Crime", "Health", "Weather", "General"];
export const STATUS_LABEL: Record<StoryStatus, string> = {
  new: "New", shortlisted: "Shortlisted", scripting: "Scripting", script_ready: "Script ready",
  approved: "Approved", used: "Used", ignored: "Ignored",
};

export type Member = { member_id: string; email: string; name: string | null; role: "owner" | "editor" };

export type Story = {
  id: number; region: Region; topic: string; title: string; summary: string | null; language: string;
  image_url: string | null; first_seen_at: string; last_seen_at: string; article_count: number;
  outlet_count: number; outlets: string[]; status: StoryStatus;
  title_en: string | null; importance: number | null; viral: number | null; score_reason: string | null;
  trend: number | null; recent_outlets: number; previous_outlets: number; breaking_until: string | null;
  reviewed_at: string | null; desk_review: {support:"supported"|"limited"|"conflicting"; outlets:string[]; model?:string} | null;
  quick: {i:number; v:number} | null; // Codex's first score, from the headline alone
  assigned_to: string | null; changes_requested_at: string | null;
};
export const STORY_COLS = "id,region,topic,title,summary,language,image_url,first_seen_at,last_seen_at,article_count,outlet_count,outlets,status,title_en,importance,viral,score_reason,assigned_to,changes_requested_at,trend,recent_outlets,previous_outlets,breaking_until,reviewed_at,desk_review,quick";

/** The desk's own settings, set by the owner in the bar above the news list. */
export type DeskSettings = {
  window_minutes: number; codex_auto: boolean; top_only: boolean; top_min: number; delete_other: boolean; weekly_clear: boolean; clear_days: number;
  auto_review_model: DeskModel; manual_review_model: DeskModel;
};
/** With "Top news only" on: news at or above the chosen score, and anything someone is already working on. */
export const topNews = (min: number) => `news_score.gte.${min},status.neq.new,assigned_to.not.is.null`;

export type TeamMember = { id: string; name: string | null; email: string; role: "owner" | "editor"; active: boolean };
export const nameOf = (team: TeamMember[], id: string | null | undefined) => {
  const m = id ? team.find((t) => t.id === id) : undefined;
  return m ? m.name || m.email.split("@")[0] : "someone";
};

export type ActivityKind = "comment" | "status" | "assign" | "script" | "edit" | "changes" | "resubmit";
export type Activity = {
  id: number; story_id: number; member_id: string | null; actor_name: string | null; kind: ActivityKind;
  body: string | null; meta: Record<string, unknown>; created_at: string;
};

export type Article = {
  id: number; outlet: string; url: string; title: string; language: string; published_at: string | null; fetched_at: string;
};

export type Source = {
  id: number; name: string; outlet: string; feed_url: string; site_url: string | null; type: string;
  default_region: Region; language: string; topic_hint: string | null; fetch_every_min: number; enabled: boolean;
  last_fetched_at: string | null; last_ok_at: string | null; last_status: string | null; last_item_count: number | null;
};

export function ago(iso: string | null | undefined): string {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export type ScriptFormat = "long" | "short";
export type ScriptLang = "te" | "en";
export type ScriptStage = "queued" | "writing" | "checking" | "ready" | "failed";
export type LiveScriptPreview = {id:number; text:string; phase:"writing"|"checking"; model:string;effort:string};
export type Verdict = "confirmed" | "partly" | "not_found" | "contradicted";
export type FactCheck = {
  summary: string;
  claims: { claim: string; quote: string; verdict: Verdict; sources: number[]; note: string }[];
  conflicts: { about: string; detail: string }[];
  sources: { n: number; outlet: string; url: string; title: string; full: boolean }[];
};
export type Script = {
  id: number; story_id: number; format: ScriptFormat; language: ScriptLang; stage: ScriptStage;
  body: string; body_en: string | null; fact_check: FactCheck | null; checked_at: string | null; model: string | null;
  error: string | null; version: number; created_by: string | null; edited_by: string | null; edited_at: string | null;
  updated_at: string; created_at: string; target_seconds: number | null; desk_check_only: boolean;
  script_requests: { revision_prompt: string | null; seconds: Partial<Record<ScriptFormat, number>> | null } | null; // the last request
};
/** One saved text of a script. A draft is a new text whose fact check failed: it is kept beside the script and isn't in use. */
export type ScriptVersion = {
  id: number; script_id: number; version: number; kind: "new" | "rewrite" | "refine" | "edit" | "draft"; request: string | null;
  body: string; body_en: string | null; model: string | null; created_by: string | null; created_at: string;
};
/** What the script says now: the newest saved text that isn't a draft. */
export const inUse = (list: ScriptVersion[]) => list.find((v) => v.kind !== "draft");
export type StyleAspect = "hook" | "tone" | "storytelling" | "structure" | "length" | "wording" | "visuals" | "titles" | "ending" | "facts" | "other";
export type StyleChange = { aspect: StyleAspect; section: string; change: string; reusable: boolean };
export type StyleRule = { rule: string; aspect: StyleAspect; format: "any" | ScriptFormat; language: "any" | ScriptLang };
export type StyleProfile = { summary: string; rules: StyleRule[]; removed?: string[] };
export const FORMAT_LABEL: Record<ScriptFormat, string> = { long: "Long", short: "Short" };
export const LANG_LABEL: Record<ScriptLang, string> = { te: "Telugu", en: "English" };
export const SCRIPT_COLS = "id,story_id,format,language,stage,body,body_en,fact_check,checked_at,model,error,version,created_by,edited_by,edited_at,updated_at,created_at,target_seconds,desk_check_only,script_requests(revision_prompt,seconds)";
