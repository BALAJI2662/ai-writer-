export type OutboxItem = {
  id: number; kind: "breaking" | "trending" | "digest"; story_id?: number; title?: string; title_en?: string | null; region?: string; topic?: string;
  outlets?: string[]; importance?: number | null; viral?: number | null; reason?: string | null; url?: string | null;
  stories?: { region: string; title: string; outlets: number; importance: number | null }[] | null;
};
const REGION: Record<string, string> = { ap: "Andhra & Telangana", india: "India", world: "World" };
// Headlines come from outside: stop them from changing WhatsApp formatting.
const plain = (s: string) => s.replace(/[*_~`]/g, "").replace(/\s+/g, " ").trim();

export function messageText(m: OutboxItem, head?: string): string {
  if (m.kind === "digest") {
    const lines = [head ?? "☀️ *Morning digest*"];
    for (const region of ["ap", "india", "world"]) {
      const list = (m.stories ?? []).filter((s) => s.region === region);
      if (!list.length) continue;
      lines.push("", `*${REGION[region]}*`);
      list.forEach((s, i) => lines.push(`${i + 1}. ${plain(s.title).slice(0, 140)} (${s.outlets} outlet${s.outlets === 1 ? "" : "s"}${s.importance == null ? "" : ` · ⭐${s.importance}`})`));
    }
    return lines.join("\n");
  }
  const outlets = m.outlets ?? [];
  return [
    `${head ?? (m.kind === "trending" ? ((m.viral ?? 0) >= 7 ? "🔥 *VIRAL*" : "📈 *TRENDING*") : "🔴 *BREAKING*")} · ${REGION[m.region ?? ""] ?? ""} · ${plain(m.topic ?? "")}`, "",
    `*${plain(m.title ?? "")}*`, m.title_en ? plain(m.title_en) : null, "",
    `📰 ${outlets.length} outlet${outlets.length === 1 ? "" : "s"}: ${outlets.slice(0, 6).map(plain).join(", ")}${outlets.length > 6 ? "…" : ""}`,
    m.importance == null ? null : `⭐ Importance ${m.importance}/10 · 🔥 Viral ${m.viral ?? 0}/10`,
    m.reason ? plain(m.reason) : null,
    m.url && /^https?:\/\//.test(m.url) ? `\n${m.url}` : null,
    m.story_id ? "\n↩️ Reply to this message: *1* Shortlist · *2* Write script · *3* Ignore" : null,
  ].filter((x) => x !== null).join("\n");
}

export type Note = {
  id: number; group_only: boolean; kind: "team" | "script"; title: string; title_en?: string | null; region: string; topic: string;
  act?: string; who?: string; to?: string | null; body?: string | null;
  scripts?: { format: string; language: string; ok: boolean }[] | null; claims?: number; confirmed?: number;
};
export function noteText(n: Note): string {
  const story = [`*${plain(n.title)}*`, n.title_en ? plain(n.title_en) : null];
  const where = `${REGION[n.region] ?? ""} · ${plain(n.topic)}`;
  if (n.kind === "team") {
    const who = `*${plain(n.who ?? "Someone")}*`;
    const head = n.act === "comment" ? `💬 ${who} commented` : n.act === "changes" ? `✏️ ${who} sent the script back for changes`
      : n.act === "resubmit" ? `🔁 ${who} made the changes and sent the script for approval` : n.act === "status" ? `✅ ${who} approved the script`
      : `👤 ${who} assigned this story to *${plain(n.to ?? "someone")}*`;
    const body = n.body ? `\n“${n.body.length > 900 ? n.body.slice(0, 900) + "…" : n.body}”` : null;
    return [head, "", ...story, where, body].filter((x) => x !== null).join("\n");
  }
  const label = (s: { format: string; language: string }) => `${s.format === "long" ? "Long" : "Short"} · ${s.language === "te" ? "Telugu" : "English"}`;
  const all = n.scripts ?? [], ok = all.filter((s) => s.ok), bad = all.filter((s) => !s.ok);
  const claims = n.claims ?? 0, confirmed = n.confirmed ?? 0;
  return [`${ok.length ? "📝 *Script ready*" : "⚠️ *Script failed*"} · ${where}`, "", ...story, "",
    ok.length ? `✍️ ${ok.map(label).join(", ")}` : null, bad.length ? `❌ Failed: ${bad.map(label).join(", ")}` : null,
    claims ? `🔎 Fact-check: ${confirmed} of ${claims} claims confirmed${claims > confirmed ? ` · ⚠ ${claims - confirmed} to check` : ""}` : null, "",
    ok.length ? "Open *Scripts* on the desk to review it." : "Try again from the desk."].filter((x) => x !== null).join("\n");
}

// What someone meant by replying to an alert. Anything else is ignored.
export function replyAction(text: string): "shortlist" | "script" | "ignore" | null {
  const t = text.toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
  return t === "1" || t === "shortlist" ? "shortlist" : t === "2" || t === "write script" || t === "script" ? "script" : t === "3" || t === "ignore" ? "ignore" : null;
}

// Indian 10-digit numbers get +91. Anything else needs its country code.
export function phoneDigits(raw: string): string | null {
  let d = raw.replace(/\D/g, "").replace(/^0+/, "");
  if (d.length === 10) d = "91" + d;
  return d.length >= 11 && d.length <= 15 ? d : null;
}
