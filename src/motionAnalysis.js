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

// Downsample resolution/framerate kept tiny on purpose — we only need a
// coarse motion signal, not visual fidelity, and this keeps analysis fast
// even across a large candidate pool.
const ANALYSIS_WIDTH  = 48;
const ANALYSIS_HEIGHT = 27; // 16:9 at 48px wide
const ANALYSIS_FPS    = 4;

/**
 * Extracts a clip as tiny raw grayscale frames for motion analysis.
 * Returns a Buffer of concatenated WxH single-byte-per-pixel frames.
 */
async function extractGrayscaleFrames(inputPath, opts = {}) {
  const { width = ANALYSIS_WIDTH, height = ANALYSIS_HEIGHT, fps = ANALYSIS_FPS, maxSeconds = 20 } = opts;
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'motionanalysis-'));
  const rawPath = path.join(workDir, 'frames.gray');

  try {
    await execAsync(ffmpegPath, [
      '-y', '-i', inputPath,
      '-t', String(maxSeconds),
      '-vf', `fps=${fps},scale=${width}:${height}`,
      '-pix_fmt', 'gray',
      '-f', 'rawvideo',
      rawPath
    ]);
    const buf = fs.existsSync(rawPath) ? fs.readFileSync(rawPath) : Buffer.alloc(0);
    return { buf, width, height };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

/**
 * Computes per-frame-pair motion (mean absolute pixel difference, 0-255
 * scale) across a clip. This is a genuine frame-difference signal — a
 * real, if simple, motion proxy — not a semantic "what happened" detector.
 * Returns { motionTimeline: [{t, diff}], avgMotion, peakMotion, motionScore }
 */
async function analyzeClipMotion(inputPath, opts = {}) {
  const { width, height, buf } = await extractGrayscaleFrames(inputPath, opts);
  const frameSize = width * height;
  const frameCount = Math.floor(buf.length / frameSize);

  if (frameCount < 2) {
    return { motionTimeline: [], avgMotion: 0, peakMotion: 0, motionScore: 0 };
  }

  const fps = opts.fps || ANALYSIS_FPS;
  const motionTimeline = [];

  for (let f = 1; f < frameCount; f++) {
    const prevStart = (f - 1) * frameSize;
    const currStart = f * frameSize;
    let sumDiff = 0;
    for (let i = 0; i < frameSize; i++) {
      sumDiff += Math.abs(buf[currStart + i] - buf[prevStart + i]);
    }
    const diff = sumDiff / frameSize; // 0-255 scale
    motionTimeline.push({ t: f / fps, diff });
  }

  const diffs = motionTimeline.map(m => m.diff);
  const avgMotion = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  const peakMotion = Math.max(...diffs);

  // Normalise to 0-100. Static gameplay (menus, dialogue) typically sits
  // under ~3-5 mean pixel difference at this resolution; fast action often
  // exceeds 15-20. These thresholds are heuristic, tuned by eyeballing
  // synthetic test clips, not derived from a labeled dataset.
  const motionScore = Math.max(0, Math.min(100, (avgMotion / 20) * 100));

  return { motionTimeline, avgMotion, peakMotion, motionScore };
}

module.exports = { extractGrayscaleFrames, analyzeClipMotion, ANALYSIS_WIDTH, ANALYSIS_HEIGHT, ANALYSIS_FPS };
