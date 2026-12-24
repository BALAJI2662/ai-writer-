// Reconnect WhatsApp and background work when the desk server starts, so neither needs an open browser tab.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NEXT_PHASE !== "phase-production-build") {
    const [{ resumeWhatsApp }, { resumeWorker }] = await Promise.all([import("./lib/desk/whatsapp"), import("./lib/desk/worker")]);
    resumeWhatsApp().catch(() => console.error("WhatsApp could not reconnect. Open the WhatsApp page to check it."));
    resumeWorker().catch(() => console.error("Background work could not start. Open AI Settings to check it."));
  }
}
