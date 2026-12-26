import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type ChatGPTAccount = { email: string | null; plan: string | null };
export type AccountStatus = { signedIn: boolean; account: ChatGPTAccount | null; detailsUnavailable?: boolean };
/** Share of the ChatGPT allowance already used, and when it starts again. */
export type Usage = { used: number; resetsAt: string | null };

type Options = { cwd: string; env: NodeJS.ProcessEnv; windowsHide: boolean };

// Asks the official Codex app server one read-only question. No conversation or tool is started.
function ask<T>(file: string, args: string[], options: Options, method: string, params?: object): Promise<T> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: options.cwd, env: options.env, windowsHide: options.windowsHide, shell: false, stdio: ["pipe", "pipe", "ignore"] });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let settled = false;
    const timer = setTimeout(() => finish(undefined, new Error("Account information timed out.")), 12_000);

    function finish(result?: T, error?: Error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      child.kill();
      if (error) reject(error);
      else resolve(result as T);
    }

    const fail = () => finish(undefined, new Error("Account information is unavailable."));
    const send = (message: object) => child.stdin.write(JSON.stringify(message) + "\n");
    child.stdin.on("error", fail);
    child.on("error", fail);
    child.on("close", fail);

    lines.on("line", line => {
      if (settled) return;
      let message: { id?: number; method?: string; result?: T; error?: unknown };
      try { message = JSON.parse(line); } catch { return; }
      if (!message || typeof message !== "object") return;
      if ((message.method && message.id !== undefined) || message.error) { fail(); return; }
      if (message.id === 1 && message.result) {
        send({ method: "initialized" });
        send({ id: 2, method, ...(params ? { params } : {}) });
      } else if (message.id === 2 && message.result) finish(message.result);
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "ai_news_desk", title: "AI News Desk", version: "0.1.0" }, capabilities: { experimentalApi: true } } });
  });
}

// Read only the publicly documented account fields.
export async function readAccount(file: string, args: string[], options: Options & { refreshToken: boolean }): Promise<AccountStatus> {
  const { account } = await ask<{ account?: { type?: unknown; email?: unknown; planType?: unknown } | null }>(
    file, args, options, "account/read", { refreshToken: options.refreshToken });
  if (account?.type !== "chatgpt") return { signedIn: false, account: null };
  return { signedIn: true, account: {
    email: typeof account.email === "string" ? account.email.slice(0, 320) : null,
    plan: typeof account.planType === "string" ? account.planType.slice(0, 80) : null,
  } };
}

type Limit = { usedPercent?: unknown; resetsAt?: unknown } | null;
/** The fullest of the account's limits, because that one stops work first. */
export async function readUsage(file: string, args: string[], options: Options): Promise<Usage | null> {
  const { rateLimits } = await ask<{ rateLimits?: { primary?: Limit; secondary?: Limit } | null }>(file, args, options, "account/rateLimits/read");
  const [fullest] = [rateLimits?.primary, rateLimits?.secondary]
    .flatMap(l => typeof l?.usedPercent === "number" ? [{ used: Math.round(l.usedPercent), resetsAt: l.resetsAt }] : [])
    .sort((a, b) => b.used - a.used);
  if (!fullest) return null;
  return { used: fullest.used, resetsAt: typeof fullest.resetsAt === "number" ? new Date(fullest.resetsAt * 1000).toISOString() : null };
}
