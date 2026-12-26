// Headline similarity for grouping articles about the same event.
// Works on English and Telugu (Unicode letters + combining marks).

const STOP = new Set(`a an the and or of in on at to for from by with as is are was were be been being it its this that these those
has have had will would can could should may might not no yes but if then than so such into over after before amid about
against between during under up down out off new news latest live update updates today now video photos watch says said
say report reports first one two three four five more most also just over year years day days week month time all
india indian andhra pradesh telangana hyderabad state govt government minister chief cm city police official officials
here what why how who when where which ap ts
january february march april june july august september october november december jan feb mar apr jun jul aug sep sept oct
nov dec monday tuesday wednesday thursday friday saturday sunday christmas photo gallery photogallery page`.split(/\s+/).concat([
  "తెలంగాణ", "ఆంధ్రప్రదేశ్", "ఏపీ", "హైదరాబాద్", "సీఎం", "ప్రభుత్వం", "వార్తలు", "కీలక", "భారీ", "మరో", "ఈ", "ఆ",
  "కోసం", "తర్వాత", "లో", "నుంచి", "పై", "అని", "ఇక", "కూడా", "వీడియో", "లైవ్", "తాజా",
  "జనవరి", "ఫిబ్రవరి", "మార్చి", "ఏప్రిల్", "మే", "జూన్", "జులై", "ఆగస్టు", "సెప్టెంబర్", "అక్టోబర్", "నవంబర్", "డిసెంబర్",
  "క్రిస్మస్", "నేడు", "రేపు", "ఘన", "ఘనంగా", "వేడుకలు",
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
    if ((w.length < 3 && !/^\d{2,}$/.test(w)) || /^20\d\d$/.test(w)) continue;
    if (STOP.has(w)) continue;
    out.add(w);
  }
  return [...out];
}

/**
 * Finds the story a new report belongs to: the one with the closest earlier headline. Once a story has 4 reports, the
 * headline must also share 2 words with what several of them say, so one loose match can't pull in unrelated news.
 */
export class StoryFinder<S extends number | string> {
  private reports: { region: string; size: number; story: S }[] = [];
  private users = new Map<string, number[]>(); // word -> the reports that use it
  private stories = new Map<S, { size: number; words: Map<string, number> }>();

  add(region: string, tokens: string[], story: S) {
    const i = this.reports.push({ region, size: tokens.length, story }) - 1;
    const s = this.stories.get(story) ?? { size: 0, words: new Map() };
    this.stories.set(story, s);
    s.size++;
    for (const t of tokens) {
      const l = this.users.get(t);
      if (l) l.push(i); else this.users.set(t, [i]);
      s.words.set(t, (s.words.get(t) ?? 0) + 1);
    }
  }

  find(region: string, tokens: string[]): S | null {
    if (tokens.length < 2) return null;
    const hits = new Map<number, number>();
    for (const t of tokens) for (const i of this.users.get(t) ?? []) hits.set(i, (hits.get(i) ?? 0) + 1);
    const fits = new Map<S, boolean>();
    let best: S | null = null, bestScore = 0;
    for (const [i, shared] of hits) {
      const r = this.reports[i];
      if (r.region !== region) continue;
      const score = matchScore(shared, tokens.length, r.size);
      if (score <= bestScore) continue;
      let ok = fits.get(r.story);
      if (ok === undefined) fits.set(r.story, ok = this.onSubject(r.story, tokens));
      if (ok) { best = r.story; bestScore = score; }
    }
    return best;
  }

  private onSubject(story: S, tokens: string[]): boolean {
    const s = this.stories.get(story)!;
    if (s.size < 4) return true;
    const common = tokens.filter((t) => (s.words.get(t) ?? 0) >= Math.max(2, s.size * 0.2)).length;
    return common >= 2 || (common === 1 && tokens.length <= 3);
  }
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
