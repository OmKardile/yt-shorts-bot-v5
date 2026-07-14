const fs = require('fs');
const path = require('path');

const MUSIC_DIR = path.join(process.cwd(), 'assets', 'music');

/**
 * Background music is intentionally NOT auto-fetched from an external API.
 * Free "royalty-free music" APIs are either unreliable, require attribution
 * you'd need to add manually anyway, or have shaky licensing for monetized
 * YouTube use. The safe approach: drop your own properly-licensed tracks
 * (YouTube Audio Library downloads work great, all free, no attribution
 * needed) into assets/music/, and this picks one at random per video.
 *
 * If the folder is empty or missing, the pipeline just skips music —
 * voiceover + footage only.
 */
function pickRandomMusicTrack() {
  if (!fs.existsSync(MUSIC_DIR)) return null;

  const files = fs.readdirSync(MUSIC_DIR).filter(f => /\.(mp3|wav|m4a)$/i.test(f));
  if (files.length === 0) return null;

  const chosen = files[Math.floor(Math.random() * files.length)];
  const fullPath = path.join(MUSIC_DIR, chosen);
  console.log(`🎵 Using background music: ${chosen}`);
  return fullPath;
}

module.exports = { pickRandomMusicTrack };
