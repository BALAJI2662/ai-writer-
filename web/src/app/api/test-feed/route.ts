import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { parseFeed, decode } from "@/lib/parse";
import { NotPublic, fetchPublic } from "@/lib/desk/publicFetch";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 NewsDeskBot/1.0";

const get = (url: string) => fetchPublic(url, { "User-Agent": UA, Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, text/html, application/json, */*" });

// Checks a feed (or a website that advertises a feed) and reports what it finds.
export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: me, error: unreachable } = await supabase.rpc("whoami");
  if (unreachable) return NextResponse.json({ ok: false, error: "Can't reach the desk's database. Try again in a moment." }, { status: 503 });
  if (!me || (me as unknown[]).length === 0) return NextResponse.json({ ok: false, error: "Not allowed" }, { status: 403 });

  const { url: raw } = await request.json().catch(() => ({ url: "" }));
  let url: URL;
  try { url = new URL(String(raw).trim().startsWith("http") ? String(raw).trim() : "https://" + String(raw).trim()); }
  catch { return NextResponse.json({ ok: false, error: "That doesn't look like a web address." }); }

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
        ({ status, text } = await get(c).catch(() => ({ status: 0, text: "" })));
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
    if (e instanceof NotPublic) return NextResponse.json({ ok: false, error: e.message });
    return NextResponse.json({ ok: false, error: e instanceof Error && e.name === "TimeoutError" ? "The site took too long to answer." : "Couldn't reach that address." });
  }
}
