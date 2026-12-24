// Initial feed tags. The owner's Desk reviews priority stories with Codex.
export type Region = "ap" | "india" | "world";

// English keywords are matched as whole words; Telugu keywords as substrings
// (Telugu nouns carry suffixes, e.g. హైదరాబాద్‌లో).
type KW = { en: string[]; te: string[] };

const AP: KW = {
  en: ["andhra", "telangana", "hyderabad", "secunderabad", "cyberabad", "amaravati", "vijayawada", "visakhapatnam", "vizag",
    "tirupati", "tirumala", "guntur", "nellore", "kurnool", "kadapa", "anantapur", "anantapuramu", "kakinada", "rajahmundry",
    "rajamahendravaram", "warangal", "karimnagar", "khammam", "nizamabad", "srikakulam", "vizianagaram", "ongole", "eluru",
    "chittoor", "polavaram", "chandrababu", "jagan", "revanth", "pawan kalyan", "ktr", "kcr", "tdp", "ysrcp", "ysr", "brs",
    "jana sena", "janasena", "ghmc", "tollywood", "telugu", "lokesh", "harish rao", "medak", "nalgonda", "mahabubnagar", "adilabad"],
  te: ["ఆంధ్ర", "ఏపీ", "తెలంగాణ", "హైదరాబాద్", "అమరావతి", "విజయవాడ", "విశాఖ", "తిరుపతి", "తిరుమల", "గుంటూరు", "నెల్లూరు",
    "కర్నూలు", "కడప", "అనంతపురం", "కాకినాడ", "రాజమండ్రి", "వరంగల్", "కరీంనగర్", "ఖమ్మం", "నిజామాబాద్", "చంద్రబాబు", "జగన్",
    "రేవంత్", "పవన్", "కేటీఆర్", "కేసీఆర్", "టీడీపీ", "వైసీపీ", "బీఆర్ఎస్", "జనసేన", "జీహెచ్ఎంసీ", "టాలీవుడ్", "లోకేష్", "పోలవరం"],
};
const INDIA: KW = {
  en: ["india", "indian", "delhi", "new delhi", "modi", "parliament", "lok sabha", "rajya sabha", "supreme court", "centre", "union government",
    "bjp", "congress", "rahul gandhi", "amit shah", "rbi", "sebi", "isro", "mumbai", "bengaluru", "bangalore", "chennai", "kolkata",
    "kerala", "karnataka", "tamil nadu", "maharashtra", "bihar", "uttar pradesh", "gujarat", "rajasthan", "punjab", "odisha",
    "west bengal", "assam", "manipur", "jharkhand", "chhattisgarh", "madhya pradesh", "haryana", "goa", "kashmir", "sensex", "nifty", "bcci"],
  te: ["భారత్", "భారత", "ఇండియా", "ఢిల్లీ", "మోదీ", "పార్లమెంట్", "లోక్‌సభ", "రాజ్యసభ", "సుప్రీం", "కేంద్ర", "బీజేపీ", "కాంగ్రెస్",
    "అమిత్ షా", "రాహుల్", "ముంబై", "బెంగళూరు", "చెన్నై", "కర్ణాటక", "తమిళనాడు", "కేరళ", "మహారాష్ట్ర", "బిహార్", "ఇస్రో"],
};
const WORLD: KW = {
  en: ["usa", "u.s.", "america", "american", "trump", "biden", "washington", "white house", "china", "chinese", "beijing",
    "pakistan", "russia", "russian", "putin", "kremlin", "ukraine", "zelensky", "israel", "gaza", "hamas", "iran", "uk", "britain",
    "british", "london", "europe", "european", "eu", "nato", "japan", "nepal", "bangladesh", "sri lanka", "afghanistan", "taliban",
    "united nations", "canada", "germany", "france", "korea", "saudi", "uae", "dubai", "syria", "africa", "myanmar", "taiwan", "australia"],
  te: ["అమెరికా", "ట్రంప్", "చైనా", "పాకిస్తాన్", "పాక్", "రష్యా", "పుతిన్", "ఉక్రెయిన్", "ఇజ్రాయెల్", "గాజా", "ఇరాన్", "బ్రిటన్",
    "జపాన్", "బంగ్లాదేశ్", "శ్రీలంక", "నేపాల్", "ఆఫ్ఘనిస్తాన్", "కెనడా", "దుబాయ్", "సౌదీ", "ఆస్ట్రేలియా"],
};

