import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { parseFeed, decode } from "@/lib/parse";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 NewsDeskBot/1.0";

function allowed(u: URL) {
  if (!/^https?:$/.test(u.protocol)) return false;
  const h = u.hostname.toLowerCase();
  return !(h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || /^(127\.|10\.|192\.168\.|169\.254\.|0\.|\[|::1)/.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h));
}

async function get(url: string) {
  const r = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, text/html, application/json, */*" },
    signal: AbortSignal.timeout(15000), redirect: "follow",
  });
  return { status: r.status, text: r.ok ? await r.text() : "" };
}

// Checks a feed (or a website that advertises a feed) and reports what it finds.
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: me } = await supabase.rpc("whoami");
  if (!me || (me as unknown[]).length === 0) return NextResponse.json({ ok: false, error: "Not allowed" }, { status: 403 });

  const { url: raw } = await request.json().catch(() => ({ url: "" }));
  let url: URL;
  try { url = new URL(String(raw).trim().startsWith("http") ? String(raw).trim() : "https://" + String(raw).trim()); }
  catch { return NextResponse.json({ ok: false, error: "That doesn't look like a web address." }); }
  if (!allowed(url)) return NextResponse.json({ ok: false, error: "Only public web addresses can be added." });

  try {
    let feedUrl = url.toString();
    let { status, text } = await get(feedUrl);
    if (!text) return NextResponse.json({ ok: false, error: `The site answered with HTTP ${status}.` });
    let items = parseFeed(text, feedUrl.includes("gdeltproject.org") ? "gdelt" : "xml");

    if (!items.length && /<html/i.test(text)) {
      // A normal web page: look for the feed it advertises, then try the common /feed address.
      const m = text.match(/<link[^>]+type=["']application\/(?:rss|atom)\+xml["'][^>]*>/i);
      const href = m?.[0].match(/href=["']([^"']+)["']/i)?.[1];
      const candidates = [href ? new URL(decode(href), url).toString() : null, new URL("/feed", url).toString(), new URL("/rss", url).toString()].filter(Boolean) as string[];
      for (const c of candidates) {
        const cu = new URL(c);
        if (!allowed(cu)) continue;
        ({ status, text } = await get(c));
        items = text ? parseFeed(text, "xml") : [];
        if (items.length) { feedUrl = c; break; }
      }
    }
    if (!items.length) return NextResponse.json({ ok: false, error: "No news items found at this address. Try the site's RSS feed link." });
    return NextResponse.json({
      ok: true, feedUrl, count: items.length,
      sample: items.slice(0, 3).map((i) => ({ title: i.title, published: i.published ?? null })),
      host: new URL(feedUrl).hostname.replace(/^www\./, ""),
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error && e.name === "TimeoutError" ? "The site took too long to answer." : "Couldn't reach that address." });
  }
}
