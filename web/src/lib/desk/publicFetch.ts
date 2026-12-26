import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

// Reads a website for "Add source". Only public addresses: never this computer, the local network or the server's own services.
const inside = new BlockList();
for (const [ip, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) inside.addSubnet(ip, bits, "ipv4");
for (const [ip, bits] of [["::", 128], ["::1", 128], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) inside.addSubnet(ip, bits, "ipv6");

export class NotPublic extends Error {}
type Look = (host: string, options: { all: true }) => Promise<{ address: string; family: number }[]>;
export async function isPublic(url: URL, look: Look = lookup): Promise<boolean> {
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!isIP(host) && !host.includes(".")) return false;
  const found = await look(host, { all: true }).catch(() => []);
  return found.length > 0 && found.every((a) => !inside.check(a.address, a.family === 6 ? "ipv6" : "ipv4"));
}

const LIMIT = 5_000_000; // bytes
async function read(r: Response) {
  const reader = r.body?.getReader(), decoder = new TextDecoder();
  let text = "", size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > LIMIT) { await reader.cancel(); throw new Error("That page is too big to be a news feed."); }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}
/** Follows redirects one by one, so none of them can lead inside. */
export async function fetchPublic(address: string, headers: Record<string, string>, look?: Look) {
  let url = new URL(address);
  for (let hop = 0; hop < 6; hop++) {
    if (!await isPublic(url, look)) throw new NotPublic("Only public web addresses can be added.");
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(15_000), redirect: "manual", cache: "no-store" });
    const next = r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
    if (!next) return { status: r.status, text: r.ok ? await read(r) : "" };
    await r.body?.cancel();
    url = new URL(next, url);
  }
  throw new Error("That address keeps redirecting.");
}
