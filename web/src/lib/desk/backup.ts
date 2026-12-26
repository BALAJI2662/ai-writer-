import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DATA_DIR } from "./server";

// Once a day the desk saves the team's work in a file outside the project: stories, scripts with every version, comments, sources, settings.
const DIR = join(DATA_DIR, "backups");
const KEEP_DAYS = 14;
const NAME = /^desk-\d{4}-\d{2}-\d{2}\.json$/;
export type BackupStatus = { folder: string; kept: number; last: string | null };
const store = globalThis as typeof globalThis & { __deskBackup?: { next: number; busy: boolean } };
const b = (store.__deskBackup ??= { next: 0, busy: false });

const copies = async () => (await readdir(DIR).catch(() => [] as string[])).filter((f) => NAME.test(f)).sort().reverse();
export async function backupStatus(): Promise<BackupStatus> {
  const files = await copies();
  const last = files.length ? await stat(join(DIR, files[0])).then((s) => s.mtime.toISOString(), () => null) : null;
  return { folder: DIR, kept: files.length, last };
}
export const backupDue = () => !b.busy && Date.now() >= b.next;
/** Saves today's copy if there is none yet. Asked at most once an hour; a failure never disturbs the desk's other work. */
export async function dailyBackup(get: () => Promise<unknown>) {
  if (!backupDue()) return;
  b.busy = true; b.next = Date.now() + 3_600_000;
  try {
    const name = `desk-${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })}.json`;
    if ((await copies()).includes(name)) return;
    const copy = await get() as { format?: number } | null;
    if (!copy?.format) throw new Error("the database sent no copy");
    await mkdir(DIR, { recursive: true });
    await writeFile(join(DIR, name + ".part"), JSON.stringify(copy), { mode: 0o600 });
    await rename(join(DIR, name + ".part"), join(DIR, name));
    // Keep the last two weeks, and the first copy of every month.
    const files = await copies();
    const first = new Set(new Map(files.map((f) => [f.slice(5, 12), f])).values());
    for (const f of files.slice(KEEP_DAYS)) if (!first.has(f)) await rm(join(DIR, f), { force: true });
  } catch (e) {
    console.error("[desk] daily backup failed:", e instanceof Error ? e.message : e);
  } finally { b.busy = false; }
}
