require('dotenv').config();
const fs = require('fs');
const path = require('path');
const axios = require('axios');

// ─── Attention-loop clip pool ─────────────────────────────────────────────────
const ATTENTION_POOL = [
  'satisfying kinetic sand cutting',
  'colorful slime texture close up',
  'soap cutting asmr',
  'glitter art colorful',
  'pressure washing satisfying',
  'cake decorating close up',
  'cooking sizzle pan close up',
  'abstract neon fluid art',
  'marble texture swirl colorful',
  'rain drops water close up',
  'candy making colorful',
  'sand art flowing',
  'domino chain falling',
  'colorful paint mixing',
  'rubiks cube solving close up',
];

async function downloadFile(url, destPath) {
  const stream = await axios.get(url, { responseType: 'stream', timeout: 60000 });
  await new Promise((resolve, reject) => {
    const writer = fs.createWriteStream(destPath);
    stream.data.pipe(writer);
    writer.on('finish', resolve);
    writer.on('error', reject);
  });
}

function pickRandom(arr, n) {
  return [...arr].sort(() => Math.random() - 0.5).slice(0, n);
}

// ─── Source: Pexels ──────────────────────────────────────────────────────────
// KEY CHANGE: maxPerTerm=1 — we take exactly 1 clip per search term so every
// term contributes a visually distinct clip. Old behaviour allowed one term to
// fill all slots, causing 4 clips of "film studio".

async function fetchFromPexels(terms, outputDir, needed, orientation = 'portrait', maxPerTerm = 1) {
  const apiKey = process.env.PEXELS_API_KEY?.trim();
  if (!apiKey) return [];

  const results = [];
  const headers = { Authorization: apiKey };

  for (const term of terms) {
    if (results.length >= needed) break;
    try {
      const res = await axios.get('https://api.pexels.com/videos/search', {
        headers,
        params: { query: term, per_page: 5, orientation, size: 'large' },
        timeout: 15000
      });

      let clipsFromTerm = 0;
      for (const video of res.data.videos || []) {
        if (results.length >= needed || clipsFromTerm >= maxPerTerm) break;

        const file = (video.video_files || [])
          .filter(f => f.file_type === 'video/mp4')
          .sort((a, b) => {
            const ap = a.height > a.width ? -1 : 1;
            const bp = b.height > b.width ? -1 : 1;
            return ap - bp || b.height - a.height;
          })[0];
        if (!file) continue;

        const dest = path.join(outputDir, `pexels_${results.length}.mp4`);
        await downloadFile(file.link, dest);
        results.push({ path: dest, source: 'pexels' });
        clipsFromTerm++;
        console.log(`   [Pexels] ✓ "${term}" → clip ${results.length}`);
      }
    } catch (err) {
      console.warn(`   [Pexels] failed for "${term}": ${err.message.split('\n')[0]}`);
    }
  }
  return results;
}

// ─── Source: Pixabay ─────────────────────────────────────────────────────────

async function fetchFromPixabay(terms, outputDir, needed, maxPerTerm = 1) {
  const apiKey = process.env.PIXABAY_API_KEY?.trim();
  if (!apiKey) return [];

  const results = [];

  for (const term of terms) {
    if (results.length >= needed) break;
    try {
      const res = await axios.get('https://pixabay.com/api/videos/', {
        params: { key: apiKey, q: term, per_page: 5, video_type: 'film', safesearch: true },
        timeout: 15000
      });

      let clipsFromTerm = 0;
      for (const hit of res.data.hits || []) {
        if (results.length >= needed || clipsFromTerm >= maxPerTerm) break;
        const videoUrl = hit.videos?.medium?.url || hit.videos?.small?.url;
        if (!videoUrl) continue;

        const dest = path.join(outputDir, `pixabay_${results.length}.mp4`);
        await downloadFile(videoUrl, dest);
        results.push({ path: dest, source: 'pixabay' });
        clipsFromTerm++;
        console.log(`   [Pixabay] ✓ "${term}" → clip ${results.length}`);
      }
    } catch (err) {
      console.warn(`   [Pixabay] failed for "${term}": ${err.message.split('\n')[0]}`);
    }
  }
  return results;
}

// ─── Source: Coverr ──────────────────────────────────────────────────────────

async function fetchFromCoverr(terms, outputDir, needed, maxPerTerm = 1) {
  const apiKey = process.env.COVERR_API_KEY?.trim();
  if (!apiKey) return [];

  const results = [];

  for (const term of terms) {
    if (results.length >= needed) break;
    try {
      const res = await axios.get('https://api.coverr.co/videos', {
        params: { query: term, urls: true },
        headers: { 'api-key': apiKey },
        timeout: 15000
      });

      let clipsFromTerm = 0;
      for (const hit of res.data.hits || []) {
        if (results.length >= needed || clipsFromTerm >= maxPerTerm) break;
        const url = hit.urls?.mp4;
        if (!url) continue;

        const dest = path.join(outputDir, `coverr_${results.length}.mp4`);
        await downloadFile(url, dest);
        results.push({ path: dest, source: 'coverr' });
        clipsFromTerm++;
        console.log(`   [Coverr] ✓ "${term}" → clip ${results.length}`);
      }
    } catch (err) {
      console.warn(`   [Coverr] failed for "${term}": ${err.message.split('\n')[0]}`);
    }
  }
  return results;
}

