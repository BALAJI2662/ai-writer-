import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type ChatGPTAccount = { email: string | null; plan: string | null };
export type AccountStatus = { signedIn: boolean; account: ChatGPTAccount | null; detailsUnavailable?: boolean };

type AccountOptions = { cwd: string; env: NodeJS.ProcessEnv; windowsHide: boolean; refreshToken: boolean };

// Read only the publicly documented account fields. No conversation or tool is started.
export function readAccount(file: string, args: string[], options: AccountOptions): Promise<AccountStatus> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: options.cwd, env: options.env, windowsHide: options.windowsHide, shell: false, stdio: ["pipe", "pipe", "ignore"] });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let settled = false;
    const timer = setTimeout(() => finish(undefined, new Error("Account information timed out.")), 12_000);

    function finish(result?: AccountStatus, error?: Error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      child.kill();
      if (error) reject(error);
      else if (result) resolve(result);
    }

    const fail = () => finish(undefined, new Error("Account information is unavailable."));
    const send = (message: object) => child.stdin.write(JSON.stringify(message) + "\n");
    child.stdin.on("error", fail);
    child.on("error", fail);
    child.on("close", fail);

    lines.on("line", line => {
      if (settled) return;
      let message: { id?: number; method?: string; result?: { account?: unknown }; error?: unknown };
      try { message = JSON.parse(line); } catch { return; }
      if (!message || typeof message !== "object") return;
      if ((message.method && message.id !== undefined) || message.error) { fail(); return; }
      if (message.id === 1 && message.result) {
        send({ method: "initialized" });
        send({ id: 2, method: "account/read", params: { refreshToken: options.refreshToken } });
      } else if (message.id === 2 && message.result) {
        const account = message.result.account as { type?: unknown; email?: unknown; planType?: unknown } | null;
        if (account?.type !== "chatgpt") { finish({ signedIn: false, account: null }); return; }
        finish({ signedIn: true, account: {
          email: typeof account.email === "string" ? account.email.slice(0, 320) : null,
          plan: typeof account.planType === "string" ? account.planType.slice(0, 80) : null,
        } });
      }
    });
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "ai_news_desk", title: "AI News Desk", version: "0.1.0" }, capabilities: { experimentalApi: true } } });
  });
}
