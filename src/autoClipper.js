require('dotenv').config();
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
const ffprobePath = require('ffprobe-static').path;

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 1024 * 1024 * 200 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || stdout || err.message));
      else resolve({ stdout, stderr });
    });
  });
}

async function getDuration(filePath) {
  const { stdout } = await run(ffprobePath, [
    '-v', 'error', '-print_format', 'json', '-show_format', filePath
  ]);
  return parseFloat(JSON.parse(stdout).format.duration);
}

function formatTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

// ── 1. Audio extraction ───────────────────────────────────────────────────────
// Pull mono, low-samplerate raw PCM — small file, plenty of resolution for a
// loudness timeline, and trivial to parse in plain JS (no ffmpeg log-scraping).
async function extractRawAudio(inputPath, pcmPath, sampleRate) {
  await run(ffmpegPath, [
    '-y', '-i', inputPath,
    '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 's16le',
    pcmPath
  ]);
}

// ── 2. Loudness timeline ──────────────────────────────────────────────────────
function computeLoudnessTimeline(pcmPath, sampleRate, windowSec) {
  const buf = fs.readFileSync(pcmPath);
  const totalSamples = Math.floor(buf.length / 2); // 16-bit = 2 bytes/sample
  const samplesPerWindow = Math.floor(sampleRate * windowSec);
  const timeline = [];

  for (let start = 0; start < totalSamples; start += samplesPerWindow) {
    const end = Math.min(start + samplesPerWindow, totalSamples);
    let sumSquares = 0;
    for (let s = start; s < end; s++) {
      const sample = buf.readInt16LE(s * 2);
      sumSquares += sample * sample;
    }
    const rms = Math.sqrt(sumSquares / Math.max(1, end - start));
    timeline.push({ t: start / sampleRate, rms });
  }
  return timeline;
}

// ── 3. Peak selection ─────────────────────────────────────────────────────────
// Greedy: take the loudest window, then the next loudest that's at least
// minGapSec away, and so on — spreads highlights across the recording instead
// of picking 5 near-identical moments from one long scream.
function selectHighlightCenters(timeline, { count, minGapSec, edgeBufferSec }) {
  if (!timeline.length) return [];
  const totalDuration = timeline[timeline.length - 1].t;

  const candidates = timeline
    .filter(p => p.t > edgeBufferSec && p.t < totalDuration - edgeBufferSec)
    .sort((a, b) => b.rms - a.rms);

  const picked = [];
  for (const c of candidates) {
    if (picked.every(p => Math.abs(p.t - c.t) >= minGapSec)) {
      picked.push(c);
      if (picked.length >= count) break;
    }
  }
  return picked.sort((a, b) => a.t - b.t).map(p => p.t);
}

// ── 4. Cut + reframe in one pass ──────────────────────────────────────────────
async function cutAndReframe(inputPath, startSec, durationSec, outPath, mode) {
  const safeStart = Math.max(0, startSec);

  if (mode === 'blur') {
    const filter =
      `[0:v]split=2[bg][fg];` +
      `[bg]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=20[bgblur];` +
      `[fg]scale=1080:-2:force_original_aspect_ratio=decrease[fgscaled];` +
      `[bgblur][fgscaled]overlay=(1080-w)/2:(1920-h)/2[vout]`;

    await run(ffmpegPath, [
      '-y', '-ss', String(safeStart), '-i', inputPath, '-t', String(durationSec),
      '-filter_complex', filter,
      '-map', '[vout]', '-map', '0:a:0?',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '20',
      '-c:a', 'aac', '-movflags', '+faststart',
      outPath
    ]);
  } else {
    // Hard center-crop, fills the whole 1080x1920 frame.
    await run(ffmpegPath, [
      '-y', '-ss', String(safeStart), '-i', inputPath, '-t', String(durationSec),
      '-vf', 'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '20',
      '-c:a', 'aac', '-movflags', '+faststart',
      outPath
    ]);
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────
/**
 * @param {string} inputPath - path to the long recording
 * @param {object} opts
 *   clips       - how many shorts to generate (default 5)
 *   duration    - length of each clip in seconds (default 35)
 *   mode        - 'crop' (fill frame, default) or 'blur' (letterbox w/ blurred bg)
 *   outDir      - output directory (default ./assets/output)
 *   minGapSec   - minimum spacing between picked highlights (default duration*1.3)
 *   sampleRate  - PCM sample rate used for loudness analysis (default 8000)
 *   windowSec   - loudness window size in seconds (default 1)
 */
async function autoClipFromRecording(inputPath, opts = {}) {
  const {
    clips = 5,
    duration = 35,
    mode = 'crop',
    outDir = path.join(process.cwd(), 'assets', 'output'),
    minGapSec,
    sampleRate = 8000,
    windowSec = 1
  } = opts;

  if (!fs.existsSync(inputPath)) throw new Error(`Input file not found: ${inputPath}`);
  fs.mkdirSync(outDir, { recursive: true });

  const totalDuration = await getDuration(inputPath);
  console.log(`🎬 Analyzing "${path.basename(inputPath)}" (${(totalDuration / 60).toFixed(1)} min)...`);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoclip-'));
  const pcmPath = path.join(workDir, 'audio.pcm');

  try {
    await extractRawAudio(inputPath, pcmPath, sampleRate);
    const timeline = computeLoudnessTimeline(pcmPath, sampleRate, windowSec);

    const gap = minGapSec ?? Math.max(duration * 1.3, 30);
    const edgeBuffer = duration / 2 + 3;
    const centers = selectHighlightCenters(timeline, { count: clips, minGapSec: gap, edgeBufferSec: edgeBuffer });

    if (!centers.length) {
      throw new Error(
        'Could not detect any highlight moments. The recording may be too short for the requested ' +
        'clip duration/count, or the audio may be near-silent throughout. Try a shorter --duration or fewer --clips.'
      );
    }

    console.log(`🔥 ${centers.length} highlight moment(s): ${centers.map(formatTime).join(', ')}`);

    const outputs = [];
    for (let i = 0; i < centers.length; i++) {
      const center = centers[i];
      const start = Math.max(0, center - duration / 2);
      const outPath = path.join(outDir, `${path.parse(inputPath).name}_highlight${i + 1}.mp4`);
      console.log(`   ✂️  Clip ${i + 1}/${centers.length} @ ${formatTime(center)} → ${path.basename(outPath)}`);
      await cutAndReframe(inputPath, start, duration, outPath, mode);
      outputs.push(outPath);
    }

    console.log(`✅ ${outputs.length} short(s) saved to ${outDir}`);
    return outputs;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

module.exports = { autoClipFromRecording };
