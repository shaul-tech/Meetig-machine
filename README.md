# Meeting Machine

Standalone, multi-tenant post-meeting follow-up bot. **Its own auth, its own deploy** —
not coupled to any agent. Each teammate connects their own Google account; the bot
drafts client follow-ups with proposed slots, blocks holds, and releases them on booking.

## Flow
1. Meeting ends → Monday notetaker `POST /api/notetaker` (or DM the Slack bot an item ID).
2. Routes to the meeting's **owner** (the internal attendee) and uses *their* Google tokens.
3. Drafts summary + proposes morning slots from their calendar, DMs them on Slack.
4. They edit / `approve` / `cancel` in-thread. `approve` → saves a **Gmail draft** + blocks the holds.
5. A 2-hourly poll releases the other holds once a client books one.

## Auth
- **Per-user Google** (Calendar + Gmail) via this service's own OAuth app (publish **Internal**
  to the Workspace so anyone `@your-domain` can self-connect). Tokens stored in Firestore.
- **Monday**: one org service token (`MONDAY_API_TOKEN`) reads the notetaker board.
- **Slack**: one workspace bot.

Onboard a teammate: send them `<service-url>/connect` and make sure the Slack bot is in the workspace.

## Env vars
| var | purpose |
|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | this service's own Google OAuth app |
| `PUBLIC_URL` | service base URL (for the OAuth redirect + connect link) |
| `GEMINI_API_KEY` | drafting / extraction |
| `MONDAY_API_TOKEN` | org token to read notetaker items |
| `SLACK_BOT_TOKEN` / `SLACK_SIGNING_SECRET` | Slack bot |
| `RELEASE_SECRET` | guards `POST /api/release` |
| `INTERNAL_DOMAIN` | default `@moveoboost.com` |
| `TIMEZONE` | default `Asia/Jerusalem` |
| `FIRESTORE_COLLECTION` | default `meeting_machine_users` |

## Endpoints
- `GET /connect` → Google consent  ·  `GET /oauth/callback`
- `POST /api/notetaker` → trigger (accepts `{itemId}`, transcript fields, or raw text)
- `POST /slack/events` → Slack
- `POST /api/release` (`x-secret`) → manual release poll
