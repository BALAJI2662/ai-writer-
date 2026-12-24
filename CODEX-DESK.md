# Codex in AI News Desk

## Start the local Desk

On Windows, double-click `Start AI News Desk.cmd` and choose port 3000 or 3001. Keep its terminal open while using the Desk. Alternatively, from this project folder run `npm.cmd run start` and open [News desk](http://localhost:3000/), or run `npm.cmd run start -- --port 3001` and open [News desk on port 3001](http://localhost:3001/). The server binds to IPv4 loopback (`127.0.0.1`), so if `localhost` fails to resolve, use the same port with `127.0.0.1`. Use `npm.cmd run build` first after changing the web app. For development use `npm.cmd run dev` instead of starting the production server.

1. Sign in with your Desk owner account on this PC. If a reused email link says you already have a session, select **Go to the desk**. When requesting a link, open it once in the same browser profile.
2. Select a story. **News assessment → Review with Codex** checks the latest reports for that headline. Use the sort menu for importance, trending, viral potential or breaking coverage.
3. Choose **Write script** and select **Telugu**, **English** or **Telugu + English** with **Long**, **Short** or **Both**. Both languages with both lengths creates four scripts. Each has a separate checking pass. A Telugu script also gets an English review translation.
4. If Codex needs authentication, choose **Sign in with ChatGPT**, complete sign-in in the browser, then **Check again** and retry the action. Desk membership and the Codex login are separate.
5. Open **Scripts** and inspect the claim verdicts, sources and conflicts. After editing use **Check facts again**. A successful rewrite replaces the selected draft. A failed rewrite preserves the previous text.

## Usage and availability

The owner's **AI Settings** page in the sidebar provides a permanent ChatGPT sign-in, connection status, and account sync. When the installed Codex app-server provides them, the page shows the connected email and plan. **Switch account** requires confirmation and signs out the local Codex credentials before reopening the official ChatGPT sign-in; it can affect other local tools using those credentials. Active Desk processing must finish before switching. After signing in, the page automatically checks the new connection. Your Desk membership login is separate.

The same page lets the owner save a default model and thinking level for new script requests and revisions in that browser and port. Each request can still override those defaults. These preferences do not change the model or reasoning on jobs that are already queued, automatic reviews or Telegram requests.

The Write script dialog has an **AI model** selector. GPT-6.3 Astra is the default; choose another visible Codex model for a specific request. The chosen model is saved with the request and used for all its formats, languages, fact checks and review translations. Model access is governed by the owner's ChatGPT plan. If a model is unavailable, choose another and retry. Telegram requests and automatic news assessments continue to use GPT-6.3 Astra by default.

After writing, use **Refine script** below the script to enter revision instructions (for example, make the hook stronger or use more conversational Telugu). Choose the script language if both versions exist, and the model. Enter sends the request; Shift+Enter adds a line. The current script stays visible until the revised version has passed a new source check. Use **Edit text** to edit manually, then save the changes and check facts again. The editor keeps the current language and format when revising; use Write again if you need a different language or format.

The prompt composer stays near the bottom of the left script column. On the owner's localhost Desk, the provisional draft preview displays incremental text when the installed Codex app-server supports an isolated ChatGPT streaming session. If streaming support is unavailable before generation starts, the Desk uses its original isolated Codex CLI path and previews the received draft during fact-checking. The saved script is only replaced after the new check succeeds; other team members see the saved result when ready.

Use the **Thinking** slider beside the model selector to select a reasoning effort supported by that model. Low remains the default. Higher levels can take longer and consume more ChatGPT allowance. Both writing and the separate fact check use the selected model and thinking level; Telegram and automatic assessments retain their existing defaults.

The local server uses the official Codex CLI and requires a ChatGPT session. It excludes provider keys from the child process and has no paid AI API fallback. It sends news excerpts and drafts to Codex. Work consumes your account allowance. Long scripts, translations, checks and reviews can all affect usage. There is no fixed scripts-per-day guarantee.

Keep the server running and the owner's local Desk open to process queued work, including team and Telegram requests. Jobs run one at a time. If interrupted, check the job status and retry failed work after restoring connectivity or allowance.

**Alerts → Automatic Codex reviews** is enabled by default. The visible News desk can review up to 12 priority stories every 10 minutes. Turn this off and save to use manual reviews only. Queued writing takes priority. Provisional scoring continues in Supabase when the owner is away.

## Read the scores

- **Importance** measures public consequences and relevance to viewers.
- **Trend** compares distinct publisher coverage in two consecutive windows. Copied headlines and known publisher aliases are discounted.
- **Viral potential** estimates how likely viewers are to share a story. The Desk has no live social engagement counts.
- **Breaking** counts distinct reports by when they reach the Desk, for stories under 6 hours old. A story needs the configured number of outlets, or the configured importance with 2+ outlets. A current Codex assessment must also indicate urgency and adequate support. Without a current assessment, the configured thresholds and safety keywords decide. Sports and entertainment need a current assessment. Labels expire.
- **Provisional rules** means the story lacks a current Codex review. New coverage can invalidate a previous assessment.

A headline assessment uses a sample of reports. The script check uses up to eight collected sources and can include excerpts when full articles are unavailable. A confirmed claim matches supplied reporting. Review sensitive claims, sparse evidence and conflicting figures with primary sources before publication. The system uses updated rules and prompts without retraining the underlying model.

## Tests

Run `npm.cmd --prefix web run lint` and `npm.cmd --prefix web run test:desk`. Add `-- --live` to the test command to exercise the current ChatGPT login with fictional data and consume some allowance. The database regression test in `supabase/tests/desk.sql` rolls its changes back. Run it with an idle queue.

## WhatsApp alerts

The WhatsApp page links a number by QR code (unofficial WhatsApp Web connection through `baileys`, pinned to an exact version; the linked number can be banned). Breaking and trending alerts, the digest, team activity and Script ready messages go to a personal number, a group, or both, while the desk server runs, whether or not Telegram is on. Replying 1, 2 or 3 to an alert shortlists it, writes a script or ignores it. The WhatsApp login is stored in `%USERPROFILE%\.ai-news-desk\whatsapp`, outside the project: never copy or share it. Code: `web/src/lib/desk/whatsapp.ts`, `web/src/app/api/whatsapp/route.ts`, `web/src/components/WhatsAppBox.tsx`.

## Background work

**AI Settings → Background work** lets the desk server write queued scripts and run automatic reviews without an open page. The server keeps a random token in `%USERPROFILE%\.ai-news-desk\worker.json` (online: `/data/desk`). Supabase stores only its hash. Turning it on at another desk stops the previous one. Automatic reviews pause during quiet hours.

## Railway

`web/Dockerfile`, `web/docker-start.sh` and `web/railway.json` run the whole desk on Railway. No repo is needed: deploy the `web` folder with the Railway CLI (`railway up`).

1. Create one service with a volume mounted at `/data`. It keeps the WhatsApp, ChatGPT and background-work logins between deployments.
2. Set the variables `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. The Telegram token is already in Supabase and isn't needed.
3. Generate the public domain, then redeploy, so owner controls accept that address. For a custom domain, also set `DESK_PUBLIC_HOST` to it.
4. Sign in as owner with a password, connect ChatGPT with the one-time code (AI Settings), turn on Background work, and scan the WhatsApp QR code.
5. Turn off WhatsApp and the desk on the PC. Keep one replica only.
