require('dotenv').config();
const fs   = require('fs');
const path = require('path');
const axios = require('axios');
const { execFile } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
const { getRecentClipIds, recordClipIds, getRecentCreators, recordCreators } = require('./clipHistory');
const { getTrendingGames, getCandidatePoolSize, getClipDurationBounds } = require('./gameplayConfig');
const { classifyClip, categoryQueryHints } = require('./clipClassifier');
const { pickBestCandidate } = require('./candidateScoring');

const MANUAL_GAMEPLAY_DIR = path.join(process.cwd(), 'assets', 'gameplay-clips');

// Fisher-Yates shuffle — used so repeated runs for the same game don't keep
// picking the same top-ranked clip/search-result first.
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async function downloadFile(url, destPath, headers = {}) {
  const res = await axios.get(url, { responseType: 'stream', headers, timeout: 90000 });
  await new Promise((resolve, reject) => {
    const w = fs.createWriteStream(destPath);
    res.data.pipe(w);
    w.on('finish', resolve);
    w.on('error', reject);
  });
}

function execAsync(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 1024 * 1024 * 10 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr, stdout }));
      else resolve({ stdout, stderr });
    });
  });
}

// ── Source 1: Manual folder ───────────────────────────────────────────────────

function getManualGameplayClips(needed) {
  if (!fs.existsSync(MANUAL_GAMEPLAY_DIR)) return [];
  const files = shuffle(
    fs.readdirSync(MANUAL_GAMEPLAY_DIR)
      .filter(f => /\.(mp4|mov|mkv|avi|webm)$/i.test(f))
      .map(f => ({ path: path.join(MANUAL_GAMEPLAY_DIR, f), source: 'manual' }))
  );
  if (!files.length) return [];
  console.log(`📂 Using ${files.length} manual gameplay clip(s) from assets/gameplay-clips/`);
  const out = [];
  for (let i = 0; i < needed; i++) out.push(files[i % files.length]);
  return out;
}

// ── Shared: yt-dlp detection ──────────────────────────────────────────────────
// Used both for downloading resolved Twitch clip URLs properly (see below —
// Twitch's raw CDN links are token-gated now, yt-dlp handles that correctly)
// and for the broader YouTube-search fallback further down.
// Install: pip install yt-dlp  OR  download from github.com/yt-dlp/yt-dlp

const YTDLP_CANDIDATES = [
  ['yt-dlp'],
  ['python', ['-m', 'yt_dlp']],
  ['python3', ['-m', 'yt_dlp']],
  ['py', ['-m', 'yt_dlp']],
];

