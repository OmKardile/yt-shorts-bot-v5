# Deploying to Render

This is a separate guide from `README.md` on purpose — everything below is
about hosting the **dashboard** on Render, not about how the pipeline itself
works (see the README for that).

---

## Can this stay fully free? Yes, with two setup steps

Short answer: **both real limitations below have a genuine zero-cost fix,
and both are already built into this repo** — you just need to turn them
on. Neither is a workaround that half-works; I verified the facts behind
each one before building it, rather than assuming Render's free tier
behaves the way older guides describe.

This app was built as a local automation tool: long-running ffmpeg renders,
yt-dlp downloads, and local file caching (clip history, music cache, series
numbering). Render's **free** web service tier has two real limitations
that directly affect that:

1. **No persistent disk on the free plan**, and — this is the part worth
   knowing precisely — Render's *own* free alternatives don't cover the
   gap either: free "Key Value" instances are explicitly wiped on every
   restart, and free Postgres databases auto-delete after 30 days
   regardless of activity. So the fix isn't "use Render's other free
   tier" — it's external. **Step 5 below (GitHub state sync) solves this
   at zero cost**, using the GitHub repo you're already deploying from.

2. **Free instances spin down after 15 minutes with no incoming HTTP
   traffic**, and take 30-60s to cold-start on the next request. Render's
   spin-down is based on HTTP traffic to the service, not on whether a
   background process is still working inside it — so a render in
   progress can get killed if nothing pings the service for 15 minutes.
   **Step 6 below (a free external keep-alive ping) solves this at zero
   cost.**

3. **This becomes a public URL with real consequences if left open.** A
   `*.onrender.com` URL is guessable/scannable. Anyone who finds it can
   trigger pipeline runs — burning your Gemini/Groq/ElevenLabs/Deepgram
   quota, and uploading videos to your actual YouTube channel. **Set
   `DASHBOARD_PASSWORD`** (Step 3) — the dashboard server warns loudly on
   startup if it detects a cloud environment (`PORT` env var set) without
   one, but it will still run unprotected if you ignore that warning. This
   one has no "free tier" angle either way — it costs nothing to fix
   regardless of plan.

**The one honest gap:** the keep-alive ping (Step 6) stops Render's
*idle-based* spin-down, but Render can still restart an instance for its
own platform maintenance at unpredictable times — a real, if rare,
possibility on any tier including paid. Step 5 means a maintenance restart
no longer loses your series numbering or dedup history, so even that
residual risk becomes a minor inconvenience (one run's progress, worst
case), not data loss.

---

## What's already set up :

- **`Dockerfile`** — Render's native Node buildpack doesn't include Python,
  and yt-dlp needs it. This Dockerfile installs Python + yt-dlp alongside
  Node. It deliberately does *not* install a system `ffmpeg` — the
  `ffmpeg-static` npm package (already a dependency) downloads its own
  bundled binary during `npm install`, and the code already points yt-dlp at
  that exact binary via `--ffmpeg-location`.
- **`render.yaml`** — a blueprint listing every environment variable the app
  needs. Secrets are marked `sync: false`, meaning Render will prompt you to
  fill them in rather than storing real values in this committed file.
- **`.env.example`** — the same list, for reference/local use. Safe to
  commit; contains no real values.
- **`.gitignore`** — makes sure your real `.env` (and local caches/output)
  never get committed in the first place.
- **`dashboard/server.js`** — reads Render's `PORT` env var automatically,
  supports an optional `DASHBOARD_PASSWORD` gate (HTTP Basic Auth — any
  username, the password is what's checked), and exposes an unauthenticated
  `/healthz` endpoint for both Render's own health checks and the keep-alive
  ping in Step 6. All with zero effect on local use if left unconfigured.
- **`src/githubStateSync.js`** — the Step 5 persistence mechanism, opt-in,
  no-op unless configured.

---

## Step 1 — Get your YouTube refresh token locally

The upload step needs `YOUTUBE_REFRESH_TOKEN`, and generating one requires
an interactive browser login — that can't happen on a headless Render
server. Do this on your own machine first, once:

```bash
npm run auth
```

Follow the printed link, log in, and copy the resulting
`YOUTUBE_REFRESH_TOKEN=...` line. You'll paste it into Render in Step 3.

One thing worth doing while you're at it: if your Google Cloud OAuth app is
still in "Testing" publishing status, this refresh token will expire after
7 days no matter where it's used (see the README's troubleshooting section
for why, and how to publish the app to stop that). On a server you're not
watching daily, that's more annoying to notice than it is locally.

---

## Step 2 — Push to GitHub

Render deploys from a Git repo. If you haven't already:

```bash
git init
git add .
git commit -m "Initial commit"
```

Double-check `.env` is NOT in that commit — `git status` should not list it
(the `.gitignore` added here already excludes it). Then push to a GitHub
repo (public or private both work with Render).

If you want Step 5's state persistence, also generate a GitHub Personal
Access Token now while you're in GitHub's settings (Settings → Developer
settings → Fine-grained tokens → Generate new token), scoped to just this
repo, with **Contents: Read and write** permission. You'll use it in Step 3.

---

## Step 3 — Create the Render service

