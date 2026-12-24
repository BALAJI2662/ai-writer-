import { homedir } from "node:os";
import { join } from "node:path";

// Logins the desk must keep (WhatsApp, background worker) live here, outside the project.
// Online, DESK_DATA_DIR points at the server's permanent disk.
export const DATA_DIR = process.env.DESK_DATA_DIR || join(homedir(), ".ai-news-desk");

// The desk's own web address when it runs online, e.g. desk.up.railway.app. Empty on the owner's PC.
export const publicHost = () => (process.env.DESK_PUBLIC_HOST || process.env.RAILWAY_PUBLIC_DOMAIN || "").trim().toLowerCase();
export const online = () => !!publicHost();

// Owner controls accept requests only from the desk's own page: on this PC, or at its own https address.
export function ownPage(req: Request) {
  const host = req.headers.get("host")?.toLowerCase();
  const origin = req.headers.get("origin")?.toLowerCase();
  if (!host || req.headers.get("content-type") !== "application/json") return false;
  if (online()) return host === publicHost() && origin === "https://" + host;
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) && (origin === "http://" + host || origin === "https://" + host);
}
export const wrongPage = () => online() ? "Open the desk at its own web address." : "Open the desk on localhost on the owner’s PC.";
