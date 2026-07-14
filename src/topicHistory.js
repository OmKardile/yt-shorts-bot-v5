const fs = require('fs');
const path = require('path');

const HISTORY_PATH = path.join(process.cwd(), 'assets', 'topic-history.json');
const MAX_ENTRIES  = 60;   // keep last 60 used topics
const EXPIRY_DAYS  = 45;   // forget topics older than 45 days
const AVOID_COUNT  = 25;   // how many recent titles to send to the AI as "avoid these"

function loadHistory() {
  try {
    if (!fs.existsSync(HISTORY_PATH)) return [];
    return JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8'));
  } catch {
    return [];
  }
}

function saveHistory(entries) {
  fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
  fs.writeFileSync(HISTORY_PATH, JSON.stringify(entries, null, 2), 'utf8');
}

function pruneOld(entries) {
  const cutoff = Date.now() - EXPIRY_DAYS * 24 * 60 * 60 * 1000;
  return entries
    .filter(e => e.ts > cutoff)
    .slice(-MAX_ENTRIES);
}

/**
 * Records a successfully used topic so it won't be repeated.
 * @param {string} title    - script title (used as the dedup key)
 * @param {string} category - topicCategory from AI response
 * @param {string} lang     - language code used ('en' | 'hi')
 * @param {string} mode     - content mode key ('savage', 'funny', etc.)
 */
function recordTopic(title, category = 'general', lang = 'en', mode = 'auto') {
  const history = pruneOld(loadHistory());

  history.push({
    ts: Date.now(),
    title: title.trim(),
    category,
    lang,
    mode
  });

  saveHistory(history.slice(-MAX_ENTRIES));
}

/**
 * Returns the last N topic titles for injection into the AI prompt.
 * Optionally filtered by language so Hindi history doesn't pollute English prompts.
 */
function getRecentTitles(lang = null) {
  const history = pruneOld(loadHistory());
  return history
    .filter(e => !lang || e.lang === lang)
    .slice(-AVOID_COUNT)
    .map(e => e.title)
    .reverse(); // most recent first
}

/**
 * Returns used categories (for lane weighting in getTrendingTopic).
 * Categories that were used recently get down-weighted.
 */
function getRecentCategories() {
  const history = pruneOld(loadHistory());
  const counts = {};
  for (const e of history.slice(-20)) {
    counts[e.category] = (counts[e.category] || 0) + 1;
  }
  return counts;
}

module.exports = { recordTopic, getRecentTitles, getRecentCategories };
