const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(process.cwd(), 'config', 'gameplay-config.json');

// Used only if config/gameplay-config.json is missing or fails to parse —
// keeps the bot functional rather than crashing on a bad config edit.
const FALLBACK_CONFIG = {
  historyLimitPerGame: 300,
  candidatePoolSize: 100,
  clipDuration: { minSeconds: 15, maxSeconds: 1200 },
  trendingGames: [{ name: 'Minecraft', weight: 100 }, { name: 'BGMI', weight: 90 }],
  categories: [{ name: 'Funny', weight: 100 }, { name: 'Epic', weight: 90 }],
  categoryKeywords: { Funny: ['funny', 'hilarious'], Epic: ['epic', 'insane'] }
};

let _cache = null;

function loadConfig() {
  if (_cache) return _cache;
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    _cache = { ...FALLBACK_CONFIG, ...parsed };
  } catch (err) {
    console.warn(`   ⚠️  Could not load config/gameplay-config.json (${err.message}) — using built-in defaults.`);
    _cache = FALLBACK_CONFIG;
  }
  return _cache;
}

// Clears the in-memory cache — mainly useful for tests that reload the config.
function reloadConfig() {
  _cache = null;
  return loadConfig();
}

/**
 * Picks one entry from a [{name, weight}] pool using weighted random
 * selection — entries with higher weight are proportionally more likely,
 * but nothing is ever fully excluded.
 */
function weightedPick(pool) {
  const valid = pool.filter(e => e && e.name && Number.isFinite(e.weight) && e.weight > 0);
  if (!valid.length) return null;

  const total = valid.reduce((sum, e) => sum + e.weight, 0);
  let r = Math.random() * total;

  for (const entry of valid) {
    r -= entry.weight;
    if (r <= 0) return entry.name;
  }
  return valid[valid.length - 1].name; // floating-point safety net
}

function getTrendingGames()   { return loadConfig().trendingGames; }
function getCategories()      { return loadConfig().categories; }
function getCategoryKeywords(){ return loadConfig().categoryKeywords; }
function getHistoryLimit()    { return loadConfig().historyLimitPerGame; }
function getCandidatePoolSize(){ return loadConfig().candidatePoolSize; }
function getClipDurationBounds(){ return loadConfig().clipDuration; }

function pickWeightedGame()     { return weightedPick(getTrendingGames()); }
function pickWeightedCategory() { return weightedPick(getCategories()); }

module.exports = {
  loadConfig, reloadConfig, weightedPick,
  getTrendingGames, getCategories, getCategoryKeywords,
  getHistoryLimit, getCandidatePoolSize, getClipDurationBounds,
  pickWeightedGame, pickWeightedCategory
};
