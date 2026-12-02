# Phaser Colyseus Tag — ATO booth build

Booth copy of [phaser-colyseus-tag](https://github.com/mtliendo/phaser-colyseus-tag)
with **Auth0 login** (Google or email + password) and **Auth0 FGA** deciding
every tag. The host flips rules mid-round by writing FGA tuples. The starter's
own deploys are untouched.

- Client: https://phaser-colyseus-tag-booth.vercel.app (laptop → `/host`, phones scan the QR)
- Server: https://tag-booth-server-production.up.railway.app (`/health` shows the FGA mode + model id)

```
pnpm dev          # server :2567 + client :5173
```

## Auth0 FGA

Model: [`server/fga/model.fga`](server/fga/model.fga) (JSON in `server/fga/model.json`,
regenerate with `fga model transform --file server/fga/model.fga > server/fga/model.json`).

```
type user                      # user:<Auth0 sub from the JWT>
type room                      # room:<colyseus roomId>
  host, it                     # [user]
  tagging_on, no_tagbacks      # [user:*]  ← live rule tuples
  tagger = it and tagging_on
  can_change_rules = host
type player                    # player:<roomId>.<sub>
  room, owner, shielded [user:*], last_tagged [user]
  tagback_blocked = last_tagged and no_tagbacks from room
  can_tag = tagger from room but not (shielded or tagback_blocked)
```

How the server uses it ([`server/src/fga/`](server/src/fga), [`canTag()`](server/src/rules/canTag.ts)):

- **Check** `user:<tagger> can_tag player:<room>.<target>`, only when two players are
  within 2.5× tag radius. Movement never hits FGA. Results are cached per rule
  epoch, with a global 15 rps token bucket (trial limit is 20 rps). No ListObjects/ListUsers.
- **Writes**: host + default rule on room create, players batched on join,
  one transactional write per tag (move `it`, set `last_tagged`), one per rule
  flip or shield. All of a room's tuples are deleted when the room closes.
- **Host controls** on `/host`: Tagging on/off, No tag-backs, Speed boost, and a 🛡
  shield per player. Rule changes need `room#can_change_rules` (host only).
- **Modes** (shown on `/host` and `/health`): `auth0-fga` when `FGA_STORE_ID` +
  `FGA_CLIENT_ID` + `FGA_CLIENT_SECRET` are set; `openfga` for a local OpenFGA
  (`FGA_API_URL` + `FGA_STORE_ID`); otherwise `local`, which evaluates the same
  rules in memory so the booth still runs without a store.
- On boot the server reuses the store's latest model if it matches
  `model.json`, else writes a new model version. Pin `FGA_MODEL_ID` to skip that.

| Server env | Value |
| --- | --- |
| `FGA_API_URL` | `https://api.us1.fga.dev` (default) |
| `FGA_STORE_ID` | from dashboard.fga.dev |
| `FGA_CLIENT_ID` / `FGA_CLIENT_SECRET` | store client credential (Write + Read/Query + Write models) |
| `FGA_API_TOKEN_ISSUER` | `auth.fga.dev` (default; verified for US stores) |
| `FGA_API_AUDIENCE` | `https://api.us1.fga.dev/` (default) |
| `FGA_MODEL_ID` | optional pin |

## Booth sizing

`maxClients = 64` (about 60 phones + host). The map is 1920×1080 (2× the
starter each way) with extra obstacles. Every push to `main` redeploys Railway
and drops live rooms, so **freeze deploys during the booth**.

---

_Starter docs below. Booth differences: login is on (`AUTH_MODE=auth0`,
`VITE_AUTH_MODE=auth0`), the SPA is `Phaser Tag Booth (ATO)`
(`aV126ukiPuU4I27XsK0Sc2yl1WgfIR26`) on `demo-showcase.us.auth0.com` with Google +
Username-Password enabled and email passwordless off, and `VITE_AUTH0_CONNECTION`
is unset so Universal Login shows both options._

## What it is

- **Host screen** (`/host`, laptop): creates a room, shows a QR
  code for `/play?room=<id>`, a live player list, and Start. During the round it
  renders the full map, every player, who is *it*, and the countdown. At the end
  it shows results. Guest mode skips login; Auth0 mode requires it.
- **Player screen** (`/play?room=…`, phone): joins with an
  editable nickname (from the guest store or Auth0 profile), a portrait-friendly
  virtual joystick, and a simple view of *you* plus `"You're IT!"` and the timer.
  Page scroll/zoom are disabled.
- **Rules** (server-authoritative, 2-minute round):
  - one map, a handful of obstacles
  - one random player starts as *it*
  - touching another player passes *it*
  - ~1.5s tag-back immunity on both players
  - winner = **least total time spent as *it***
  - disconnects can reconnect; if *it* leaves, the room reassigns

Clients send input only. The server simulates a fixed tick and broadcasts
Colyseus schema state.

## Architecture

```mermaid
flowchart LR
  subgraph phones [Phones]
    P1[Player /play]
    P2[Player /play]
  end
  subgraph laptop [Laptop]
    H[Host /host]
  end
  subgraph vercel [Vercel]
    C[Vite static client]
  end
  subgraph railway [Railway]
    S[Colyseus + Express]
  end
  subgraph auth0 [Auth0]
    UL[Passwordless email OTP]
    API[API audience https://tag.phaser.game]
  end

  P1 --> C
  P2 --> C
  H --> C
  C -->|guest token or Auth0 login| UL
  C -->|create / joinById + token| S
  S -->|guest skip, else jose + JWKS| API
  S -->|schema state| C
```

| Piece | Path | Notes |
| --- | --- | --- |
| Client | `client/` | Vite MPA: `index.html`, `host.html`, `play.html` |
| Server | `server/` | Colyseus room `tag`, `/health`, CORS, WebSockets |
| Shared constants | `shared/` | map, default rules, message names |
| Phaser skills | `.cursor/skills/` | Official skills from `phaserjs/phaser` |
| Tag decisions | `server/src/rules/canTag.ts` | **Single hook** for later OpenFGA |
| Live rules | `TagRoomState.rules` | Patchable mid-game once `allowLiveRuleChanges` is on |

## Extension points (for the OpenFGA talk)

Two places are intentionally obvious:

1. **`canTag(tagger, target, room)`** in [`server/src/rules/canTag.ts`](server/src/rules/canTag.ts).
   Every tag in the sim loop goes through this function. Drop an OpenFGA
   `check()` here (and keep the local immunity / distance / `rules.allowTag`
   tests). Do not add extra tag permission branches in `TagRoom`.
2. **`state.rules`** on the synced room state ([`server/src/rooms/schema.ts`](server/src/rooms/schema.ts)).
   Host message `setRule` is already wired and **disabled** until
   `rules.allowLiveRuleChanges === true`. The later agent can flip that flag
   from a host control and authorize each key with OpenFGA.

## Local development

Requires Node 22+ and [pnpm](https://pnpm.io) 10.

```bash
corepack enable
pnpm install
cp client/.env.example client/.env
cp server/.env.example server/.env
# fill Auth0 + Colyseus values (see below)
pnpm dev
```

One command runs **both** packages (`@tag/server` on `:2567`, `@tag/client` on
`:5173`).

```bash
AUTH_MODE=guest pnpm sim
# against the deployed Railway server:
AUTH_MODE=guest COLYSEUS_URL=https://phaser-colyseus-tag.up.railway.app pnpm sim
```

See [Guest mode](#guest-mode) for the no-login path used on deployed previews.

## Guest mode

Flight / preview testing can skip Auth0 without deleting any of the SPA or
JWKS code. Flip two env flags:

| Side | Variable | Guest value | Auth0 value |
| --- | --- | --- | --- |
| Client (Vite / Vercel) | `VITE_AUTH_MODE` | `guest` | unset or `auth0` |
| Server (Node / Railway) | `AUTH_MODE` | `guest` | unset or `auth0` |

**When guest mode is on**

- `/` CTAs go straight to `/host` and `/play`. Login buttons are hidden.
- `/host` and `/play` never redirect to Auth0. Players type a nickname
  (max 16 chars). A random guest id + nickname is stored in `localStorage`
  (`tag:guest-session`) so reloads reconnect to the same slot.
- The client joins with a `guest:<id>:<nickname>` token (and also sends
  `nickname` / `guestId` on the join options).
- The server **skips JWKS**. It accepts `guest:<id>:<nickname>`, the same
  `dev:<id>:<nickname>` tokens used by `pnpm sim`, or options with only a
  nickname. Production **does not** accept `dev:` tokens unless `AUTH_MODE=guest`.
- Auth0 SPA SDK + `jose` verification stay in the repo for the switch-back.

**Switch back to Auth0**

1. Set `VITE_AUTH_MODE=auth0` (or remove it) on Vercel Preview + Production
   and redeploy the client.
2. Set `AUTH_MODE=auth0` (or remove it) on Railway and redeploy the server.
3. Keep `ALLOW_DEV_TOKENS` off in production. `dev:` tokens then work only
   locally (`ALLOW_DEV_TOKENS=true` and `NODE_ENV` not `production`).

Local Vite still has a **Dev guest** button and `?devName=Alice` /
`?guestName=Alice` for Playwright when you want a named session.

## Environment variables

### Client (`client/.env`, also Vercel)

| Name | Purpose |
| --- | --- |
| `VITE_AUTH0_DOMAIN` | Tenant host, no `https://` |
| `VITE_AUTH0_CLIENT_ID` | SPA application client id |
| `VITE_AUTH0_AUDIENCE` | API identifier (`https://tag.phaser.game`) |
| `VITE_AUTH0_CONNECTION` | Passwordless connection name (`email`) |
| `VITE_AUTH_MODE` | `guest` skips login UI. Unset / `auth0` keeps Auth0. |
| `VITE_COLYSEUS_URL` | Game server (`http://localhost:2567` locally) |

### Server (`server/.env`, also Railway)

| Name | Purpose |
| --- | --- |
| `PORT` | Listen port (Railway sets this) |
| `AUTH0_DOMAIN` | Same tenant host as the client |
| `AUTH0_AUDIENCE` | Same API identifier |
| `AUTH_MODE` | `guest` accepts guest joins and skips JWKS. Unset / `auth0` is strict. |
| `CORS_ORIGIN` | Comma-separated browser origins. `*.vercel.app` allowed |
| `ALLOW_DEV_TOKENS` | `true` only on local / CI. Production ignores `dev:` unless `AUTH_MODE=guest`. |
| `NODE_ENV` | `production` disables the `dev:` token path unless guest mode is on |

## Auth0 setup

### Auth0 Dashboard (recommended)

1. **Applications → Applications → + Create Application** → name it `Phaser Tag Booth (ATO)`, select **Single Page Web Applications**, click **Create**.
2. On the **Settings** tab, add `http://localhost:5173`, `https://<your-app>.vercel.app`, and `https://<your-app>-*.vercel.app` to **Allowed Callback URLs**, **Allowed Logout URLs**, **Allowed Web Origins**, and **Allowed Origins (CORS)**, then save.
3. On the **Connections** tab, enable **Username-Password-Authentication** and **google-oauth2** (leave email passwordless off).
4. **Applications → APIs → + Create API** → name `Phaser Colyseus Tag API`, Identifier `https://tag.phaser.game`, Signing Algorithm `RS256`, and enable **Allow Offline Access**.

### Auth0 CLI alternative

This starter already has a tenant app + API on Focus Otter's Auth0 tenant.
Recreate them on a new tenant like this (Auth0 CLI, **not** the Auth0 MCP):

```bash
# Install: https://github.com/auth0/auth0-cli#installation
# Sandbox / agent login (keep this copy step):
export AUTH0_CLI_AUTH_MODE=env
export AUTH0_DOMAIN="$AUTH0_CLI_DOMAIN"
export AUTH0_CLIENT_ID="$AUTH0_CLI_CLIENT_ID"
export AUTH0_CLIENT_SECRET="$AUTH0_CLI_CLIENT_SECRET"

auth0 apps create --name "Phaser Colyseus Tag" --type spa --auth-method None \
  --callbacks "http://localhost:5173,https://<vercel-app>.vercel.app" \
  --logout-urls "http://localhost:5173,https://<vercel-app>.vercel.app" \
  --origins "http://localhost:5173,https://<vercel-app>.vercel.app" \
  --web-origins "http://localhost:5173,https://<vercel-app>.vercel.app"

auth0 apis create --name "Phaser Colyseus Tag API" \
  --identifier "https://tag.phaser.game" --offline-access

# SMS passwordless needs a phone provider (Twilio). This tenant had none, so
# the starter uses email passwordless instead:
auth0 connections create --data '{"name":"email","strategy":"email"}'
auth0 connections enabled-clients update <email-connection-id> \
  --data '[{"client_id":"<spa-client-id>","status":true}]'
auth0 api patch prompts --data '{"identifier_first":true}'
```

Add every Vercel preview + production origin to **Allowed Callback URLs**,
**Allowed Logout URLs**, and **Allowed Web Origins**. The client always uses
`redirect_uri = window.location.origin` and restores `appState.returnTo`.

The game client is `@auth0/auth0-spa-js`. It requests an access token for
`https://tag.phaser.game` and passes it as `{ token }` to
`client.create` / `client.joinById`. The server verifies that JWT with
`jose` against the tenant JWKS (`iss` + `aud`). Unauthenticated joins are
rejected.

**Passwordless status:** SMS could not be enabled — Auth0 returned
`No phone provider configured for the tenant`. Email passwordless is enabled
for the SPA. This tenant also has **no email provider** (SendGrid / SES / …),
so OTP emails will not actually send until one is configured in
Branding → Email Provider. Local play uses the `dev:` token path.

Current tenant resources (ids are public):

| Resource | Name | Id |
| --- | --- | --- |
| Tenant | Focus Otter Auth0 tenant | set `AUTH0_DOMAIN` / `VITE_AUTH0_DOMAIN` |
| SPA | Phaser Colyseus Tag | `oGqXJ1wuK8dWqH67rhCPMWfPaafJKDvW` |
| API | Phaser Colyseus Tag API | audience `https://tag.phaser.game` |
| Connection | `email` (passwordless) | `con_0WvjaM39JQMbgb0I` |

## Deploy

### Client → Vercel (Git-linked)

The Vercel project is created with the MCP `create_git_project` helper, root
directory `client/`, so every PR gets a preview.

Required project env vars (Production + Preview):

- `VITE_AUTH0_DOMAIN`
- `VITE_AUTH0_CLIENT_ID`
- `VITE_AUTH0_AUDIENCE`
- `VITE_AUTH0_CONNECTION=email`
- `VITE_AUTH_MODE=guest` — flight / preview no-login (set `auth0` to restore login)
- `VITE_COLYSEUS_URL` — the Railway public URL (`https://….up.railway.app`)

Then add the preview/prod origins on the Auth0 SPA.

### Server → Railway (Hobby)

This repo is ready for `railway up` from the repository root. The Dockerfile
is `server/Dockerfile`; `railway.toml` / `server/railway.json` set the
`/health` check.

```bash
# One-time, from a machine with Railway credentials:
npm i -g @railway/cli
railway login
railway init          # or railway link
railway variables set AUTH0_DOMAIN=<tenant>.auth0.com
railway variables set AUTH0_AUDIENCE=https://tag.phaser.game
railway variables set AUTH_MODE=guest
railway variables set CORS_ORIGIN=https://<vercel-app>.vercel.app,https://*.vercel.app
railway variables set NODE_ENV=production
railway up
```

Copy the resulting public HTTPS URL into Vercel as `VITE_COLYSEUS_URL`.
WebSockets work on Railway without extra config. Colyseus 0.18 matchmake
already sends CORS (`Access-Control-Allow-Origin` reflects the request
origin). Restrict it later via `matchMaker.controller.getCorsHeaders` if
you need an allowlist.

If `RAILWAY_TOKEN` is present in CI, the same `railway up` flow can run
non-interactively (`railway login` is skipped; `RAILWAY_TOKEN` is enough).

## How to fork / extend

1. Fork the repo. Keep the `client/` + `server/` + `shared/` split.
2. Point Auth0 callbacks at your own SPA (or clone this one).
3. Put authorization in **`canTag()`** — not in the Phaser scenes, not in extra
   room `if` branches.
4. Host rule UI should write `state.rules` (enable `allowLiveRuleChanges` first).
5. Do not add Neon, Sentry, or analytics in this spike; keep it a thin starter.
6. Art: Kenney CC0 only. Record new packs in `CREDITS.md`.

## Scripts

| Command | What |
| --- | --- |
| `pnpm dev` | Client + server together |
| `pnpm --filter @tag/client build` | Vite production build |
| `pnpm sim` | Headless 3-player tag + timer check (server must be up; uses guest tokens when `AUTH_MODE=guest`) |

No automated unit test suite — this is a spike. `pnpm sim` is the verification.
