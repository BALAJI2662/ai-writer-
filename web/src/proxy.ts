import { createServerClient } from "@supabase/ssr";
import { isAuthRetryableFetchError } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";

// Keeps the Supabase session fresh and sends signed-out visitors to /login.
export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request });
  // Was signed in on this browser. A requested email link only leaves cookies that end in -code-verifier: they don't count.
  const returning = request.cookies.getAll().some((c) => /^sb-.+-auth-token(\.\d+)?$/.test(c.name));
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      global: { fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(8000) }) },
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (list) => {
          list.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          list.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        },
      },
    },
  );

  // Every answer carries the session changes, also the "sign in again" ones: otherwise a browser keeps an ended session and tries it over and over.
  const keep = (answer: NextResponse) => {
    response.cookies.getAll().forEach((c) => answer.cookies.set(c));
    return answer;
  };
  const { data, error } = await supabase.auth.getClaims();
  const signedIn = !!data?.claims;
  const path = request.nextUrl.pathname;
  // /reset-password signs in from the link itself (in the #fragment the server can't see), so it checks on its own.
  const isPublic = path.startsWith("/login") || path.startsWith("/auth") || path.startsWith("/reset-password");

  // Email links can land on any page with ?code=… (Supabase falls back to the Site URL): finish sign-in.
  const code = request.nextUrl.searchParams.get("code");
  if (!signedIn && code && !path.startsWith("/auth")) {
    const url = request.nextUrl.clone();
    url.pathname = "/auth/callback";
    url.search = `?code=${encodeURIComponent(code)}`;
    return keep(NextResponse.redirect(url));
  }

  // The sign-in service can't be reached, but this browser is signed in: open the page, which says so and tries again.
  // Nothing is shown to strangers this way: the database checks the sign-in on every request.
  const unreachable = isAuthRetryableFetchError(error) && returning;
  if (!signedIn && path.startsWith("/api/")) {
    return keep(NextResponse.json({ error: unreachable ? "Can't reach the sign-in service. Try again in a moment." : "Your sign-in has ended. Sign in again." }, { status: unreachable ? 503 : 401 }));
  }
  if (!signedIn && !isPublic && !unreachable) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = returning ? "?ended=1" : "";
    return keep(NextResponse.redirect(url));
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
