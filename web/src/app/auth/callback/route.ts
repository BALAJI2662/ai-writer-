import { NextResponse, type NextRequest } from "next/server";
import type { EmailOtpType } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { deskAddress } from "@/lib/desk/server";

// Handles the link in sign-in, confirmation and password-reset emails.
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type") as EmailOtpType | null;
  const supabase = await createClient();

  let error: unknown = null;
  if (code) ({ error } = await supabase.auth.exchangeCodeForSession(code));
  else if (tokenHash && type) ({ error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type }));
  else error = new Error("missing code");

  // A password reset: the link says so (?next=/reset-password or type=recovery), or this browser asked for one.
  const wantsReset = url.searchParams.get("next") === "/reset-password" || type === "recovery" ||
    request.cookies.get("pw_reset")?.value === "1";
  const dest = new URL(error ? "/login?error=link" : wantsReset ? "/reset-password" : "/", deskAddress(request));
  const res = NextResponse.redirect(dest);
  if (!error && wantsReset) res.cookies.set("pw_reset", "", { path: "/", maxAge: 0 });
  return res;
}
