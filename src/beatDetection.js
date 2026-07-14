const { extractRawAudio, computeRmsTimeline } = require('./audioAnalysis');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ── What this actually is ─────────────────────────────────────────────────────
// This is an energy-onset tempo estimator: it finds moments where loudness
// spikes (onsets — typically kicks/snares/transients), measures the time
// gaps between them, and looks for the most common gap (or a simple multiple
// of it) to estimate BPM. This is a real, working technique used in basic
// beat trackers — it is NOT a state-of-the-art beat tracker (no spectral
// flux, no comb-filter tempo estimation, no genre-aware priors), and it will
// do noticeably worse on music with a soft/ambient attack (lofi, ambient)
// than on music with clear percussive hits (electronic, gaming, hyper edit).
// confidence reflects exactly this — low confidence means "don't trust this
// number", and callers should fall back to evenly-spaced cuts when it's low.

const MIN_BPM = 60;
const MAX_BPM = 200;

function findOnsets(rmsTimeline, opts = {}) {
  const { sensitivity = 1.5 } = opts;
  if (rmsTimeline.length < 4) return [];

  const values = rmsTimeline.map(t => t.rms);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  const stdDev = Math.sqrt(variance);
  const threshold = mean + stdDev * sensitivity;

  const onsets = [];
  let lastOnsetTime = -Infinity;
  const minGapSec = 0.2; // avoid re-triggering on the same transient's decay

  for (let i = 1; i < rmsTimeline.length; i++) {
    const rising = rmsTimeline[i].rms > threshold && rmsTimeline[i - 1].rms <= threshold;
    if (rising && rmsTimeline[i].t - lastOnsetTime >= minGapSec) {
      onsets.push(rmsTimeline[i].t);
      lastOnsetTime = rmsTimeline[i].t;
    }
  }
  return onsets;
}

function estimateBpmFromOnsets(onsets) {
  if (onsets.length < 4) return { bpm: null, confidence: 0 };

  const intervals = [];
  for (let i = 1; i < onsets.length; i++) intervals.push(onsets[i] - onsets[i - 1]);

  // Bucket intervals into a coarse histogram (50ms bins) to find the most
  // common inter-onset interval, which usually corresponds to a beat or a
  // simple subdivision of one.
  const binSize = 0.05;
  const bins = {};
  for (const interval of intervals) {
    if (interval <= 0 || interval > 2) continue; // ignore silence gaps / noise
    const bin = Math.round(interval / binSize) * binSize;
    bins[bin] = (bins[bin] || 0) + 1;
  }

  const sortedBins = Object.entries(bins).sort((a, b) => b[1] - a[1]);
  if (!sortedBins.length) return { bpm: null, confidence: 0 };

  const [modeIntervalStr, modeCount] = sortedBins[0];
  const modeInterval = parseFloat(modeIntervalStr);
  let bpm = 60 / modeInterval;

  // Fold into a plausible dance/gaming-music range by doubling/halving —
  // raw onset intervals often land on a half- or double-tempo multiple.
  while (bpm < MIN_BPM) bpm *= 2;
  while (bpm > MAX_BPM) bpm /= 2;

  // Confidence: what fraction of all intervals fell in the winning bin.
  // Low fraction = the onsets weren't very periodic — treat the BPM as
  // unreliable rather than pretending otherwise.
  const confidence = Math.min(1, modeCount / intervals.length);

  return { bpm: Math.round(bpm), confidence };
}

/**
 * Estimates BPM and beat timestamps for a music/audio file.
 * @returns {Promise<{ bpm: number|null, confidence: number, beatTimes: number[], reliable: boolean }>}
 * `reliable` is a simple confidence >= 0.35 cutoff — callers should treat an
 * unreliable result as "beat detection failed" and fall back to even spacing.
 */
async function detectBeats(audioPath, opts = {}) {
  const { sampleRate = 8000, windowSec = 0.05, confidenceThreshold = 0.35 } = opts;
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'beatdetect-'));
  const pcmPath = path.join(workDir, 'audio.pcm');

  try {
    await extractRawAudio(audioPath, pcmPath, sampleRate);
    const buf = fs.readFileSync(pcmPath);
    if (buf.length < 4) return { bpm: null, confidence: 0, beatTimes: [], reliable: false };

    const timeline = computeRmsTimeline(buf, sampleRate, windowSec);
    const onsets = findOnsets(timeline);
    const { bpm, confidence } = estimateBpmFromOnsets(onsets);

    const reliable = bpm != null && confidence >= confidenceThreshold;
    const beatTimes = reliable ? generateBeatGrid(onsets[0] || 0, bpm, timeline[timeline.length - 1]?.t || 0) : [];

    return { bpm, confidence, beatTimes, reliable };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

// Builds an evenly-spaced beat grid from an estimated BPM, anchored to the
// first detected onset (better phase alignment than starting from t=0).
function generateBeatGrid(anchorTime, bpm, totalDuration) {
  const beatInterval = 60 / bpm;
  const beats = [];
  for (let t = anchorTime; t < totalDuration; t += beatInterval) beats.push(t);
  return beats;
}

/**
 * Convenience for the montage builder: returns beat-aligned cut points, or
 * evenly-spaced fallback points if beat detection wasn't reliable — the
 * caller never has to branch on `reliable` itself.
 */
async function getCutPoints(audioPath, targetCutCount, totalDuration) {
  const result = await detectBeats(audioPath);

  if (result.reliable && result.beatTimes.length >= targetCutCount) {
    // Pick evenly-spaced beats from the detected grid rather than every
    // single beat, so cuts land ON a beat without being absurdly frequent.
    const step = result.beatTimes.length / targetCutCount;
    const points = [];
    for (let i = 0; i < targetCutCount; i++) points.push(result.beatTimes[Math.floor(i * step)]);
    return { points, source: 'beat-sync', bpm: result.bpm, confidence: result.confidence };
  }

  // Fallback: evenly spaced, as the spec requires when detection fails/is unreliable.
  const points = [];
  for (let i = 0; i < targetCutCount; i++) points.push((totalDuration / targetCutCount) * i);
  return { points, source: 'even-spacing', bpm: result.bpm, confidence: result.confidence };
}

module.exports = { detectBeats, getCutPoints, findOnsets, estimateBpmFromOnsets };
