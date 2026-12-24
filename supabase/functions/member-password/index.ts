// Lets the desk owner set a team member's sign-in password, so no email is needed.
import { createClient } from "npm:@supabase/supabase-js@2";

const url = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Not allowed" }, 405);
  const authorization = req.headers.get("Authorization") ?? "";
  // whoami runs as the caller, so the database decides who the owner is.
  const caller = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { auth: { persistSession: false }, global: { headers: { Authorization: authorization } } });
  const { data: me } = await caller.rpc("whoami");
  if (me?.[0]?.role !== "owner") return json({ error: "Only the desk owner can set passwords." }, 403);

  const { member, password } = await req.json().catch(() => ({}));
  if (typeof member !== "string" || typeof password !== "string") return json({ error: "Bad request" }, 400);
  if (password.length < 8 || password.length > 72) return json({ error: "Use a password of 8 to 72 characters." }, 400);

  const { data, error } = await admin.rpc("member_login_target", { p_member: member });
  const target = data?.[0];
  if (error || !target) return json({ error: "That person isn't on the team." }, 404);
  if (!target.active) return json({ error: "That person is blocked. Allow them first." }, 400);
  // One owner must not be able to take over another owner's working login.
  if (target.member_role === "owner" && target.ever_signed_in) return json({ error: "This owner already signs in. They can use Change password themselves." }, 403);

  const result = target.login_id
    ? await admin.auth.admin.updateUserById(target.login_id, { password, email_confirm: true })
    : await admin.auth.admin.createUser({ email: target.email, password, email_confirm: true });
  if (result.error) return json({ error: result.error.message }, 400);
  return json({ ok: true });
});
