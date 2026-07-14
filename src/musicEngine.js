const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const ffprobePath = require('ffprobe-static').path;

const { isOnCooldown, recordUsage } = require('./musicHistory');
const { detectBeats } = require('./beatDetection');
const jamendo     = require('./musicProviders/jamendo');
const localFolder = require('./musicProviders/localFolder');
const pixabay      = require('./musicProviders/pixabay');

const CACHE_DIR      = path.join(process.cwd(), 'assets', 'music-cache');
const METADATA_PATH  = path.join(CACHE_DIR, 'metadata.json');
const CONFIG_PATH    = path.join(process.cwd(), 'config', 'music.json');

// Provider order: real APIs first (so mood/genre matching actually happens),
// local folder last as the safety net that can never fail for lack of
// internet. Pixabay is a documented no-op stub (see musicProviders/pixabay.js)
// — isAvailable() is false so it's skipped automatically; it stays in this
// list so re-enabling it later (if a real endpoint ever exists) is a
// one-line change, not an architecture change.
const PROVIDERS = [jamendo, pixabay, localFolder];

const FALLBACK_CONFIG = {
  cooldownDays: 30, historyLimitPerMood: 200, preferInstrumental: true,
  moods: ['cinematic', 'gaming', 'ambient'],
  fallbackChain: { _default: ['instrumental', 'ambient'] },
  moodToNarrationKeywords: {},
  scoringWeights: { moodMatch: 30, durationFit: 15, bpmFit: 10, popularity: 15, freshness: 10, cooldownPenalty: 15, energyMatch: 5 },
  audioMixing: { musicVolumeDb: -18, duckedVolumeDb: -28, fadeInSeconds: 1.5, fadeOutSeconds: 2.0, duckingAttackMs: 150, duckingReleaseMs: 400 }
};

function loadConfig() {
  try { return { ...FALLBACK_CONFIG, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) }; }
  catch { return FALLBACK_CONFIG; }
}

function loadMetadataCache() {
  try { return JSON.parse(fs.readFileSync(METADATA_PATH, 'utf8')); }
  catch { return {}; }
}

function saveMetadataCache(data) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(METADATA_PATH, JSON.stringify(data, null, 2), 'utf8');
}

function sanitizeId(id) {
  return id.replace(/[^a-z0-9_-]/gi, '_');
}

async function probeDuration(filePath) {
  return new Promise((resolve) => {
    execFile(ffprobePath, ['-v', 'error', '-print_format', 'json', '-show_format', filePath], (err, stdout) => {
      if (err) return resolve(null);
      try { resolve(parseFloat(JSON.parse(stdout).format.duration)) || null; }
      catch { resolve(null); }
    });
  });
}

// ── Mood detection ─────────────────────────────────────────────────────────────
// Simple keyword-based heuristic against the narration script, falling back
// to a per-content-mode default. This is NOT sentiment analysis / ML — a
// documented starting point, easy to extend (see config/music.json).
const MODE_MOOD_FALLBACK = {
  savage: 'epic', funny: 'gaming', serious: 'cinematic', motivational: 'epic',
  commentary: 'gaming', breaking: 'cinematic', analysis: 'corporate'
};

function detectMoodFromNarration(script, mode) {
  const cfg = loadConfig();
  const lower = (script || '').toLowerCase();

  for (const [mood, keywords] of Object.entries(cfg.moodToNarrationKeywords)) {
    if (mood.startsWith('_') || !Array.isArray(keywords)) continue;
    if (keywords.some(k => lower.includes(k.toLowerCase()))) return mood;
  }
  return MODE_MOOD_FALLBACK[mode?.key] || 'cinematic';
}

// ── Search with fallback chain ────────────────────────────────────────────────
async function searchWithFallback(mood, opts) {
  const cfg = loadConfig();
  const chain = cfg.fallbackChain[mood] || cfg.fallbackChain._default || ['instrumental'];
  const moodsToTry = [mood, ...chain];

  for (const provider of PROVIDERS) {
    if (!provider.isAvailable()) continue;
    for (const tryMood of moodsToTry) {
      try {
        const results = await provider.search({ ...opts, mood: tryMood });
        if (results.length) return { results, providerName: provider.name, moodUsed: tryMood, provider };
      } catch (err) {
        console.warn(`   [Music] ${provider.name} search failed: ${err.message}`);
      }
    }
  }
  return { results: [], providerName: null, moodUsed: mood, provider: null };
}

