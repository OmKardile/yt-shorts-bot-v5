const fs   = require('fs');
const path = require('path');

const SERIES_PATH = path.join(process.cwd(), 'assets', 'series.json');

function load() {
  try {
    if (!fs.existsSync(SERIES_PATH)) return {};
    return JSON.parse(fs.readFileSync(SERIES_PATH, 'utf8'));
  } catch { return {}; }
}

function save(data) {
  fs.mkdirSync(path.dirname(SERIES_PATH), { recursive: true });
  fs.writeFileSync(SERIES_PATH, JSON.stringify(data, null, 2), 'utf8');
}

/**
 * Returns the next part number for a series, and increments the counter.
 * Safe to call before the upload — rollback isn't needed because even a
 * failed upload still "used" the part number for that run.
 */
function getNextPart(seriesName) {
  const data  = load();
  const key   = seriesName.trim().toLowerCase();
  const entry = data[key] || { part: 0, created: new Date().toISOString(), displayName: seriesName.trim() };

  entry.part        += 1;
  entry.lastPosted   = new Date().toISOString();
  entry.displayName  = entry.displayName || seriesName.trim(); // backfill for entries saved before this field existed
  data[key]          = entry;
  save(data);

  return entry.part;
}

/**
 * Returns current state of all series.
 */
function listSeries() {
  const data = load();
  return Object.entries(data).map(([key, info]) =>
    `  ${(info.displayName || key).padEnd(24)} Part ${info.part}  (last: ${info.lastPosted?.slice(0, 10) || 'unknown'})`
  );
}

/**
 * Same data as listSeries(), but as structured objects instead of
 * pre-formatted display strings — for consumers like the dashboard that
 * need to work with the raw fields (e.g. populate a dropdown).
 */
function getAllSeries() {
  const data = load();
  return Object.entries(data).map(([key, info]) => ({
    key, displayName: info.displayName || key, part: info.part,
    lastPosted: info.lastPosted || null, created: info.created || null
  }));
}

module.exports = { getNextPart, listSeries, getAllSeries };
