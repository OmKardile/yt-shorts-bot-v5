const fs = require('fs');
const path = require('path');

const HISTORY_PATH = path.join(process.cwd(), 'assets', 'music-cache', 'usage-history.json');

function loadHistory() {
  try { return JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8')); }
  catch { return {}; }
}

function saveHistory(data) {
  fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
  fs.writeFileSync(HISTORY_PATH, JSON.stringify(data, null, 2), 'utf8');
}

/**
 * Returns true if this track is still within its cooldown window (i.e.
 * should be avoided), false if it's fair game again.
 */
function isOnCooldown(trackId, cooldownDays) {
  const history = loadHistory();
  const usedAt = history[trackId];
  if (!usedAt) return false;
  const daysSince = (Date.now() - usedAt) / (1000 * 60 * 60 * 24);
  return daysSince < cooldownDays;
}

function recordUsage(trackId, historyLimitPerMood) {
  const history = loadHistory();
  history[trackId] = Date.now();

  const entries = Object.entries(history);
  if (entries.length > historyLimitPerMood) {
    entries.sort((a, b) => a[1] - b[1]); // oldest first
    const overflow = entries.length - historyLimitPerMood;
    for (let i = 0; i < overflow; i++) delete history[entries[i][0]];
  }

  saveHistory(history);
}

module.exports = { isOnCooldown, recordUsage };