async function probeYtDlp() {
  for (const candidate of YTDLP_CANDIDATES) {
    const [cmd, prefix = []] = Array.isArray(candidate[1])
      ? [candidate[0], candidate[1]]
      : [candidate[0], []];
    try {
      await execAsync(cmd, [...prefix, '--version']);
      return [cmd, prefix];
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  return null;
}

let _ytdlpCmd = null;
let _ytdlpProbed = false;

async function getYtDlp() {
  if (!_ytdlpProbed) {
    _ytdlpCmd = await probeYtDlp();
    _ytdlpProbed = true;
    if (!_ytdlpCmd) console.warn('   [yt-dlp] Not installed. Run: pip install yt-dlp');
  }
  return _ytdlpCmd;
}

// Downloads any URL yt-dlp understands (including twitch.tv/.../clip/...)
// into a single complete mp4. This is what actually fixes clips that used to
// download as partial/frozen-video files — yt-dlp resolves Twitch's signed
// access token properly instead of guessing at a raw CDN URL.
//
// --download-sections caps the ACTUAL bytes downloaded to the first 4
// minutes regardless of the source's total length. The duration filter
// upstream allows candidates up to 20 minutes long (montageBuilder only
// ever trims out a few seconds), but without this cap, yt-dlp would
// download the entire source video first — a real 20-minute clip at decent
// resolution can take several minutes even on a fast connection, which is
// exactly what looks like the pipeline "hanging."
//
// --download-sections needs yt-dlp to invoke ffmpeg itself to actually cut
// the requested section — it looks for a plain "ffmpeg" on the system PATH
// by default, which has NO knowledge of this project's bundled ffmpeg-static
// binary. Without --ffmpeg-location, that lookup fails on any machine that
// doesn't happen to have a separate standalone ffmpeg installed — exactly
// the case ffmpeg-static exists to avoid in the first place. Pointing yt-dlp
// straight at the same binary the rest of this project already depends on
// fixes it without requiring anyone to install anything extra.
async function downloadViaYtDlp(url, dest) {
  const ytdlp = await getYtDlp();
  if (!ytdlp) return false;
  const [cmd, prefix] = ytdlp;

  await execAsync(cmd, [
    ...prefix, url,
    '-f', 'bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/best[height<=1080][ext=mp4]/best',
    '--merge-output-format', 'mp4',
    '--download-sections', '*0-240',
    '--ffmpeg-location', ffmpegPath,
    '-o', dest,
    '--no-playlist',
    '--no-warnings'
  ]);

  return fs.existsSync(dest) && fs.statSync(dest).size > 10000;
}

// ── Source 2: Twitch Clips API ────────────────────────────────────────────────
// Twitch clips are explicitly designed to be embedded and shared by anyone.
// The clip button on Twitch exists specifically to create shareable clips.

let _twitchToken = null;

async function getTwitchToken() {
  if (_twitchToken) return _twitchToken;
  const clientId     = process.env.TWITCH_CLIENT_ID?.trim();
  const clientSecret = process.env.TWITCH_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;

  try {
    const res = await axios.post('https://id.twitch.tv/oauth2/token', null, {
      params: { client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials' },
      timeout: 10000
    });
    _twitchToken = res.data.access_token;
    return _twitchToken;
  } catch (err) {
    console.warn(`   [Twitch] Auth failed: ${err.message.split('\n')[0]}`);
    return null;
  }
}

// Twitch's `/games?name=` lookup requires an exact category-name match, so
// common shorthand (what people actually type on the CLI) often resolves to
// nothing even though the category exists under a different official name.
const GAME_ALIASES = {
  'bgmi':         'BATTLEGROUNDS MOBILE INDIA',
  'pubg':         'PUBG: BATTLEGROUNDS',
  'pubg mobile':  'PUBG MOBILE',
  'gta':          'Grand Theft Auto V',
  'gta5':         'Grand Theft Auto V',
  'gta 5':        'Grand Theft Auto V',
  'cod':          'Call of Duty',
  'cod mobile':   'Call of Duty: Mobile',
  'ff':           'Free Fire',
  'freefire':     'Free Fire',
  'valo':         'VALORANT',
  'lol':          'League of Legends',
  'mc':           'Minecraft',
};

// Builds the list of terms to try against Twitch, canonical alias first.
function expandGameTerms(gameTerms) {
  const expanded = [];
  for (const term of gameTerms) {
    const alias = GAME_ALIASES[term.trim().toLowerCase()];
    if (alias && !expanded.includes(alias)) expanded.push(alias);
    if (!expanded.includes(term)) expanded.push(term);
  }
  return expanded;
}

async function getTwitchGameId(gameName, token) {
  const clientId = process.env.TWITCH_CLIENT_ID?.trim();
  const res = await axios.get('https://api.twitch.tv/helix/games', {
    params: { name: gameName },
    headers: { 'Client-ID': clientId, Authorization: `Bearer ${token}` },
    timeout: 10000
  });
  return res.data.data?.[0]?.id || null;
}

// Fuzzy fallback for when the exact-name lookup above comes up empty —
// Twitch's search endpoint does partial/fuzzy matching, unlike /games.
async function searchTwitchCategory(term, token) {
  const clientId = process.env.TWITCH_CLIENT_ID?.trim();
  try {
    const res = await axios.get('https://api.twitch.tv/helix/search/categories', {
      params: { query: term, first: 5 },
      headers: { 'Client-ID': clientId, Authorization: `Bearer ${token}` },
      timeout: 10000
    });
    const matches = res.data.data || [];
    const lower = term.toLowerCase();
    const best = matches.find(m => m.name.toLowerCase() === lower) || matches[0];
    return best ? { id: best.id, name: best.name } : null;
  } catch {
    return null;
  }
}

/**
 * Converts a Twitch clip thumbnail URL to its direct MP4 URL.
 * Example:
 *   IN:  https://clips-media-assets2.twitch.tv/AT-cm|1234-preview-480x272.jpg
 *   OUT: https://clips-media-assets2.twitch.tv/AT-cm|1234.mp4
 */
function thumbnailToMp4(thumbnailUrl) {
  return thumbnailUrl.replace(/-preview-\d+x\d+\.jpg$/, '.mp4');
}

async function fetchFromTwitch(gameTerms, outputDir, needed, gameKey, context) {
  const token = await getTwitchToken();
  if (!token) return [];

  const clientId = process.env.TWITCH_CLIENT_ID?.trim();
  const results  = [];
  const terms    = expandGameTerms(gameTerms);
  const usedIds  = getRecentClipIds(gameKey, 'twitch');
  const recentCreators = new Set(getRecentCreators(gameKey, 'twitch'));
  const poolSize = getCandidatePoolSize();
  const { minSeconds, maxSeconds } = getClipDurationBounds();

  for (const term of terms) {
    if (results.length >= needed) break;
    try {
      // First try an exact match, then fall back to fuzzy category search
      let gameId = await getTwitchGameId(term, token);
      let resolvedName = term;

      if (!gameId) {
        const fuzzy = await searchTwitchCategory(term, token);
        if (fuzzy) {
          gameId = fuzzy.id;
          resolvedName = fuzzy.name;
          console.log(`   [Twitch] "${term}" → matched category "${resolvedName}"`);
        }
      }

      if (!gameId) {
        console.warn(`   [Twitch] Game not found: "${term}"`);
        continue;
      }

      // Pull a bigger, merged pool (week + month, split from the configured
      // candidatePoolSize) so there's enough variety to score/pick from —
      // a single top-15/week list is what caused every run to grab the
      // exact same clips for a given game.
      const half = Math.min(100, Math.ceil(poolSize / 2)); // Twitch's API max per page is 100
      const fetchClips = (period) =>
        axios.get('https://api.twitch.tv/helix/clips', {
          params: { game_id: gameId, first: half, period },
          headers: { 'Client-ID': clientId, Authorization: `Bearer ${token}` },
          timeout: 15000
        }).then(r => r.data.data || []).catch(() => []);

      const [weekClips, monthClips] = await Promise.all([fetchClips('week'), fetchClips('month')]);
      const dedup = new Map();
      for (const c of [...weekClips, ...monthClips]) if (!dedup.has(c.id)) dedup.set(c.id, c);
      let pool = [...dedup.values()];

      console.log(`   [Twitch] Found ${pool.length} unique clip(s) for "${resolvedName}"`);

      // Filter by configured duration bounds
      pool = pool.filter(c => c.duration == null || (c.duration >= minSeconds && c.duration <= maxSeconds));

      // Prefer clips we haven't used recently for this game; only fall back
      // to allowing repeats if we've genuinely exhausted the fresh pool.
      let fresh = pool.filter(c => !usedIds.has(c.id));
      if (!fresh.length) fresh = pool;

      // Normalise into the shared candidate shape and classify each one
      let remaining = fresh.map(c => ({
        id: c.id,
        title: c.title,
        duration: c.duration,
        creator: c.broadcaster_name,
        viewCount: c.view_count,
        uploadedAt: c.created_at ? new Date(c.created_at).getTime() : null,
        category: classifyClip(c.title),
        url: c.url,
        thumbnail_url: c.thumbnail_url
      }));

      while (results.length < needed && remaining.length) {
        const picked = pickBestCandidate(remaining, { ...context, recentCreators });
        if (!picked) break;
        const clip = picked.candidate;
        remaining = remaining.filter(c => c.id !== clip.id);

        const dest = path.join(outputDir, `twitch_${results.length}.mp4`);

        try {
          const ok = await downloadViaYtDlp(clip.url, dest);
          if (ok) {
            results.push({ path: dest, source: 'twitch', title: clip.title, creator: clip.creator, clipId: clip.id, category: picked.detectedCategory });
            console.log(`   [Twitch] ✓ (${picked.detectedCategory || 'uncategorized'}, score ${picked.total.toFixed(1)}) "${clip.title.slice(0, 50)}" by ${clip.creator}`);
            continue;
          }
        } catch (err) {
          console.warn(`   [Twitch] yt-dlp download failed for "${clip.title.slice(0, 40)}": ${(err.stderr || err.message || '').split('\n').filter(Boolean).pop() || err.message}`);
        }

        // Fallback: old thumbnail→mp4 URL guess, only reached if yt-dlp isn't
        // installed or failed. Twitch has tightened this over time (signed
        // access tokens on the real CDN links), so this can silently return a
        // partial/truncated file — the classic symptom of a video that freezes
        // on the last decoded frame while the audio track keeps playing.
        try {
          const mp4Url = thumbnailToMp4(clip.thumbnail_url);
          await downloadFile(mp4Url, dest);
          if (fs.statSync(dest).size > 10000) {
            results.push({ path: dest, source: 'twitch', title: clip.title, creator: clip.creator, clipId: clip.id, category: picked.detectedCategory });
            console.log(`   [Twitch] ✓ (fallback download) "${clip.title.slice(0, 50)}" by ${clip.creator}`);
          }
        } catch {
          // Some clips have restricted CDN access — skip silently, try next
        }
      }
    } catch (err) {
      console.warn(`   [Twitch] Failed for "${term}": ${err.message.split('\n')[0]}`);
    }
  }

  const newIds = results.filter(r => r.clipId).map(r => r.clipId);
  if (newIds.length) recordClipIds(gameKey, 'twitch', newIds);
  const newCreators = results.filter(r => r.creator).map(r => r.creator);
  if (newCreators.length) recordCreators(gameKey, 'twitch', newCreators);

  return results;
}

// ── Source 3: yt-dlp (broader coverage — YouTube, Twitch, Reddit, Twitter/X) ─
// yt-dlp is a community tool. Using it to download content from platforms that
// allow embedding (Twitch clips, CC-licensed YouTube videos, etc.) is the
// intended use. What you download and how you use it is your responsibility.
// Install: pip install yt-dlp  OR  download from github.com/yt-dlp/yt-dlp

// Lists candidate video IDs (+ metadata) for a search query without
// downloading anything, so callers can filter/score/pick before committing
// to a download. Filters out live streams and private/unavailable videos —
// duration bounds are applied by the caller using the configured min/max.
async function searchYoutubeCandidates(query, poolSize) {
  const ytdlp = await getYtDlp();
  if (!ytdlp) return [];
  const [cmd, prefix] = ytdlp;

  const BAD_LIVE_STATUS  = new Set(['is_live', 'is_upcoming', 'post_live']);
  const BAD_AVAILABILITY = new Set(['private', 'premium_only', 'subscriber_only', 'needs_auth']);

  try {
    const { stdout } = await execAsync(cmd, [
      ...prefix,
      `ytsearch${poolSize}:${query}`,
      '--flat-playlist',
      '--print', '%(id)s\t%(duration)s\t%(live_status)s\t%(availability)s\t%(uploader)s\t%(upload_date)s\t%(title)s',
      '--no-warnings'
    ]);

    return stdout
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean)
      .map(line => {
        const [id, durationStr, liveStatus, availability, uploader, uploadDateStr, ...titleParts] = line.split('\t');
        const title = titleParts.join('\t'); // rejoin in case a title itself contained a tab
        const duration = Number(durationStr);
        const uploadedAt = /^\d{8}$/.test(uploadDateStr)
          ? new Date(`${uploadDateStr.slice(0, 4)}-${uploadDateStr.slice(4, 6)}-${uploadDateStr.slice(6, 8)}`).getTime()
          : null;
        return {
          id,
          duration: Number.isFinite(duration) ? duration : null,
          liveStatus: liveStatus && liveStatus !== 'NA' ? liveStatus : null,
          availability: availability && availability !== 'NA' ? availability : null,
          uploader: uploader && uploader !== 'NA' ? uploader : null,
          uploadedAt,
          title: title && title !== 'NA' ? title : ''
        };
      })
      .filter(c => c.id)
      .filter(c => !c.liveStatus || !BAD_LIVE_STATUS.has(c.liveStatus))
      .filter(c => !c.availability || !BAD_AVAILABILITY.has(c.availability));
  } catch (err) {
    const lastLine = (err.stderr || err.message || '').split('\n').filter(Boolean).pop();
    console.warn(`   [yt-dlp] Search failed for "${query}": ${lastLine || err.message}`);
    return [];
  }
}

async function fetchWithYtDlp(searchTerms, outputDir, needed, gameKey, context) {
  const ytdlp = await getYtDlp();
  if (!ytdlp) return [];

  const results  = [];
  const usedIds  = getRecentClipIds(gameKey, 'ytdlp');
  const recentCreators = new Set(getRecentCreators(gameKey, 'ytdlp'));
  const poolSize = getCandidatePoolSize();
  const { minSeconds, maxSeconds } = getClipDurationBounds();

  // Try a few phrasings per term — niche/regional games (e.g. BGMI) often
  // don't have literal "shorts vertical" titled uploads, so one narrow query
  // can come back empty even though plenty of usable footage exists under a
  // slightly different phrasing. If a category was requested, lead with a
  // phrasing biased toward it.
  const queryVariants = (term) => {
    const base = [`${term} gameplay highlights`, `${term} gameplay`, `${term} funny moments`];
    if (!context.targetCategory) return base;
    const hints = categoryQueryHints(context.targetCategory);
    return hints.length ? [`${term} ${hints[0]} gameplay`, ...base] : base;
  };

  // Gather one big candidate pool across all query variants for all terms,
  // rather than searching a handful of results and downloading the first hit.
  let allCandidates = [];
  outer:
  for (const term of searchTerms) {
    for (const query of queryVariants(term)) {
      console.log(`   [yt-dlp] Searching: "${query}"...`);
      const found = await searchYoutubeCandidates(query, poolSize);
      allCandidates.push(...found);
      if (allCandidates.length >= poolSize) break outer;
    }
  }

  // De-dupe (the same video can surface from multiple query variants)
  const dedup = new Map();
  for (const c of allCandidates) if (!dedup.has(c.id)) dedup.set(c.id, c);
  let pool = [...dedup.values()];

  console.log(`   [yt-dlp] ${pool.length} unique candidate(s) after search + filtering`);

  // Duration bounds from config
  pool = pool.filter(c => c.duration == null || (c.duration >= minSeconds && c.duration <= maxSeconds));

  if (!pool.length) {
    console.warn('   [yt-dlp] No candidates survived filtering (live/unavailable/duration).');
    return results;
  }

  // Prefer videos we haven't used recently for this game; fall back to
  // allowing repeats only once the fresh pool is genuinely exhausted.
  let fresh = pool.filter(c => !usedIds.has(c.id));
  if (!fresh.length) fresh = pool;

  // Classify each candidate up front so scoring can use category match
  let remaining = fresh.map(c => ({ ...c, category: classifyClip(c.title), creator: c.uploader }));

  while (results.length < needed && remaining.length) {
    const picked = pickBestCandidate(remaining, { ...context, recentCreators });
    if (!picked) break;
    const candidate = picked.candidate;
    remaining = remaining.filter(c => c.id !== candidate.id);

    const dest = path.join(outputDir, `ytdlp_${results.length}.mp4`);

    try {
      const ok = await downloadViaYtDlp(`https://www.youtube.com/watch?v=${candidate.id}`, dest);
      if (ok) {
        results.push({ path: dest, source: 'ytdlp', clipId: candidate.id, creator: candidate.uploader, title: candidate.title, category: picked.detectedCategory });
        console.log(`   [yt-dlp] ✓ (${picked.detectedCategory || 'uncategorized'}, score ${picked.total.toFixed(1)}) "${(candidate.title || candidate.id).slice(0, 50)}"`);
      }
    } catch (err) {
      const lastLine = (err.stderr || err.message || '').split('\n').filter(Boolean).pop();
      console.warn(`   [yt-dlp] ${candidate.id} failed: ${lastLine || err.message}`);
    }
  }

  const newIds = results.filter(r => r.clipId).map(r => r.clipId);
  if (newIds.length) recordClipIds(gameKey, 'ytdlp', newIds);
  const newCreators = results.filter(r => r.creator).map(r => r.creator);
  if (newCreators.length) recordCreators(gameKey, 'ytdlp', newCreators);

  return results;
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Fetches gameplay clips for the specified game names / search terms.
 * Cascade: manual folder → Twitch clips → yt-dlp → (no Pexels — it has no gameplay)
 *
 * @param {string[]} gameTerms   - game names to search (e.g. ['Minecraft', 'GTA 5'])
 * @param {string}   outputDir   - where to save downloaded clips
 * @param {number}   needed      - how many clips to collect
 * @param {string|null} category - optional content category (e.g. 'Funny') to bias search + scoring toward
 */
async function fetchGameplayClips(gameTerms, outputDir, needed = 4, category = null) {
  console.log(`🎮 Fetching gameplay clips for: ${gameTerms.join(', ')}${category ? ` [category: ${category}]` : ''}`);
  fs.mkdirSync(outputDir, { recursive: true });

  // Stable key for this exact game (or game combo) — used to track which
  // clips were already used so they aren't handed out again next run.
  const gameKey = gameTerms.map(t => t.trim().toLowerCase()).sort().join('+');

  // This game's configured trend weight feeds into candidate scoring —
  // defaults to a neutral 50 if it's not in config/gameplay-config.json.
  const trendingGames = getTrendingGames();
  const matched = trendingGames.find(g => gameTerms.some(t => t.trim().toLowerCase() === g.name.toLowerCase()));
  const gameWeight = matched ? matched.weight : 50;

  const context = { targetCategory: category, gameWeight };

  // 1. User's own recordings (highest priority — zero copyright concern)
  const manual = getManualGameplayClips(needed);
  if (manual.length >= needed) return manual;

  const clips = [...manual];
  const rem   = () => needed - clips.length;

  // 2. Twitch clips (designed to be shared)
  if (rem() > 0) clips.push(...await fetchFromTwitch(gameTerms, outputDir, rem(), gameKey, context));

  // 3. yt-dlp (broader, user's responsibility for content used)
  if (rem() > 0) clips.push(...await fetchWithYtDlp(gameTerms, outputDir, rem(), gameKey, context));

  if (!clips.length) {
    throw new Error(
      'No gameplay clips found.\n' +
      'Options:\n' +
      '  1. Drop your own .mp4 recordings into  assets/gameplay-clips/\n' +
      '  2. Set TWITCH_CLIENT_ID + TWITCH_CLIENT_SECRET in .env (free at dev.twitch.tv)\n' +
      '  3. Install yt-dlp:  pip install yt-dlp'
    );
  }

  console.log(`✅ Got ${clips.length} gameplay clip(s) (${[...new Set(clips.map(c => c.source))].join(', ')})`);
  return clips.slice(0, needed);
}

module.exports = { fetchGameplayClips };