const reCache = new Map<string, RegExp>();
function wordRe(w: string) {
  let r = reCache.get(w);
  if (!r) {
    r = new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`, "iu");
    reCache.set(w, r);
  }
  return r;
}
function score(text: string, lower: string, kw: KW): number {
  let n = 0;
  for (const w of kw.en) if (wordRe(w).test(lower)) n++;
  for (const w of kw.te) if (w.length <= 3 ? teStartRe(w).test(text) : text.includes(w)) n++;
  return n;
}
// Short Telugu keywords (e.g. ఐటీ, నటి) must start a word, to avoid matching inside longer words.
function teStartRe(w: string) {
  let r = reCache.get("te:" + w);
  if (!r) { r = new RegExp(`(^|[^\\u0C00-\\u0C7F])${w}`, "u"); reCache.set("te:" + w, r); }
  return r;
}

export function detectRegion(text: string, def: Region): Region {
  const lower = text.toLowerCase();
  if (score(text, lower, AP) > 0) return "ap";
  const india = score(text, lower, INDIA);
  const world = score(text, lower, WORLD);
  if (def === "ap") return world > 0 && india === 0 ? "world" : india > 0 ? "india" : "ap";
  if (def === "india") return world > 0 && india === 0 ? "world" : "india";
  return "world";
}

const TOPICS: [string, KW][] = [
  ["Weather", { en: ["rain", "rains", "rainfall", "cyclone", "flood", "floods", "heatwave", "heat wave", "imd", "monsoon", "storm", "cold wave", "weather", "thunderstorm", "fog", "dense fog"],
    te: ["వర్షం", "వర్షాలు", "తుఫాను", "తుపాను", "వరద", "వడగాల్పులు", "వాతావరణ", "చలి", "అల్పపీడనం"] }],
  ["Sports", { en: ["cricket", "ipl", "odi", "t20", "test match", "test series", "football", "fifa", "hockey", "tennis", "badminton", "olympic",
    "olympics", "kabaddi", "chess", "wicket", "wickets", "innings", "bcci", "icc", "world cup", "match", "squad"],
    te: ["క్రికెట్", "మ్యాచ్", "ఐపీఎల్", "టీ20", "వన్డే", "ఫుట్‌బాల్", "ఒలింపిక్", "వికెట్", "టీమిండియా"] }],
  ["Entertainment", { en: ["film", "films", "movie", "movies", "cinema", "box office", "actor", "actress", "trailer", "teaser", "tollywood",
    "bollywood", "ott", "song", "director", "celebrity", "web series", "bigg boss"],
    te: ["సినిమా", "చిత్రం", "హీరో", "హీరోయిన్", "ట్రైలర్", "టీజర్", "బాక్సాఫీస్", "టాలీవుడ్", "డైరెక్టర్", "ఓటీటీ", "నటుడు", "నటి", "బిగ్ బాస్"] }],
  ["Crime", { en: ["murder", "murdered", "killed", "arrest", "arrested", "theft", "fraud", "scam", "rape", "assault", "stabbed", "kidnap",
    "kidnapped", "robbery", "cyber crime", "cybercrime", "drugs", "ganja", "accused", "custody", "racket", "smuggling"],
    te: ["హత్య", "అరెస్ట్", "మోసం", "దొంగ", "అత్యాచారం", "కిడ్నాప్", "గంజాయి", "నిందితు", "స్మగ్లింగ్", "సైబర్ నేర"] }],
  ["Health", { en: ["hospital", "health", "doctor", "doctors", "disease", "virus", "vaccine", "cancer", "covid", "dengue", "malaria",
    "medical", "world health organization", "flu", "outbreak"],
    te: ["ఆసుపత్రి", "ఆస్పత్రి", "ఆరోగ్య", "వైద్య", "వ్యాధి", "వైరస్", "డెంగ్యూ", "క్యాన్సర్", "వ్యాక్సిన్"] }],
  ["Tech", { en: ["ai", "artificial intelligence", "tech", "technology", "smartphone", "startup", "startups", "isro", "satellite", "software",
    "semiconductor", "chip", "chips", "google", "apple", "microsoft", "openai", "nvidia", "internet", "5g", "data centre", "data center", "it sector"],
    te: ["టెక్", "సాఫ్ట్‌వేర్", "ఐటీ", "ఉపగ్రహ", "ఇస్రో", "స్మార్ట్‌ఫోన్", "ఏఐ", "కృత్రిమ మేధ"] }],
  ["Business", { en: ["market", "markets", "sensex", "nifty", "stock", "stocks", "shares", "rupee", "gdp", "inflation", "economy", "bank",
    "banks", "budget", "investment", "investments", "tax", "gst", "ipo", "profit", "revenue", "exports", "imports", "trade", "repo rate", "gold price"],
    te: ["మార్కెట్", "సెన్సెక్స్", "నిఫ్టీ", "షేర్", "రూపాయి", "బ్యాంక్", "బడ్జెట్", "పెట్టుబడ", "బంగారం", "జీఎస్టీ", "ధరలు"] }],
  ["Politics", { en: ["minister", "election", "elections", "poll", "polls", "bjp", "congress", "tdp", "ysrcp", "brs", "mla", "mlas", "mp", "mps",
    "assembly", "parliament", "cabinet", "party", "opposition", "vote", "lok sabha", "prime minister", "chief minister", "modi",
    "chandrababu", "jagan", "revanth", "kcr", "ktr", "pawan kalyan", "janasena", "president", "senate"],
    te: ["మంత్రి", "ఎన్నిక", "ఎమ్మెల్యే", "ఎంపీ", "అసెంబ్లీ", "పార్టీ", "సీఎం", "ముఖ్యమంత్రి", "టీడీపీ", "వైసీపీ", "బీఆర్ఎస్", "బీజేపీ",
      "కాంగ్రెస్", "జనసేన", "ప్రధాని", "చంద్రబాబు", "జగన్", "రేవంత్"] }],
];

const PATH_HINTS: [RegExp, string][] = [
  [/\/(sports?|cricket|football)\//i, "Sports"],
  [/\/(entertainment|movies?|cinema|tollywood|bollywood|ott)\//i, "Entertainment"],
  [/\/(business|markets?|economy|money|personal-finance)\//i, "Business"],
  [/\/(technology|tech|gadgets|science)\//i, "Tech"],
  [/\/crime\//i, "Crime"],
  [/\/health\//i, "Health"],
  [/\/weather\//i, "Weather"],
  [/\/(politics|elections?)\//i, "Politics"],
];

export const TOPIC_NAMES = TOPICS.map((t) => t[0]);

export function detectTopic(text: string, url: string, categories: string[], hint: string | null): string {
  if (hint) return hint;
  for (const [re, t] of PATH_HINTS) if (re.test(url)) return t;
  const catText = categories.join(" ").toLowerCase();
  for (const [t] of TOPICS) if (catText.includes(t.toLowerCase())) return t;
  const lower = text.toLowerCase();
  let best = "General", bestN = 0;
  for (const [t, kw] of TOPICS) {
    const n = score(text, lower, kw);
    if (n > bestN) { best = t; bestN = n; }
  }
  return best;
}

export function detectLanguage(title: string, fallback: string): string {
  const te = (title.match(/[\u0C00-\u0C7F]/g) ?? []).length;
  const hi = (title.match(/[\u0900-\u097F]/g) ?? []).length;
  const la = (title.match(/[A-Za-z]/g) ?? []).length;
  if (te > 0 && te >= la * 0.3) return "te";
  if (hi > la) return "hi";
  if (la > 0) return "en";
  return fallback;
}