// ─── Source: NASA ─────────────────────────────────────────────────────────────

async function fetchFromNASA(terms, outputDir, needed, maxPerTerm = 1) {
  const results = [];

  for (const term of terms) {
    if (results.length >= needed) break;
    try {
      const search = await axios.get('https://images-api.nasa.gov/search', {
        params: { q: term, media_type: 'video', page_size: 5 },
        timeout: 15000
      });

      let clipsFromTerm = 0;
      for (const item of search.data?.collection?.items || []) {
        if (results.length >= needed || clipsFromTerm >= maxPerTerm) break;
        const nasaId = item.data?.[0]?.nasa_id;
        if (!nasaId) continue;

        try {
          const manifest = await axios.get(`https://images-api.nasa.gov/asset/${nasaId}`, { timeout: 10000 });
          const files = manifest.data?.collection?.items?.map(i => i.href) || [];
          const mp4Url = files.find(u => u.endsWith('.mp4') && u.includes('~mobile'));
          if (!mp4Url) continue;

          const dest = path.join(outputDir, `nasa_${results.length}.mp4`);
          await downloadFile(mp4Url, dest);
          results.push({ path: dest, source: 'nasa' });
          clipsFromTerm++;
          console.log(`   [NASA] ✓ "${term}" → clip ${results.length}`);
        } catch { /* skip */ }
      }
    } catch (err) {
      console.warn(`   [NASA] failed for "${term}": ${err.message.split('\n')[0]}`);
    }
  }
  return results;
}

// ─── Manual clips override ────────────────────────────────────────────────────

const MANUAL_CLIPS_DIR = path.join(process.cwd(), 'assets', 'manual-clips');

function getManualClips(needed) {
  if (!fs.existsSync(MANUAL_CLIPS_DIR)) return [];
  const files = fs.readdirSync(MANUAL_CLIPS_DIR)
    .filter(f => /\.(mp4|mov|mkv)$/i.test(f))
    .map(f => ({ path: path.join(MANUAL_CLIPS_DIR, f), source: 'manual' }));
  if (!files.length) return [];
  console.log(`📂 Using ${files.length} manual clip(s) from assets/manual-clips/`);
  const out = [];
  for (let i = 0; i < needed; i++) out.push(files[i % files.length]);
  return out;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Fetches main content clips. Guarantees variety by capping at 1 clip per
 * search term — if a term yields nothing, the next term fills the slot.
 * Cascades: manual-clips → Pexels → Pixabay → Coverr → NASA.
 */
async function fetchMainClips(searchTerms, outputDir, clipsNeeded = 4) {
  console.log('🎬 Fetching main content clips...');
  fs.mkdirSync(outputDir, { recursive: true });

  const manual = getManualClips(clipsNeeded);
  if (manual.length >= clipsNeeded) return manual;

  const clips = [...manual];
  const rem = () => clipsNeeded - clips.length;

  // Pad search terms to cover the needed count (cycle if fewer terms than clips)
  const paddedTerms = [];
  for (let i = 0; i < clipsNeeded; i++) {
    paddedTerms.push(searchTerms[i % searchTerms.length]);
  }

  // Each source gets 1-clip-per-term budget; cascade until full
  if (rem() > 0) clips.push(...await fetchFromPexels(paddedTerms, outputDir, rem(), 'portrait', 1));
  if (rem() > 0) clips.push(...await fetchFromPixabay(paddedTerms, outputDir, rem(), 1));
  if (rem() > 0) clips.push(...await fetchFromCoverr(paddedTerms, outputDir, rem(), 1));

  const nasaKeywords = ['space','nasa','earth','planet','galaxy','astronaut','cosmos','science','nature','universe'];
  if (rem() > 0 && searchTerms.some(t => nasaKeywords.some(k => t.toLowerCase().includes(k)))) {
    clips.push(...await fetchFromNASA(paddedTerms, outputDir, rem(), 1));
  }

  if (!clips.length) throw new Error(
    'No clips fetched from any source. Check API keys in .env, or drop your own clips into assets/manual-clips/'
  );

  console.log(`✅ Got ${clips.length} main clip(s) (${[...new Set(clips.map(c => c.source))].join(', ')})`);
  return clips.slice(0, clipsNeeded);
}

/**
 * Fetches a single attention-loop clip for the bottom 40% split.
 * Uses AI-provided attentionTerms first, then the curated pool.
 * Returns null if all sources fail → createVideo falls back to full-screen.
 */
async function fetchAttentionClip(attentionTerms, outputDir) {
  console.log('🎮 Fetching attention-loop clip...');
  const attDir = path.join(outputDir, 'att');
  fs.mkdirSync(attDir, { recursive: true });

  const terms = [...new Set([...(attentionTerms || []), ...pickRandom(ATTENTION_POOL, 6)])];

  let clips = await fetchFromPixabay(terms, attDir, 1, 1);
  if (!clips.length) clips = await fetchFromPexels(terms, attDir, 1, 'landscape', 1);
  if (!clips.length) clips = await fetchFromCoverr(terms, attDir, 1, 1);

  if (!clips.length) {
    console.warn('   ⚠️  No attention clip found — using full-screen layout');
    return null;
  }

  console.log(`✅ Attention clip ready [${clips[0].source}]`);
  return clips[0].path;
}

module.exports = { fetchMainClips, fetchAttentionClip };
