# GitHub → Vercel → Render (simple steps) 💜

## 1. GitHub repo

1. Go to https://github.com/new
2. Name: `nubinabi`
3. Choose **Private**
4. Create repository
5. Download **`nubinabi-github-upload-flat.zip`**
6. Extract it and upload the **contents** (not the folder itself)
7. Repo root must show: `vercel.json`, `Dockerfile`, `server.js`, `public/`, `package.json`
8. Commit

## 2. Render backend (the engine)

1. https://dashboard.render.com → **New + → Web Service**
2. Connect GitHub → choose `nubinabi`
3. Fill exactly:
   - Name: `nubinabi-backend`
   - Branch: `main`
   - Runtime: **Docker**
   - Dockerfile Path: `./Dockerfile`
   - Instance Type: **Free**
   - Health Check Path: `/health`
   - Root Directory: **blank** if files are at repo root
4. Environment Variables:
   - `APP_URL` = `https://nubinabi.vercel.app`
   - `TEAM_ACCESS_CODE` = `NB-121102`
5. Create Web Service → wait for green **Live**
6. Copy the Render URL

## 3. Vercel app (the door)

1. https://vercel.com/new → Import `nubinabi` repo
2. No Environment Variables needed — the backend URL is already in `public/config.js`
3. Deploy
4. Settings → Domains → Add `nubinabi.vercel.app`

## 4. Open

`https://nubinabi.vercel.app`
- Team code: `NB-121102`
- Owner: `NovieNabi` / `owner1234`
- Staff: `Staff1` / `1234`

No email setup. Owner alerts are in the 🔔 bell.
