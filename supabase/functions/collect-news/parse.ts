// Small, dependency-free RSS / Atom / GDELT parser.
export type FeedItem = {
  title: string;
  link: string;
  summary?: string;
  published?: string;
  image?: string;
  outlet?: string;      // Google News <source>, GDELT domain
  categories: string[];
};

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—" };

export function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}
/** Shortens text and drops what the database refuses: control characters and halves of an emoji. */
export function tidy(s: string, max: number): string {
  return s.slice(0, max).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "").trim();
}
function safeChar(n: number) { try { return String.fromCodePoint(n); } catch { return ""; } }

export function stripTags(s: string): string {
  return decode(s).replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
}

function tag(block: string, name: string): string | undefined {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "i"));
  return m ? m[1] : undefined;
}
function attr(block: string, tagName: string, attrName: string, filter?: RegExp): string | undefined {
  const re = new RegExp(`<${tagName}\\b([^>]*)>`, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(block))) {
    if (filter && !filter.test(m[1])) continue;
    const a = m[1].match(new RegExp(`${attrName}\\s*=\\s*["']([^"']+)["']`, "i"));
    if (a) return decode(a[1]);
  }
  return undefined;
}

export function parseFeed(text: string, kind: "xml" | "gdelt"): FeedItem[] {
  if (kind === "gdelt") return parseGdelt(text);
  const out: FeedItem[] = [];
  const blocks = text.match(/<item\b[\s\S]*?<\/item>/gi) ?? text.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
  for (const b of blocks) {
    const title = tidy(stripTags(tag(b, "title") ?? ""), 300);
    let link = decode(tag(b, "link") ?? "").trim();
    if (!link || link.startsWith("<")) link = attr(b, "link", "href", /rel=["']alternate["']|^(?![\s\S]*rel=)/i) ?? attr(b, "link", "href") ?? "";
    if (!link) { const g = tag(b, "guid"); if (g && /^https?:/.test(decode(g).trim())) link = decode(g).trim(); }
    const rawDesc = tag(b, "description") ?? tag(b, "summary") ?? tag(b, "content:encoded") ?? tag(b, "content") ?? "";
    const summary = tidy(stripTags(rawDesc), 600) || undefined;
    const pubRaw = tag(b, "pubDate") ?? tag(b, "published") ?? tag(b, "updated") ?? tag(b, "dc:date");
    const published = pubRaw ? decode(pubRaw).trim() : undefined;
    const image = attr(b, "media:content", "url") ?? attr(b, "media:thumbnail", "url") ??
      attr(b, "enclosure", "url", /type=["']image/i) ?? (decode(rawDesc).match(/<img[^>]+src=["']([^"']+)["']/i)?.[1]);
    const outlet = tidy(stripTags(tag(b, "source") ?? ""), 120) || undefined;
    const categories = [...b.matchAll(/<category\b[^>]*>([\s\S]*?)<\/category>/gi)].map((m) => stripTags(m[1])).filter(Boolean);
    if (title && isWeb(link)) out.push({ title, link: tidy(link, 4000), summary, published, image: image && isWeb(image) ? tidy(image, 2000) : undefined, outlet, categories });
  }
  return out;
}

const isWeb = (link: unknown): link is string => typeof link === "string" && /^https?:\/\//i.test(link);

function parseGdelt(text: string): FeedItem[] {
  try {
    const j = JSON.parse(text);
    return (j.articles ?? []).map((a: Record<string, string>) => {
      const d = a.seendate?.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
      return {
        title: tidy(a.title ?? "", 300),
        link: a.url,
        published: d ? `${d[1]}-${d[2]}-${d[3]}T${d[4]}:${d[5]}:${d[6]}Z` : undefined,
        image: a.socialimage || undefined,
        outlet: (a.domain ?? "").replace(/^www\./, ""),
        categories: [],
      } as FeedItem;
    }).filter((x: FeedItem) => x.title && isWeb(x.link));
  } catch {
    return [];
  }
}
