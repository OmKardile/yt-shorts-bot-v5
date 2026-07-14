const fs = require('fs');

// Classic fast-paced Shorts caption style — a few words on screen at a time.
const WORDS_PER_CAPTION = 3;

// Configured caption fontSize values in contentModes.js (23-28) were sized
// for some other reference resolution — on a real 1080x1920 canvas that's
// nearly invisible. Scale them up to a size that's actually readable.
const FONT_SCALE = 3;

function stripPunctuation(word) {
  return word.replace(/["'.,!?;:—()]/g, '');
}

/**
 * No voice engine currently returns real per-word timestamps (see
 * generateVoiceover.js — every provider returns wordTimestamps: null), so we
 * estimate timing by distributing total audio duration across words,
 * weighted by character count so longer words get proportionally more time.
 * If a provider ever does return real timestamps, those are used directly
 * instead — see getWordTimings below.
 */
function estimateWordTimings(script, totalDuration) {
  const words = script.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];

  const weights = words.map(w => Math.max(stripPunctuation(w).length, 1) + 1);
  const totalWeight = weights.reduce((a, b) => a + b, 0);

  let t = 0;
  return words.map((word, i) => {
    const dur = (weights[i] / totalWeight) * totalDuration;
    const entry = { word, start: t, end: t + dur };
    t += dur;
    return entry;
  });
}

function getWordTimings(script, wordTimestamps, totalDuration) {
  if (Array.isArray(wordTimestamps) && wordTimestamps.length) return wordTimestamps;
  return estimateWordTimings(script, totalDuration);
}

// Groups words into short on-screen chunks, breaking a little early after
// sentence-ending punctuation so chunks land on natural speech pauses.
function groupIntoLines(wordTimings, maxWords = WORDS_PER_CAPTION) {
  const lines = [];
  let current = [];

  for (const w of wordTimings) {
    current.push(w);
    const endsSentence = /[.!?]$/.test(w.word);
    if (current.length >= maxWords || (endsSentence && current.length >= 2)) {
      lines.push(current);
      current = [];
    }
  }
  if (current.length) lines.push(current);
  return lines;
}

function toAssTime(seconds) {
  const clamped = Math.max(0, seconds);
  const h  = Math.floor(clamped / 3600);
  const m  = Math.floor((clamped % 3600) / 60);
  const s  = Math.floor(clamped % 60);
  const cs = Math.round((clamped - Math.floor(clamped)) * 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function escapeAssText(text) {
  return text.replace(/\{/g, '\\{').replace(/\}/g, '\\}');
}

/**
 * Builds a burned-in-ready .ass subtitle file, styled per content mode
 * (color/outline/size/bold from contentModes.js) and language (font from
 * languages.js), positioned via marginV so captions stay inside the main
 * content area whether the video is full-screen or split-screen.
 *
 * @returns {string} the outPath that was written
 */
function buildCaptionsAss({ script, wordTimestamps, totalDuration, mode, language, marginV, outPath }) {
  const timings = getWordTimings(script, wordTimestamps, totalDuration);
  const lines   = groupIntoLines(timings);

  const { color, outline, fontSize, bold } = mode.caption;
  const fontName = language.captionFont || 'Arial';
  const scaledSize = fontSize * FONT_SCALE;

  const header =
`[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontName},${scaledSize},${color},${color},${outline},&H00000000,${bold ? -1 : 0},0,0,0,100,100,0,0,1,6,0,2,60,60,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const events = lines.map(chunk => {
    const start = chunk[0].start;
    const end   = chunk[chunk.length - 1].end;
    let text = chunk.map(w => w.word).join(' ');
    if (language.uppercaseCaptions) text = text.toUpperCase();
    text = escapeAssText(text);
    return `Dialogue: 0,${toAssTime(start)},${toAssTime(end)},Default,,0,0,0,,${text}`;
  }).join('\n');

  fs.writeFileSync(outPath, header + events + '\n', 'utf8');
  return outPath;
}

// Escapes a filesystem path for safe use inside an ffmpeg filtergraph string.
// Colons separate filter options in ffmpeg's syntax, so a Windows drive
// letter like "C:" must be escaped, and backslashes are normalised to
// forward slashes (ffmpeg accepts these fine on Windows too).
function escapeFfmpegFilterPath(filePath) {
  return filePath.replace(/\\/g, '/').replace(/:/g, '\\:');
}

module.exports = { buildCaptionsAss, escapeFfmpegFilterPath };
