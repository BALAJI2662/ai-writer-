import { createClient } from "@/lib/supabase/server";
import { ownPage, wrongPage } from "@/lib/desk/server";
import { addPeople, connectWhatsApp, disconnectWhatsApp, listGroups, removePerson, sendNow, setGroup, setSwitches, whatsappStatus, WhatsAppError } from "@/lib/desk/whatsapp";

const json = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const PREFS = ["whatsapp_breaking", "whatsapp_trending", "whatsapp_digest", "whatsapp_team_activity", "whatsapp_script_formats", "whatsapp_script_languages",
  "whatsapp_short_seconds", "whatsapp_long_seconds", "whatsapp_script_model"];

export async function POST(req: Request) {
  if (!ownPage(req)) return json({ error: wrongPage() }, 403);
  const db = await createClient();
  const { data, error: unreachable } = await db.rpc("whoami");
  if (unreachable) return json({ error: "Can't reach the desk's database. It tries again by itself." }, 503);
  if (data?.[0]?.role !== "owner") return json({ error: "Only the signed-in desk owner can manage WhatsApp." }, 403);
  try {
    const { action, enabled, to, group, person, groupOn, prefs } = await req.json();
    if (action === "change") { await disconnectWhatsApp(); await db.rpc("wa_unregister"); }
    if (action === "connect" || action === "change") {
      await connectWhatsApp(async () => {
        const { data: token, error } = await db.rpc("wa_register");
        if (error || typeof token !== "string") throw new WhatsAppError("Couldn't register this desk. Check your connection and try again.");
        return token;
      });
    } else if (action === "disconnect") {
      await disconnectWhatsApp();
      await db.rpc("wa_unregister");
    } else if (action === "add") await addPeople(String(to ?? ""));
    else if (action === "remove") await removePerson(String(to ?? ""));
    else if (action === "groups") return json({ groups: await listGroups() });
    else if (action === "group") await setGroup(String(group ?? ""));
    else if (action === "switches") await setSwitches(person === true, groupOn === true);
    else if (action === "test") await sendNow("story");
    else if (action === "digest") await sendNow("digest");
    else if (action === "prefs") {
      const patch = Object.fromEntries(Object.entries(prefs ?? {}).filter(([k]) => PREFS.includes(k)));
      const { error } = await db.from("alert_settings").update(patch).eq("id", 1);
      if (error) throw new WhatsAppError("Couldn't save that. Try again.");
    } else if (action === "power") {
      const { error } = await db.rpc("set_whatsapp", { p_on: enabled === true });
      if (error) throw new WhatsAppError("Couldn't change the WhatsApp switch. Try again.");
    }
    else if (action !== "status") return json({ error: "Unknown request" }, 400);
    const { data: g } = await db.from("alert_settings").select("*").eq("id", 1).single();
    return json({ ...(await whatsappStatus()), enabled: g?.whatsapp_enabled !== false, digestTime: String(g?.digest_time ?? "").slice(0, 5),
      prefs: Object.fromEntries(PREFS.map((k) => [k, g?.[k]])) });
  } catch (e) {
    return json({ error: e instanceof WhatsAppError ? e.message : "WhatsApp request failed. Try again." }, 400);
  }
}
