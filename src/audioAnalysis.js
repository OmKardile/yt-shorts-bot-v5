const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const ffmpegPath = require('ffmpeg-static');

function execAsync(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 1024 * 1024 * 100 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr, stdout }));
      else resolve({ stdout, stderr });
    });
  });
}

// Extracts mono, low-samplerate raw PCM — small and fast, plenty of
// resolution for energy/loudness analysis, and trivial to parse in plain JS
// without scraping ffmpeg's text filter output.
async function extractRawAudio(inputPath, pcmPath, sampleRate = 8000) {
  await execAsync(ffmpegPath, [
    '-y', '-i', inputPath,
    '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 's16le',
    pcmPath
  ]);
}

/**
 * Computes an RMS-based loudness timeline from raw 16-bit PCM.
 * Returns [{ t: seconds, rms: 0-32768ish }]
 */
function computeRmsTimeline(pcmBuffer, sampleRate, windowSec = 0.5) {
  const totalSamples = Math.floor(pcmBuffer.length / 2);
  const samplesPerWindow = Math.floor(sampleRate * windowSec);
  const timeline = [];

  for (let start = 0; start < totalSamples; start += samplesPerWindow) {
    const end = Math.min(start + samplesPerWindow, totalSamples);
    let sumSquares = 0;
    for (let s = start; s < end; s++) {
      const sample = pcmBuffer.readInt16LE(s * 2);
      sumSquares += sample * sample;
    }
    const rms = Math.sqrt(sumSquares / Math.max(1, end - start));
    timeline.push({ t: start / sampleRate, rms });
  }
  return timeline;
}

/**
 * Full audio-energy analysis of a downloaded clip. Real signal analysis —
 * not a placeholder. Returns:
 *   - avgRms, peakRms       : overall loudness stats (16-bit PCM scale, 0-32768)
 *   - silencePercent        : fraction of windows below a near-silence threshold
 *   - dynamicRange          : peakRms - avgRms (louder swings = more "energy")
 *   - energyScore           : 0-100 normalised composite for use in scoring
 *   - rmsTimeline           : the raw per-window data, for beat detection reuse
 */
async function analyzeClipAudio(inputPath, opts = {}) {
  const { sampleRate = 8000, windowSec = 0.5, silenceThreshold = 300 } = opts;
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'audioanalysis-'));
  const pcmPath = path.join(workDir, 'audio.pcm');

  try {
    await extractRawAudio(inputPath, pcmPath, sampleRate);
    const buf = fs.readFileSync(pcmPath);
    if (buf.length < 4) {
      return { avgRms: 0, peakRms: 0, silencePercent: 1, dynamicRange: 0, energyScore: 0, rmsTimeline: [] };
    }

    const timeline = computeRmsTimeline(buf, sampleRate, windowSec);
    if (!timeline.length) {
      return { avgRms: 0, peakRms: 0, silencePercent: 1, dynamicRange: 0, energyScore: 0, rmsTimeline: [] };
    }

    const rmsValues = timeline.map(t => t.rms);
    const avgRms = rmsValues.reduce((a, b) => a + b, 0) / rmsValues.length;
    const peakRms = Math.max(...rmsValues);
    const silentWindows = rmsValues.filter(r => r < silenceThreshold).length;
    const silencePercent = silentWindows / rmsValues.length;
    const dynamicRange = peakRms - avgRms;

    // Normalise into a 0-100 score: louder average + wider dynamic range +
    // less silence = higher energy. 32768 is the max possible for 16-bit PCM;
    // real gameplay audio rarely approaches that, so we scale generously.
    const loudnessComponent = Math.min(1, avgRms / 6000) * 60;
    const dynamicComponent  = Math.min(1, dynamicRange / 6000) * 25;
    const silencePenalty    = silencePercent * 25;
    const energyScore = Math.max(0, Math.min(100, loudnessComponent + dynamicComponent + 15 - silencePenalty));

    return { avgRms, peakRms, silencePercent, dynamicRange, energyScore, rmsTimeline: timeline };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

module.exports = { extractRawAudio, computeRmsTimeline, analyzeClipAudio };