// ── Scoring (spec #11) ────────────────────────────────────────────────────────
function scoreTrack(track, context) {
  const cfg = loadConfig();
  const w = cfg.scoringWeights;
  const totalWeight = Object.values(w).reduce((a, b) => a + b, 0) || 1;

  const moodMatch = track.mood === context.targetMood ? 100 : 50;

  let durationFit = 50;
  if (track.duration != null && context.targetDuration) {
    const diff = Math.abs(track.duration - context.targetDuration);
    durationFit = Math.max(0, 100 - (diff / context.targetDuration) * 100);
  }

  const bpmFit = track.bpm != null ? 70 : 50; // neutral when unknown pre-download
  const popularity = track.popularity != null ? Math.min(100, track.popularity) : 50;
  const freshness = 60; // most providers don't expose upload date at track level; neutral placeholder factor

  const onCooldown = isOnCooldown(track.id, cfg.cooldownDays);
  const cooldownPenalty = onCooldown ? 0 : 100;

  const energyMatch = track.energy != null ? track.energy : 50;

  const breakdown = { moodMatch, durationFit, bpmFit, popularity, freshness, cooldownPenalty, energyMatch };
  let total = 0;
  for (const [key, weight] of Object.entries(w)) total += ((breakdown[key] ?? 50) * weight) / totalWeight;

  return { total, breakdown, onCooldown };
}

// ── Main entry point ──────────────────────────────────────────────────────────
/**
 * Selects, downloads (or reuses from cache), and returns a music track
 * matched to the narration's mood.
 *
 * @param {object} opts - { script, mode, targetDurationSeconds }
 * @returns {Promise<{localPath, metadata, providerName, mood}|null>} null if
 *          no track could be found from any provider (pipeline should treat
 *          this the same as "music disabled" and continue without it).
 */
async function selectMusic({ script, mode, targetDurationSeconds = 30 }) {
  const cfg = loadConfig();
  const mood = detectMoodFromNarration(script, mode);

  const { results, providerName, moodUsed } = await searchWithFallback(mood, {
    minDuration: Math.max(20, targetDurationSeconds - 10),
    maxDuration: targetDurationSeconds + 90,
    instrumental: cfg.preferInstrumental
  });

  if (!results.length) {
    console.warn('   [Music] No tracks found from any provider (Jamendo unavailable/no results, no local folder tracks).');
    return null;
  }

  const scored = results.map(track => ({ track, ...scoreTrack(track, { targetMood: mood, targetDuration: targetDurationSeconds }) }));
  scored.sort((a, b) => b.total - a.total);

  // Prefer the highest-scoring track that ISN'T on cooldown; only reuse a
  // cooling-down track if literally nothing else is available.
  let chosen = scored.find(s => !s.onCooldown) || scored[0];

  const cache = loadMetadataCache();
  const cacheKey = chosen.track.id;
  const cached = cache[cacheKey];

  let localPath;
  if (cached && fs.existsSync(cached.localPath)) {
    localPath = cached.localPath;
    console.log(`🎵 Music\n\nProvider: ${providerName}\nMood: ${mood}${moodUsed !== mood ? ` (fallback: ${moodUsed})` : ''}\nTrack: ${chosen.track.title}\nCache: HIT\n`);
  } else {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const ext = chosen.track.source === 'local-folder' ? path.extname(chosen.track.localPath || '.mp3') : '.mp3';
    localPath = path.join(CACHE_DIR, `${sanitizeId(cacheKey)}${ext}`);

    const provider = PROVIDERS.find(p => p.name === chosen.track.source);
    const ok = provider ? await provider.download(chosen.track, localPath) : false;
    if (!ok) {
      console.warn(`   [Music] Download failed for "${chosen.track.title}", skipping music for this run.`);
      return null;
    }

    const duration = chosen.track.duration ?? await probeDuration(localPath);
    const beatInfo = await detectBeats(localPath).catch(() => ({ bpm: null, confidence: 0, reliable: false }));

    cache[cacheKey] = {
      id: chosen.track.id,
      title: chosen.track.title,
      artist: chosen.track.artist,
      duration,
      genre: chosen.track.genre,
      mood: moodUsed,
      bpm: beatInfo.bpm,
      energy: chosen.track.energy,
      source: chosen.track.source,
      downloadedAt: Date.now(),
      usedAt: Date.now(),
      cooldownDays: cfg.cooldownDays,
      localPath
    };
    saveMetadataCache(cache);

    console.log(`🎵 Music\n\nProvider: ${providerName}\nMood: ${mood}${moodUsed !== mood ? ` (fallback: ${moodUsed})` : ''}\nGenre: ${chosen.track.genre || 'n/a'}\nDuration: ${duration ? `${Math.floor(duration / 60)}m ${Math.round(duration % 60)}s` : 'unknown'}\nBPM: ${beatInfo.bpm || 'undetected'}\nCache: MISS\n`);
  }

  recordUsage(cacheKey, cfg.historyLimitPerMood);
  const finalMeta = loadMetadataCache()[cacheKey];

  return { localPath, metadata: finalMeta, providerName, mood };
}

module.exports = { selectMusic, detectMoodFromNarration, scoreTrack };