**Option A — using the blueprint (recommended, faster):**
1. In Render's dashboard: **New → Blueprint**
2. Connect the GitHub repo you just pushed
3. Render detects `render.yaml` and lists every env var it needs
4. Fill in each secret value (your real API keys, plus the
   `YOUTUBE_REFRESH_TOKEN` from Step 1)
5. Set **`DASHBOARD_PASSWORD`** to something only you know
6. Optional (Step 5 persistence): set `GITHUB_STATE_REPO` to
   `yourname/your-repo-name` and `GITHUB_STATE_TOKEN` to the token from
   Step 2. Leave `GITHUB_STATE_BRANCH` on its default.
7. Click **Apply**

**Option B — manual setup:**
1. **New → Web Service**, connect the repo
2. Runtime: **Docker** (it should auto-detect the `Dockerfile`)
3. Plan: **Free** (or paid, if you want to sidestep the limitations above entirely)
4. Add every environment variable from `.env.example` under the
   **Environment** tab, with your real values
5. Set **`DASHBOARD_PASSWORD`**, and optionally `GITHUB_STATE_REPO` /
   `GITHUB_STATE_TOKEN` for Step 5
6. Click **Create Web Service**

Either way, first build takes a few minutes (installing yt-dlp + npm
packages + downloading the ffmpeg-static binary). Subsequent deploys are
faster due to Docker layer caching.

---

## Step 4 — Verify it worked

1. Open the Render-assigned URL (`https://your-service-name.onrender.com`)
2. Your browser will prompt for a username/password — any username, the
   password you set in `DASHBOARD_PASSWORD`
3. You should see the same dashboard you tested locally, with dropdowns
   populated from your config
4. Check Render's **Logs** tab — you should see:
   ```
   🖥️   Dashboard running at http://localhost:10000
   ```
   (or whatever port Render assigned — no warning about a missing
   `DASHBOARD_PASSWORD` should appear if you set one)
5. Try a small test run before trusting it with something you care about

---

## Step 5 — Persist state across restarts (free, ~5 minutes)

If you set `GITHUB_STATE_REPO` / `GITHUB_STATE_TOKEN` in Step 3, this is
already active — nothing further to do. Here's what it's doing and why it's
safe to trust:

`src/githubStateSync.js` syncs three small state files —
`assets/series.json`, `clip-history.json`, `creator-history.json` — to and
from your GitHub repo instead of relying on local disk. **Why your GitHub
repo specifically, instead of a database:** you're already deploying from
it, so this needs no new account and no new API to learn. It fits this
app's shape well too — only one pipeline run ever happens at a time
(enforced by `dashboard/server.js`), so there's no concurrent-write race,
which is normally the risky part of using git as a datastore.

**The one setup detail that actually matters:** `GITHUB_STATE_BRANCH`
defaults to `bot-state` and must stay a *different* branch than the one
Render auto-deploys from. Pushing state to your `main` branch would
trigger a fresh Render deploy after every single pipeline run, burning
build minutes and potentially killing whatever's running at that exact
moment. The `bot-state` branch is created automatically on first push — no
manual git step needed. Just don't point Render's auto-deploy at it.

**What actually happens:** at the start of each run, `pipeline.js` pulls
the latest state from `bot-state` before reading `series.json` or the clip
history; at the end (success *or* failure — wrapped in a `finally`, so a
crash partway through still saves whatever progress happened before it),
it pushes the updated files back.

**Testing note, in the interest of being direct about it:** this module's
request logic was verified thoroughly against a mocked GitHub API —
correct branch auto-creation, correct handling of both new and existing
files, correct SHA inclusion on updates, correct per-file error isolation
— but not against a real GitHub repo/token, since no live credentials were
available while building it. Everything else in this project was verified
end-to-end with real execution; this one piece wasn't, so give it a real
test run yourself before trusting it with a repo you care about — cheap to
check: run once, look for a `bot-state` branch appearing in your repo with
the three JSON files in it.

---

## Step 6 — Prevent spin-down (free, ~2 minutes)

[cron-job.org](https://cron-job.org) is a genuinely free (verified — no
card, no execution limits, running since 2012) scheduled-ping service.
It's a better fit for this than a GitHub Actions cron workflow: Actions
minutes are only unlimited on *public* repos — on a private repo, pinging
every 5-10 minutes would burn through the 2,000 free monthly minutes
faster than you'd expect, since each run bills a minimum of 1 minute
regardless of how short the actual ping is.

1. Create a free account at cron-job.org
2. **Create cronjob** →
   - URL: `https://your-service-name.onrender.com/healthz`
   - Schedule: every **10 minutes** (safely under Render's 15-minute idle
     threshold)
3. Save. That's it — `/healthz` (deliberately not behind
   `DASHBOARD_PASSWORD`, so cron-job.org doesn't need credentials) responds
   in milliseconds with `{"status":"ok"}`.

This uses close to your full 750 free monthly instance-hours keeping one
service alive 24/7 — expected and fine for a single service, but leaves no
spare hours that month if you spin up a second always-on free service in
the same Render account.

---

## Updating the deployed app later

Push to the branch Render is watching (usually `main`) and it redeploys
automatically — this is unaffected by Step 5's state sync, which lives on
the separate `bot-state` branch and won't trigger a redeploy.
