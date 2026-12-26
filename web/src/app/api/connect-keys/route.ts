import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { ownPage, wrongPage } from "@/lib/desk/server";
import { createHash } from "node:crypto";

const PROJECT_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;

// Owner only: copy the Telegram bot token from this computer's .env.local
// into the database's encrypted Vault, and point the bot's webhook at our telegram-bot function.
// The keys never reach the browser.
export async function POST(request: Request) {
  if (!ownPage(request)) return NextResponse.json({ ok: false, error: wrongPage() }, { status: 403 });
  const supabase = await createClient();
  const { data: me, error: unreachable } = await supabase.rpc("whoami");
  if (unreachable) return NextResponse.json({ ok: false, error: "Can't reach the desk's database. Try again in a moment." }, { status: 503 });
  const member = (me as { role: string }[] | null)?.[0];
  if (member?.role !== "owner") return NextResponse.json({ ok: false, error: "Only the owner can connect keys." }, { status: 403 });

  const results: string[] = [];
  const telegram = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!telegram) return NextResponse.json({ ok: false, error: "No Telegram token found in web/.env.local." });

  try {
    const me = await (await fetch(`https://api.telegram.org/bot${telegram}/getMe`, { signal: AbortSignal.timeout(15_000) })).json();
    if (!me.ok) return NextResponse.json({ ok: false, error: "Telegram rejected the bot token. Copy it again from @BotFather." });
    const { error } = await supabase.rpc("set_integration_secret", { p_name: "telegram_bot_token", p_value: telegram });
    if (error) return NextResponse.json({ ok: false, error: error.message });
    // Same secret the telegram-bot function derives from the token.
    const secret = createHash("sha256").update("newsdesk-webhook:" + telegram).digest("hex").slice(0, 48);
    const hook = await (await fetch(`https://api.telegram.org/bot${telegram}/setWebhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        url: `${PROJECT_URL}/functions/v1/telegram-bot`,
        secret_token: secret,
        allowed_updates: ["message", "callback_query", "my_chat_member", "channel_post"],
        drop_pending_updates: true,
      }),
    })).json();
    if (!hook.ok) return NextResponse.json({ ok: false, error: `Saved the token, but Telegram refused the webhook: ${hook.description}` });
    results.push(`Telegram bot @${me.result.username} connected`);
  } catch {
    return NextResponse.json({ ok: false, error: "Couldn't reach Telegram. Check the internet connection and try again." });
  }

  return NextResponse.json({ ok: true, message: results.join(". ") + "." });
}
