# YouTube Shorts Bot v5

Automated YouTube Shorts pipeline: AI script generation → TTS voiceover → footage (stock or gameplay) → burned-in captions → upload. Includes an optional multi-clip **Gameplay Montage & Music Intelligence Engine** and a standalone **auto-clipper** for your own stream recordings.

This README covers every feature with copy-pasteable example commands. Nothing here is theoretical — every command maps to code that exists in this repo.

---

## 1. Setup

```bash
npm install
```

Fill in `.env` (copy from the template already in the repo — most keys are pre-filled, but check these):

| Key | Needed for |
|---|---|
| `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY` | Script generation (tried in order, `AI_PROVIDER=auto`) |
| `TYPECAST_API_KEY` / `ELEVENLABS_API_KEY` / `DEEPGRAM_API_KEY` | Voiceover cascade (falls through to free edge-tts/gTTS if all fail) |
| `TWITCH_CLIENT_ID` / `TWITCH_CLIENT_SECRET` | Gameplay clip fetching — see below for how to get these |
| `PEXELS_API_KEY` / `PIXABAY_API_KEY` / `COVERR_API_KEY` | Stock footage (non-gameplay mode) |
| `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET` / `YOUTUBE_REFRESH_TOKEN` | Upload |
| `JAMENDO_CLIENT_ID` | **New** — royalty-free music for montage mode (free, instant signup at [devportal.jamendo.com](https://devportal.jamendo.com)) |

**yt-dlp** (used as a gameplay-footage fallback) must be installed separately: `pip install yt-dlp`. Not required for the pipeline to run, but gameplay mode is much more reliable with it.

### Getting Twitch credentials
1. Go to `dev.twitch.tv` → Developer Console → Register Application
2. Name: anything unique. OAuth Redirect URL: `https://localhost` (never actually used, Twitch just requires HTTPS here)
3. Category: Application Integration. Client Type: Confidential
4. Copy the Client ID, then click "New Secret" for the Client Secret

---

## 2. Quick start

```bash
# First validate your account, will return YOUTUBE_REFRESH_TOKEN for uploading videos
npm run auth
```

```bash
# Simplest possible run — everything (mode, series, game, category) is randomly picked
node pipeline.js
```

```bash
# A specific topic, stock footage, no gameplay
node pipeline.js --mode savage --lang hi "why is coffee so expensive right now"
```

```bash
# Gameplay mode with a specific game
node pipeline.js --game "Minecraft"
```

---

## 3. Full CLI reference (`pipeline.js`)

| Flag | Example | What it does |
|---|---|---|
| `--mode` | `--mode funny` | Content tone. Omit → random from all modes. |
| `--lang` | `--lang hi` | Output language. Default: see `DEFAULT_LANGUAGE`. |
| `--series` | `--series "Gaming Facts"` | Recurring series name, auto-increments "Part N". Omit → random from a built-in idea pool. |
| `--game` | `--game "GTA 5"` or `--game "GTA 5,Valorant"` | Fetches real gameplay footage instead of stock clips. Omit → weighted-random pick from `config/gameplay-config.json` (only when no explicit topic is also given — see `--no-game`). |
| `--category` | `--category funny` | Biases which *kind* of gameplay moment gets fetched (Funny, Epic, Clutch, Horror, etc.). Only relevant with `--game`. Omit → weighted random. |
| `--no-game` | `--no-game "topic"` | Forces stock footage even on a blank run — opts out of the random-game behavior. |
| `--montage` | `--game "Minecraft" --montage` | Multi-clip montage instead of one clip per script slot. **Requires `--game`.** Off by default. |
| `--montage-style` | `--montage-style "Hyper Edit"` | Pick a specific montage style. Omit → random. |
| `--montage-preset` | `--montage-preset gaming-shorts` | Named shortcut from `config/montage.json`, overrides `--montage-style`. |
| *(free text)* | `"some topic"` | Explicit topic — anything not matching a flag. Suppresses random trending-topic lookup. |
| `--list-modes` | | Prints all available content modes. |
| `--list-languages` | | Prints all available languages. |
| `--list-series` | | Prints your active series and their current part numbers. |
| `--list-montage-styles` | | Prints all montage styles + presets from config. |

---

## 4. Example commands by use case

### Basic / trending content (no gameplay)
```bash
# Fully automatic — picks a trending topic, random mode, random series
node pipeline.js --no-game

# Specific mode + language, auto trending topic
node pipeline.js --mode breaking --lang en

# Explicit topic, specific mode
node pipeline.js --mode commentary --lang hi "new iPhone launch reactions"
```

### Series content
```bash
# Continues (or starts) a named series, auto-incrementing part numbers
node pipeline.js --mode commentary --series "Gaming Facts" --game "BGMI"

# Check what series exist and what part they're on
node pipeline.js --list-series
```

### Gameplay — single clip (default gameplay behavior)
```bash
# Specific game
node pipeline.js --game "Minecraft"

# Multiple games — footage pulled from either
node pipeline.js --game "Valorant,Counter-Strike 2"

# Specific game + content mood
node pipeline.js --game "Phasmophobia" --category horror

# Fully random game (blank run with no topic defaults into gameplay mode)
node pipeline.js
```

### Gameplay — montage mode (multiple clips, transitions, music)
```bash
# Basic montage, random style
node pipeline.js --game "Minecraft" --montage

# Specific style
node pipeline.js --game "GTA 5" --montage --montage-style "Hyper Edit"

# Named preset (see config/montage.json → presets)
node pipeline.js --game "Fortnite" --montage --montage-preset gaming-shorts

# Montage + specific category — only "Clutch" moments get scored/selected
node pipeline.js --game "Valorant" --montage --category clutch --montage-style Competitive

# See what montage styles exist before picking one
node pipeline.js --list-montage-styles
```

### Explicit topic (never triggers random gameplay)
```bash
# A topic you typed always takes priority — no random game gets forced onto it
node pipeline.js --mode serious "why the stock market dropped today"

# Same, but you ALSO want gameplay b-roll for a specific game — just add --game explicitly
node pipeline.js --mode serious --game "Minecraft" "why the stock market dropped today"
```

### Opting out of randomness
```bash
# Force stock footage on a blank run (no topic, no game)
node pipeline.js --no-game

# Pin down everything explicitly — nothing is randomized
node pipeline.js --mode funny --lang en --series "Meme Machine" --game "Among Us" --category funny
```

---

## 5. Auto-clipper for your own recordings (`autoClip.js`)

Separate from the AI-script pipeline — this takes a long raw recording (e.g. a full stream VOD) and auto-generates vertical Shorts from it using audio-loudness peak detection.

```bash
# Basic — 5 clips, 35s each, center-cropped
node autoClip.js "C:\recordings\stream1.mp4"

# More clips, shorter, letterboxed instead of cropped
node autoClip.js "C:\recordings\stream1.mp4" --clips 8 --duration 25 --mode blur

# Custom output folder
node autoClip.js "C:\recordings\stream1.mp4" --out assets/output/bgmi_stream
```

| Flag | Default | Meaning |
|---|---|---|
| `--clips` | 5 | How many shorts to generate |
| `--duration` | 35 | Seconds per clip |
| `--mode` | crop | `crop` (fills frame) or `blur` (letterboxed, keeps full frame visible) |
| `--out` | `assets/output` | Output directory |

**Honest limitation:** highlight detection is pure audio loudness — it doesn't understand game context. A scream, an explosion, and mic clipping all register the same way.

---

## 6. Config files (edit these, not the code)

| File | Controls |
|---|---|
| `config/gameplay-config.json` | Game pool + weights, content categories + weights, keyword→category mapping, candidate pool size, clip duration bounds, history limit |
| `config/keywords.json` | Entertainment-score keyword dictionaries (Epic/Funny/Competitive/Racing/Horror) |
| `config/scoring-weights.json` | Entertainment Scoring Engine factor weights, decay rates, dedup threshold |
| `config/montage.json` | Montage styles (clip duration/count, transitions, effects, cut frequency) + named presets |
| `config/music.json` | Music moods, cooldown days, fallback search chain, mood-detection keywords, audio mixing levels |

All of these are plain JSON — add a game, retune a weight, add a keyword, all without touching a `.js` file. Keys starting with `_` (like `_comment`) are documentation and are safely ignored by the code.

---

## 7. What's real vs. heuristic — read this before trusting the numbers

This project does a lot of "scoring" and "detection." Being specific about what's genuinely measured vs. approximated:

**Genuinely real signal analysis** (verified with synthetic test signals during development):
- Audio energy (RMS loudness, silence %, dynamic range) — real PCM analysis via ffmpeg
- Motion score — real frame-difference analysis on downsampled frames
- Beat detection — real onset-detection + interval-histogram BPM estimation (confirmed exact-BPM match on a synthetic 120 BPM test track). It's a simple energy-onset detector, not a state-of-the-art beat tracker — it does noticeably worse on soft-attack genres (ambient, lofi) than on percussive ones (electronic, gaming). Falls back to evenly-spaced cuts when confidence is low.
- Duplicate clip detection — real Jaccard title-similarity comparison

**Honest heuristics, not ML** (clearly labeled in code comments):
- Category classification (Funny/Epic/Horror/etc.) — keyword matching against title text, not content understanding
- Mood estimation — keyword matching + content-mode fallback, not sentiment analysis
- "Visual variety" between clips — proxied by creator + category + title-keyword overlap, not actual visual/scene similarity (no vision model)
- "Cut after explosions/kills" — proxied by motion-intensity peaks, not semantic event detection
- Dynamic clip trimming avoiding "intros/loading screens" — proxied by skipping the first/last ~8% of a clip, not scene detection

**Documented as not implemented (extension points only):**
- Pixabay music provider — Pixabay has no public music API (verified against their docs); the provider file exists with the correct interface but is a no-op stub. Jamendo is the real primary provider.
- AI vision analysis, OCR, object detection, ML-based ranking — explicitly out of scope per the spec, but `entertainmentScore.js` has a `registerScoringFactor()` extension point and `montageBuilder.js`'s effect/transition system is config-driven specifically so these can be added later without rewriting existing code.
- A few configured effects (Camera Shake, Glow) are in `config/montage.json` with `implemented: false` — listed as intentional roadmap items, not silently ignored.

---

## in short, its stupid

---

## 8. Architecture

```
pipeline.js
├── generateScript.js       → AI script (Gemini → Groq → OpenRouter cascade)
├── generateVoiceover.js    → TTS (Typecast → ElevenLabs → Deepgram → edge-tts → gTTS)
├── captions.js             → burned-in captions (compulsory on every video)
│
├── [single-clip mode, default]
│   ├── fetchFootage.js     → stock clips (Pexels/Pixabay/Coverr/NASA)
│   ├── fetchGameplay.js    → gameplay clips (manual → Twitch → yt-dlp)
│   └── createVideo.js      → assembly + captions
│
└── [--montage mode]
    └── runMontagePipeline.js
        ├── fetchGameplay.js       → candidate pool (100 YouTube / ~100 Twitch)
        ├── audioAnalysis.js       → real energy analysis on downloaded candidates
        ├── motionAnalysis.js      → real motion analysis on downloaded candidates
        ├── entertainmentScore.js  → final ranking (8 weighted factors)
        ├── musicEngine.js         → mood detection → Jamendo/local search → cache
        │   ├── musicProviders/jamendo.js
        │   ├── musicProviders/localFolder.js
        │   └── musicProviders/pixabay.js  (documented stub)
        ├── beatDetection.js       → BPM estimate for cut sync (used by montageBuilder)
        └── montageBuilder.js      → timeline, trimming, xfade transitions, effects,
                                      overlays, ducking, rendering, JSON report

autoClip.js  → independent: raw recording → highlight detection → vertical shorts

dashboard/   → independent local web control panel (npm run dashboard)
├── server.js        → process management, config API, run history — plain Node http
└── public/          → index.html, styles.css, app.js (form, stage tracker, log pane)
```

---

## 10. Visual Dashboard (`dashboard/`)

A local control panel for starting, configuring, and monitoring runs from a browser instead of the terminal.

```bash
npm run dashboard
```

Then open `http://localhost:4545`. Change the port with `DASHBOARD_PORT=5000 npm run dashboard`.

**What it does:**
- A form for every CLI option (mode, language, series, game, category, montage style/preset, custom topic) — hit **Start Run** to launch `node pipeline.js` with the flags you picked, no terminal needed
- A live stage tracker (Script → Voice → Gameplay → Analysis → Music → Render → Captions → Upload → Done) that updates as the run progresses, parsed directly from the pipeline's own console output — no code changes to `pipeline.js` were needed for this to work
- A live-tailing log pane showing the actual output in real time
- **Stop Run** to kill an in-progress run
- Run history with status, duration, and full logs — click any past run to reload its output
- Reopening the dashboard mid-run picks the live run back up automatically (state lives in the server process, not the browser tab)


I tested this with a full real browser (Playwright + Chromium) driving actual clicks through the form, starting real child processes, and verifying the stage tracker/log pane/history table update correctly — not just a code read-through. Two real bugs came out of that testing and are already fixed: a stage-tracker display that briefly showed the wrong state right at run completion (settles correctly within one poll cycle, confirmed), and a status race where stopping a run got overwritten from "stopped" back to "failed" by the process's async exit event.

**Want to host this dashboard somewhere instead of running it locally?** See `DEPLOY.md` — a separate guide for deploying to Render, including the real limitations of doing that on a free tier (worth reading before you commit to it).

---

## 11. Troubleshooting

- **"No gameplay clips found"** → check `yt-dlp --version` runs in your terminal (`pip install -U yt-dlp` if not), and confirm `TWITCH_CLIENT_ID`/`SECRET` are set.
- **Twitch clips freeze on video but audio keeps playing** → this was a real bug from an old thumbnail-URL-guessing trick; fixed by routing Twitch downloads through yt-dlp. If you still see it, check your yt-dlp version is current.
- **Montage render fails with an xfade timebase error** → this happened during development when effects like Zoom Punch changed framerate mid-chain; fixed by forcing a uniform framerate on every clip before transitions. If you hit a similar ffmpeg filter error after editing `config/montage.json`, it's most likely a custom effect needing the same treatment.
- **Montage fails with `Output with label '12:a' does not exist...`** → this was a real bug when music selection fails/returns nothing (no Jamendo key, empty local folder) — the audio map was incorrectly bracket-wrapped as if it were a filter label instead of a raw input reference. Fixed; montage now renders correctly with or without music.
- **Montage overlay text shows a stray backslash before colons** (e.g. a topic title like "GTA 6: The Truth") → real bug, fixed: drawtext text content doesn't need colon-escaping (single quotes alone protect it — escaping on top rendered a literal visible backslash). Path-type options like `fontfile=` are different and correctly still need it.
- **Overlay text looks broken/wrong font on Windows** → `Fontconfig error: Cannot load default config file` is a known Windows issue with `ffmpeg-static` + `drawtext`. Montage overlays now point directly at `C:\Windows\Fonts\arial.ttf` on Windows to sidestep it; if you still see font issues, check that path exists on your system.
- **Music always falls back to local folder** → confirm `JAMENDO_CLIENT_ID` is set in `.env` and check the console for `[Jamendo] Search failed` warnings.
- **"you have requested downloading the video partially, but ffmpeg is not installed"** → real bug, fixed: the download-length cap (see below) requires yt-dlp to invoke ffmpeg itself, but yt-dlp looks for a standalone system `ffmpeg` by default — it has no idea this project bundles one via `ffmpeg-static`. Fixed by pointing yt-dlp explicitly at the bundled binary (`--ffmpeg-location`). If you still hit this, confirm `node -e "console.log(require('ffmpeg-static'))"` prints a real path to a file that exists.
- **Dashboard shows "A run is already in progress" but nothing looks active** → the server process was likely killed uncleanly (e.g. terminal closed mid-run) without its child process cleanly exiting. Restart `npm run dashboard`; if it recurs, check for an orphaned `node pipeline.js` process in Task Manager and end it manually.
