# AI News Desk

Collects Telugu and English news, scores and merges stories, sends Telegram and WhatsApp alerts, and writes fact-checked scripts.

- `web/`: the desk (Next.js), with files for running it on Railway
- `supabase/`: edge functions and recent database migrations
- [CODEX-DESK.md](CODEX-DESK.md): how to run, use and deploy it

## Run it

1. Create `web/.env.local` with `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. Never commit this file.
2. Run `npm --prefix web ci`, then `npm run build` and `npm run start`.

`supabase/migrations` holds only the later changes, so it can't recreate the whole database by itself.
