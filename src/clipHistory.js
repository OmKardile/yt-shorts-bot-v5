const fs = require('fs');
const path = require('path');
const { getHistoryLimit } = require('./gameplayConfig');

const HISTORY_PATH  = path.join(process.cwd(), 'assets', 'clip-history.json');
const CREATOR_PATH  = path.join(process.cwd(), 'assets', 'creator-history.json');
const MAX_CREATORS_TRACKED = 25; // per game+source, for the creator-diversity scoring factor

// ── Clip history ──────────────────────────────────────────────────────────────
// Shape:
// {
//   "minecraft": {
//     "youtube": { "abc123": 1751800000000, "xyz456": 1751810000000 },
//     "twitch":  { "clip789": 1751820000000 }
//   }
// }
// historyLimitPerGame (config/gameplay-config.json) caps how many ids are kept
// per game+source bucket — oldest (by timestamp) are dropped first once over.

function loadJson(filePath) {
  try {
    if (!fs.existsSync(filePath)) return {};
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return {};
  }
}

function saveJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function normGame(gameKey) {
  return gameKey.toLowerCase().trim();
}

/**
 * Returns a Set of clip/video IDs used recently for this game+source, so the
 * fetcher can skip them instead of handing out the same clip repeatedly.
 */
function getRecentClipIds(gameKey, source) {
  const history = loadJson(HISTORY_PATH);
  const bucket = history[normGame(gameKey)]?.[source] || {};
  return new Set(Object.keys(bucket));
}

/**
 * Records newly used clip/video IDs for this game+source bucket, pruning the
 * oldest entries first once historyLimitPerGame is exceeded.
 */
function recordClipIds(gameKey, source, ids) {
  if (!ids?.length) return;

  const history = loadJson(HISTORY_PATH);
  const game = normGame(gameKey);
  const limit = getHistoryLimit();
  const now = Date.now();

  history[game] = history[game] || {};
  history[game][source] = history[game][source] || {};

  for (const id of ids) history[game][source][id] = now;

  const entries = Object.entries(history[game][source]);
  if (entries.length > limit) {
    entries.sort((a, b) => a[1] - b[1]); // oldest timestamp first
    const overflow = entries.length - limit;
    for (let i = 0; i < overflow; i++) delete history[game][source][entries[i][0]];
  }

  saveJson(HISTORY_PATH, history);
}

// ── Creator diversity tracking ────────────────────────────────────────────────
// Separate small file: { "minecraft::youtube": ["uploaderA", "uploaderB", ...] }
// Used only as a scoring input (penalize recently-seen creators), not a hard
// filter — kept apart from clip-history.json so that file matches the exact
// game→source→id:timestamp shape used elsewhere, with no extra fields mixed in.

function getRecentCreators(gameKey, source) {
  const data = loadJson(CREATOR_PATH);
  return data[`${normGame(gameKey)}::${source}`] || [];
}

function recordCreators(gameKey, source, creators) {
  const clean = (creators || []).filter(Boolean);
  if (!clean.length) return;

  const data = loadJson(CREATOR_PATH);
  const key = `${normGame(gameKey)}::${source}`;
  const merged = [...(data[key] || []), ...clean].slice(-MAX_CREATORS_TRACKED);
  data[key] = merged;
  saveJson(CREATOR_PATH, data);
}

module.exports = {
  getRecentClipIds, recordClipIds,
  getRecentCreators, recordCreators
};
