// Headline similarity for grouping articles about the same event.
// Works on English and Telugu (Unicode letters + combining marks).

const STOP = new Set(`a an the and or of in on at to for from by with as is are was were be been being it its this that these those
has have had will would can could should may might not no yes but if then than so such into over after before amid about
against between during under up down out off new news latest live update updates today now video photos watch says said
say report reports first one two three four five more most also just over year years day days week month time all
india indian andhra pradesh telangana hyderabad state govt government minister chief cm city police official officials
here what why how who when where which ap ts`.split(/\s+/).concat([
  "తెలంగాణ", "ఆంధ్రప్రదేశ్", "ఏపీ", "హైదరాబాద్", "సీఎం", "ప్రభుత్వం", "వార్తలు", "కీలక", "భారీ", "మరో", "ఈ", "ఆ",
  "కోసం", "తర్వాత", "లో", "నుంచి", "పై", "అని", "ఇక", "కూడా", "వీడియో", "లైవ్", "తాజా",
]));

// Strip common Telugu postpositions glued to nouns (హైదరాబాద్‌లో -> హైదరాబాద్)
const TE_SUFFIX = /(\u200c)?(లో|కు|ను|తో|పై|కి|ని|గా|లకు|ల్లో|లను|ల)$/u;

export function titleTokens(title: string): string[] {
  const words = title.normalize("NFC").toLowerCase()
    .replace(/\u200c|\u200d/g, "")
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const out = new Set<string>();
  for (let w of words) {
    if (/[\u0C00-\u0C7F]/.test(w)) {
      if (w.length > 4) w = w.replace(TE_SUFFIX, "");
    } else {
      if (w.length > 4 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
    }
    if (w.length < 3 && !/^\d{2,}$/.test(w)) continue;
    if (STOP.has(w)) continue;
    out.add(w);
  }
  return [...out];
}

// shared = number of tokens in common. Returns 0 when not a match.
export function matchScore(shared: number, a: number, b: number): number {
  const overlap = shared / Math.min(a, b);
  const jacc = shared / (a + b - shared);
  if (shared >= 4 && overlap >= 0.5) return overlap + jacc;
  if (shared >= 3 && overlap >= 0.6) return overlap + jacc;
  if (shared >= 2 && overlap >= 0.8 && Math.min(a, b) <= 3) return overlap + jacc;
  return 0;
}
