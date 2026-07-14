const fs = require('fs');
const path = require('path');

const MUSIC_DIR = path.join(process.cwd(), 'assets', 'music');

// ── Provider interface ────────────────────────────────────────────────────────
// Every music provider implements: { name, isAvailable(), search(opts), download(track, destPath) }
// This one is the always-works fallback — no API, no network, no key. It's
// also the only provider that can't fail, which is why musicEngine.js tries
// it last (real providers first for tag/mood-matched variety, this as the
// safety net so a music-enabled run never hard-fails for lack of internet).

const name = 'local-folder';

function isAvailable() {
  return fs.existsSync(MUSIC_DIR);
}

// There's no real metadata on local files, so "search" is a best-effort
// filename-keyword match against the requested mood/genre — falls back to
// the full folder if nothing matches so this provider truly never returns
// empty when files exist.
async function search(opts = {}) {
  if (!fs.existsSync(MUSIC_DIR)) return [];

  const files = fs.readdirSync(MUSIC_DIR).filter(f => /\.(mp3|wav|m4a)$/i.test(f));
  if (!files.length) return [];

  const query = (opts.mood || opts.genre || '').toLowerCase();
  const matchedFiles = new Set(query ? files.filter(f => f.toLowerCase().includes(query)) : []);
  const pool = matchedFiles.size ? [...matchedFiles] : files;

  return pool.map(f => ({
    id: `local:${f}`,
    title: path.parse(f).name,
    artist: 'Unknown (local file)',
    duration: null, // unknown without probing — musicEngine probes post-selection if needed
    genre: null,
    // Only claim the requested mood for files that genuinely matched by
    // filename — when falling back to "everything" (no filename matched),
    // tagging every file with the requested mood would make mood-match
    // scoring meaningless (every candidate would falsely look like a hit).
    mood: matchedFiles.has(f) ? opts.mood : null,
    bpm: null,
    energy: null,
    instrumental: null, // unknown — can't verify without audio analysis
    popularity: null,
    source: name,
    localPath: path.join(MUSIC_DIR, f)
  }));
}

// Already local — "download" just confirms the file exists.
async function download(track, destPath) {
  if (!track.localPath || !fs.existsSync(track.localPath)) return false;
  fs.copyFileSync(track.localPath, destPath);
  return true;
}

module.exports = { name, isAvailable, search, download };
