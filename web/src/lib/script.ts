// Scripts are stored as plain text with "## Label | timing" section headers.
export type Section = { label: string; timing: string; text: string };

export function parseSections(body: string | null | undefined): Section[] {
  const out: Section[] = [];
  let cur: Section | null = null;
  for (const line of (body ?? "").split("\n")) {
    const m = /^##\s*(.*?)\s*(?:\|\s*(.*))?$/.exec(line);
    if (m) {
      if (cur) out.push(cur);
      cur = { label: m[1] || "Section", timing: (m[2] ?? "").trim(), text: "" };
    } else {
      if (!cur) cur = { label: "Intro", timing: "", text: "" };
      cur.text += (cur.text ? "\n" : "") + line;
    }
  }
  if (cur) out.push(cur);
  return out.map((s) => ({ ...s, text: s.text.trim() })).filter((s) => s.text || s.label !== "Intro");
}

export function joinSections(sections: Section[]): string {
  return sections.map((s) => `## ${s.label}${s.timing ? ` | ${s.timing}` : ""}\n${s.text.trim()}`).join("\n\n");
}

export function plainText(body: string): string {
  return parseSections(body).map((s) => `${s.label.toUpperCase()}${s.timing ? ` (${s.timing})` : ""}\n${s.text}`).join("\n\n");
}

export function wordCount(body: string): number {
  return parseSections(body).reduce((n, s) => n + s.text.replace(/\[[^\]]*\]/g, " ").split(/\s+/).filter(Boolean).length, 0);
}
