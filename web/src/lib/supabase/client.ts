import { createBrowserClient } from "@supabase/ssr";
import { watchedFetch } from "@/lib/desk/connection";

// Separate client for password-reset links: Supabase puts the sign-in in the link itself (#access_token=…),
// so the link works even if this browser lost the code saved when the reset was requested.
export function createRecoveryClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { isSingleton: false, auth: { flowType: "implicit", detectSessionInUrl: true }, global: { fetch: watchedFetch } },
  );
}

export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { global: { fetch: watchedFetch } },
  );
}
