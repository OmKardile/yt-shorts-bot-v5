const axios = require('axios');
const fs = require('fs');

// ── Provider interface ────────────────────────────────────────────────────────
// { name, isAvailable(), search(opts), download(track, destPath) }
//
// Jamendo (jamendo.com) has a real, public, documented v3.0 REST API —
// verified against developer.jamendo.com/v3.0/tracks. Free client_id via
// devportal.jamendo.com, no approval wait. Supports fuzzy tag/mood search,
// an explicit vocalinstrumental filter (real param, confirmed in their docs
// — directly satisfies the "prefer instrumental" requirement), and a direct
// audiodownload URL per track when the artist has allowed downloads.
//
// Set JAMENDO_CLIENT_ID in .env to enable this provider.

const name = 'jamendo';
const API_BASE = 'https://api.jamendo.com/v3.0/tracks/';

function isAvailable() {
  return !!process.env.JAMENDO_CLIENT_ID?.trim();
}

/**
 * @param {object} opts - { mood, genre, minDuration, maxDuration, instrumental, limit }
 */
async function search(opts = {}) {
  const clientId = process.env.JAMENDO_CLIENT_ID?.trim();
  if (!clientId) return [];

  const { mood, genre, minDuration, maxDuration, instrumental = true, limit = 20 } = opts;
  const tagQuery = [mood, genre].filter(Boolean).join(' ');

  const params = {
    client_id: clientId,
    format: 'json',
    limit,
    include: 'musicinfo',
    audioformat: 'mp32',
    order: 'popularity_total'
  };
  if (tagQuery) params.fuzzytags = tagQuery;
  if (instrumental) params.vocalinstrumental = 'instrumental';
  if (minDuration) params.durationbetween = `${minDuration}_${maxDuration || minDuration + 300}`;

  try {
    const res = await axios.get(API_BASE, { params, timeout: 15000 });
    const results = res.data?.results || [];

    return results
      .filter(t => t.audiodownload) // artist must have allowed downloads
      .map(t => ({
        id: `jamendo:${t.id}`,
        title: t.name,
        artist: t.artist_name,
        duration: Number(t.duration) || null,
        genre: genre || null,
        mood: mood || null,
        bpm: null, // Jamendo doesn't expose BPM — see src/beatDetection.js for post-download estimation
        energy: null,
        instrumental: t.musicinfo?.vocalinstrumental === 'instrumental',
        popularity: null, // Jamendo doesn't expose a raw play-count field in this response tier
        source: name,
        downloadUrl: t.audiodownload,
        licenseUrl: t.license_ccurl
      }));
  } catch (err) {
    console.warn(`   [Jamendo] Search failed: ${err.response?.status ? `HTTP ${err.response.status}` : err.message}`);
    return [];
  }
}

async function download(track, destPath) {
  if (!track.downloadUrl) return false;
  try {
    const res = await axios.get(track.downloadUrl, { responseType: 'stream', timeout: 60000 });
    await new Promise((resolve, reject) => {
      const w = fs.createWriteStream(destPath);
      res.data.pipe(w);
      w.on('finish', resolve);
      w.on('error', reject);
    });
    return fs.existsSync(destPath) && fs.statSync(destPath).size > 5000;
  } catch (err) {
    console.warn(`   [Jamendo] Download failed for "${track.title}": ${err.message}`);
    return false;
  }
}

module.exports = { name, isAvailable, search, download };
