import { PACE, sectionsFor, wordsFor } from "./duration";
import type { ScriptFormat, ScriptLang } from "../types";

export const RULES = `You write original Telugu or English news scripts for viewers in Andhra Pradesh, Telangana and across India. Follow the requested language. The channel also covers international news.

FACTS
- Use ONLY facts found in the SOURCES. Never invent numbers, names, dates, places, quotes or causes, and don't add facts from your own memory.
- Attribute claims ("police said", "according to Reuters").
- If sources disagree (for example different death tolls), use the most recent or most official figure and say it is the latest figure, or mention both.
- If an important detail is not in the sources, say it is not yet known. Never guess.
- Viewers never see the SOURCES. Never say "the sources", "the available reports" or "this material" in the script: name the outlet or the official, or say it has not been announced yet.
- For crimes and accusations say "alleged" / "accused". Stay neutral; in political stories present each side fairly and add no opinions of your own.

STYLE
- Written to be spoken aloud by a news anchor: short sentences, simple everyday words, numbers as digits.
- You may add visual cues for the editor on their own line in square brackets, in English, e.g. [Visual: rescue teams at the mine]. At most one per section.

FORMAT
- Use exactly the section headers given below, each on its own line starting with "## ", written in English exactly as shown. Don't add times to them: the desk works those out.
- No other markdown: no bold, no italics, no numbering of sections. Lists only where asked, one item per line starting with "- ".
- Output only the script, nothing before or after it.`;

export const LANG: Record<"te" | "en", string> = {
  te: `LANGUAGE: Natural spoken Telugu (వ్యావహారిక భాష) as used by Telugu TV news anchors, not bookish (గ్రాంథిక) Telugu. English words that Telugu speakers commonly use (police, rescue operation, CM, budget) can stay as people say them, written in Telugu script. Use only Telugu script, digits and the English headers/visual cues: never Hindi or other Devanagari letters. Write names of people and places in Telugu script.`,
  en: `LANGUAGE: Clear, simple spoken English for an Indian audience. Explain local terms briefly.`,
};

const WHAT: Record<string, (items: number, format: ScriptFormat) => string> = {
  "Hook": (_, f) => f === "short" ? "one punchy line" : "one or two gripping lines that make people keep watching; no greeting before it",
  "Key facts": (n) => n === 1 ? 'the single most important fact, on one line starting with "- "' : `the ${n} most important facts, one per line starting with "- "`,
  "What happened": () => "the core facts: who, what, where, when, and how it unfolded",
  "In detail": () => "the most important numbers, official statements and accounts, one by one, each with who said it",
  "Background": () => "the context needed to understand it: the place, the people, earlier events",
  "Timeline": (n) => `up to ${n} key moments in order, only ones the SOURCES give, one per line starting with "- "`,
  "Why it matters": () => "what it means for viewers",
  "Why it matters to us": () => "impact on India, and on people in Andhra Pradesh and Telangana only if there is a real link; don't force one",
  "The other side": () => "other views, responses, criticism or the official response, from the SOURCES; if there are none yet, say so",
  "Questions viewers will ask": () => "3 to 5 questions people would really ask, each answered in two or three sentences from the SOURCES; if the answer isn't known yet, say so",
  "What happens next": () => "next steps known from the SOURCES",
  "Punchline": () => "a closing line, then ask viewers to follow for more",
  "Outro": () => "short wrap-up; ask viewers to like, share and subscribe",
};
const COVER: Record<ScriptFormat, (seconds: number) => string> = {
  short: (s) => s <= 35 ? "Only the single most important development. Leave everything else out."
    : s <= 100 ? "The facts a viewer must know, one short sentence each, then why it matters."
    : "The main facts with their numbers, one piece of background, the impact and the next step.",
  long: (s) => s <= 240 ? "Only the essentials: the main facts, the one piece of background viewers need, the impact and the next step. Put the official response or the other side into What happened, in one or two sentences. Leave out minor details."
    : s <= 420 ? "The main facts with the most important numbers and statements, short background, the key moments, the impact, the other side and the next step."
    : s <= 840 ? "The whole story: who, where, numbers, what officials and people said, background, timeline, impact, the other side and what comes next."
    : "Everything in the SOURCES that belongs to this event: each report's own details, figures, statements, places and people, the history behind it, comparisons the SOURCES make and what different groups say. Explain terms and institutions viewers may not know.",
};

