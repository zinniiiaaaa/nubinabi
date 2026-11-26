# NubiNabi — simple cloud clicker app 💜🩷

One app for **Novie (owner)** and **staff**. Everyone opens the same link, enters the team code, then logs in with their own account. All data is shared and syncs live — no email setup needed.

## Logins

| Role | Username | Password |
|---|---|---|
| Owner | `NovieNabi` | `owner1234` |
| Staff | `Staff1` … `Staff10` | `1234` |

**Team code:** `NB-121102`

## What each role does

**Novie / owner**
- See remaining stock in every place (read-only)
- See all sales, Cash vs GCash, and GCash proof pictures
- Balance cash on hand and GCash received
- Edit staff accounts, schedule, places, prices and catalog
- Owner-only 🔔 bell for live alerts

**Staff**
- Sell in POS, record Cash/GCash, upload payment proof
- Update stock only at the place they are clocked in
- Clock in with their real name + place
- See their own sales and attendance

## Cloud sync

One shared backend stores everything in `data/store.json`. Every device using the Vercel link reads and writes to that same server. Live updates push to all open browsers, with 5-second fallback polling.

## Deploy in 2 parts

### Part 1 — Backend on Render (free)

Render Dashboard → **New + → Web Service** → connect GitHub repo `nubinabi`.

| Box | Value |
|---|---|
| Name | `nubinabi-backend` |
| Branch | `main` |
| Runtime | Docker |
| Dockerfile Path | `./Dockerfile` |
| Instance Type | Free |
| Health Check Path | `/health` |
| Root Directory | **blank** if files are at repo root |

Environment Variables:
```text
APP_URL = https://nubinabi.vercel.app
TEAM_ACCESS_CODE = NB-121102
```

Wait for green **Live**, then copy the URL, e.g. `https://nubinabi-backend.onrender.com`.

### Part 2 — Frontend on Vercel (free)

Import the same GitHub repo. **No Environment Variables needed.**

The backend URL is already inside `public/config.js` as `https://nubinabi-backend.onrender.com`. If your Render URL is different, change that one line. Add domain `nubinabi.vercel.app` under **Settings → Domains**, then deploy.

## Files

- `server.js` — shared data, permissions, live sync, owner bell notifications
- `public/` — pastel app with your Nubi Nabi logo
- `public/config.js` — connects Vercel app to the backend
- `Dockerfile`, `render.yaml` — Render backend
- `data/store.json` — created automatically; `data/uploads/` — payment proofs

No Gmail, SMTP or email passwords are needed.