const ASK = 1.07; // the models write a little less than they are asked for
/** How long the script must be, what to cover in that time, and its sections. */
export function plan(format: ScriptFormat, language: ScriptLang, seconds: number): string {
  const total = Math.round(wordsFor(seconds, language) * ASK);
  return `${format === "long" ? "LONG VIDEO" : "SHORT VERTICAL VIDEO (YouTube Shorts / Reels)"}
LENGTH: ${seconds >= 120 ? `${+(seconds / 60).toFixed(1)} minutes` : `${seconds} seconds`} read aloud at ${PACE[language]} ${language === "te" ? "Telugu" : "English"} words a minute = about ${total} words (${Math.round(total * 0.92)} to ${Math.round(total * 1.08)}). Count only words that are read aloud, not headers, visual cues, titles or thumbnail text. This time was chosen for the video: it overrides any other length, including one in DESK STYLE.
COVER in this time: ${COVER[format](seconds)}
Reach the length with real detail from the SOURCES, never with repetition, filler or invented facts. Set "enough" to false only when the SOURCES hold too few facts for this time; then write the longest honest script they allow. Otherwise set it to true.
Sections, in this order:
${sectionsFor(format, seconds).map((p) => `## ${p.name}\n(about ${Math.max(4, Math.round(p.share * total))} words: ${WHAT[p.name](p.items, format)})`).join("\n")}
## Titles & thumbnail
(3 YouTube title options, one per line starting with "- ", each under ${format === "long" ? 70 : 60} characters; then one line starting with "Thumbnail: " with 2–4 words)`;
}

export const checkRules = (claims: number) => `You are a strict fact-checker for a news channel. You get numbered SOURCES and a SCRIPT (in Telugu or English).
List the factual claims in the script: every number, name, title, place, date, time, quote, and stated cause or consequence. Check each one against the SOURCES only, never against your own knowledge.
Verdicts:
- confirmed: a source clearly states it.
- partly: sources differ, or the script is more specific or stronger than the sources.
- not_found: no source supports it.
- contradicted: a source says otherwise.
Merge repeats of the same fact. At most ${claims} claims, most important first. Ignore opinions, greetings, calls to subscribe and the title suggestions.
For each claim: "claim" is a short English statement; "quote" is the exact phrase from the script it comes from (at most 80 characters, in the script's language); "sources" are the numbers of the sources that support or contradict it; "note" explains a partly / not_found / contradicted verdict in one short English sentence (empty for confirmed).
Also list "conflicts": places where the sources disagree with each other (for example different numbers), each with what it is about and the detail.
"summary": one English sentence on how reliable the script is overall.`;

export const CHECK_SCHEMA = {
  name: "fact_check", strict: true,
  schema: {
    type: "object", additionalProperties: false, required: ["summary", "claims", "conflicts"],
    properties: {
      summary: { type: "string" },
      claims: {
        type: "array", items: {
          type: "object", additionalProperties: false, required: ["claim", "quote", "verdict", "sources", "note"],
          properties: {
            claim: { type: "string" }, quote: { type: "string" },
            verdict: { type: "string", enum: ["confirmed", "partly", "not_found", "contradicted"] },
            sources: { type: "array", items: { type: "integer" } }, note: { type: "string" },
          },
        },
      },
      conflicts: {
        type: "array", items: {
          type: "object", additionalProperties: false, required: ["about", "detail"],
          properties: { about: { type: "string" }, detail: { type: "string" } },
        },
      },
    },
  },
};
