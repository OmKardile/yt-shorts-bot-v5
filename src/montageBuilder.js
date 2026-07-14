const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
const ffprobePath = require('ffprobe-static').path;

const MONTAGE_CONFIG_PATH = path.join(process.cwd(), 'config', 'montage.json');
const WIDTH = 1080, HEIGHT = 1920;

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 1024 * 1024 * 200 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr, stdout }));
      else resolve({ stdout, stderr });
    });
  });
}

async function getDuration(filePath) {
  const { stdout } = await run(ffprobePath, ['-v', 'error', '-print_format', 'json', '-show_format', filePath]);
  return parseFloat(JSON.parse(stdout).format.duration);
}

const FALLBACK_MONTAGE_CONFIG = {
  defaultClipCountRange: [5, 12],
  styles: {
    Fast: {
      clipDurationSeconds: [3, 7], clipCountRange: [8, 12], transitionDurationSeconds: 0.25,
      transitions: [{ name: 'Hard Cut', xfade: null, weight: 100 }], musicMood: 'electronic', cutFrequency: 'high', effects: []
    }
  },
  presets: {}
};

function loadMontageConfig() {
  try { return { ...FALLBACK_MONTAGE_CONFIG, ...JSON.parse(fs.readFileSync(MONTAGE_CONFIG_PATH, 'utf8')) }; }
  catch { return FALLBACK_MONTAGE_CONFIG; }
}

function pickRandomStyle() {
  const styles = Object.keys(loadMontageConfig().styles);
  return styles[Math.floor(Math.random() * styles.length)];
}

function resolveStyle(styleName, presetName) {
  const cfg = loadMontageConfig();
  if (presetName && cfg.presets[presetName]) {
    const preset = cfg.presets[presetName];
    const base = cfg.styles[preset.style] || cfg.styles[Object.keys(cfg.styles)[0]];
    return { name: preset.style, ...base, ...(preset.overrides || {}) };
  }
  const name = styleName && cfg.styles[styleName] ? styleName : pickRandomStyle();
  return { name, ...cfg.styles[name] };
}

// ── Weighted random pick (shared pattern, local copy to keep this module
// independent of gameplayConfig.js per the "montage builder should be
// independent from gameplay fetching" requirement) ───────────────────────────
function weightedPick(pool) {
  const valid = pool.filter(e => e && Number.isFinite(e.weight) && e.weight > 0);
  if (!valid.length) return null;
  const total = valid.reduce((s, e) => s + e.weight, 0);
  let r = Math.random() * total;
  for (const entry of valid) { r -= entry.weight; if (r <= 0) return entry; }
  return valid[valid.length - 1];
}

// ── 1. Clip selection with visual-variety diversity ───────────────────────────
// True visual similarity (map/biome/weather/camera angle) needs a vision
// model we don't have here. This is a documented, honest proxy: diversity by
// creator + detected category + shared title keywords — avoids picking two
// clips that are both, say, "Minecraft Cave" back to back, without claiming
// to understand what's actually on screen.
function titleKeywordOverlap(a, b) {
  const wordsA = new Set((a || '').toLowerCase().split(/\W+/).filter(w => w.length > 3));
  const wordsB = new Set((b || '').toLowerCase().split(/\W+/).filter(w => w.length > 3));
  if (!wordsA.size || !wordsB.size) return 0;
  let shared = 0;
  for (const w of wordsA) if (wordsB.has(w)) shared++;
  return shared / Math.min(wordsA.size, wordsB.size);
}

function selectClipsForMontage(rankedCandidates, clipCount) {
  const selected = [];
  const pool = [...rankedCandidates];

  while (selected.length < clipCount && pool.length) {
    let bestIdx = 0;
    if (selected.length > 0) {
      const prev = selected[selected.length - 1].candidate;
      let bestPenalizedScore = -Infinity;
      pool.forEach((entry, i) => {
        const c = entry.candidate;
        let penalty = 0;
        if (c.creator && c.creator === prev.creator) penalty += 15;
        if (c.detectedCategory && c.detectedCategory === prev.detectedCategory) penalty += 8;
        penalty += titleKeywordOverlap(c.title, prev.title) * 20;
        const penalizedScore = entry.total - penalty;
        if (penalizedScore > bestPenalizedScore) { bestPenalizedScore = penalizedScore; bestIdx = i; }
      });
    }
    selected.push(pool[bestIdx]);
    pool.splice(bestIdx, 1);
  }
  return selected;
}

// ── 2. Dynamic clip trimming ───────────────────────────────────────────────────
function chooseTrimWindow(sourceDuration, desiredDuration, edgeAvoidFraction = 0.08) {
  const edge = sourceDuration * edgeAvoidFraction;
  const usableStart = edge;
  const usableEnd = Math.max(edge, sourceDuration - edge);
  const usableLength = usableEnd - usableStart;

  if (usableLength <= desiredDuration) {
    const start = Math.max(0, (sourceDuration - desiredDuration) / 2);
    return { start, end: Math.min(sourceDuration, start + desiredDuration) };
  }

  const maxStart = usableEnd - desiredDuration;
  const start = usableStart + Math.random() * (maxStart - usableStart);
  return { start, end: start + desiredDuration };
}

// ── 3. Timeline generation ─────────────────────────────────────────────────────
function buildTimeline(scoredClips, style, availableDuration) {
  const [minCount, maxCount] = style.clipCountRange || [5, 8];
  const clipCount = Math.min(scoredClips.length, minCount + Math.floor(Math.random() * (maxCount - minCount + 1)));
  const selected = selectClipsForMontage(scoredClips, clipCount);

  const [minDur, maxDur] = style.clipDurationSeconds;
  const transitionDuration = style.transitionDurationSeconds || 0.5;

  let rawDurations = selected.map(() => minDur + Math.random() * (maxDur - minDur));
  const rawTotal = rawDurations.reduce((a, b) => a + b, 0) - transitionDuration * (selected.length - 1);
  const scaleFactor = rawTotal > 0 ? availableDuration / rawTotal : 1;
  rawDurations = rawDurations.map(d => Math.max(minDur, Math.min(maxDur, d * scaleFactor)));

  const timeline = selected.map((entry, i) => ({
    candidate: entry.candidate,
    score: entry.total,
    category: entry.detectedCategory,
    plannedDuration: rawDurations[i]
  }));

  return { timeline, transitionDuration, clipCount: selected.length, style };
}

// ── 4. Transition planning ─────────────────────────────────────────────────────
function planTransitions(junctionCount, style) {
  const plans = [];
  for (let i = 0; i < junctionCount; i++) {
    const picked = weightedPick(style.transitions) || { name: 'Hard Cut', xfade: null };
    plans.push(picked);
  }
  return plans;
}

// ── 5. Effects selection (per clip, style-weighted) ───────────────────────────
function planEffects(clipCount, style) {
  const effects = (style.effects || []).filter(e => e.implemented);
  return Array.from({ length: clipCount }, () => {
    const picked = weightedPick(effects);
    return picked ? picked.name : null;
  });
}

const RENDER_FPS = 30;

// ── ffmpeg filter fragments for implemented effects ───────────────────────────
function effectFilterFragment(effectName, clipDuration) {
  switch (effectName) {
    case 'Vignette':
      return 'vignette=PI/4';
    case 'Letterboxing':
      return `scale=${WIDTH}:${Math.round(HEIGHT * 0.78)},pad=${WIDTH}:${HEIGHT}:0:${Math.round(HEIGHT * 0.11)}:black`;
    case 'Zoom Punch': {
      const frames = Math.max(2, Math.round(clipDuration * RENDER_FPS));
      return `zoompan=z='min(zoom+0.0025,1.15)':d=${frames}:s=${WIDTH}x${HEIGHT}:fps=${RENDER_FPS}`;
    }
    case 'Chromatic Aberration':
      return 'rgbashift=rh=4:bh=-4';
    case 'Freeze Frame':
      return 'tpad=stop_mode=clone:stop_duration=0.6';
    default:
      return null;
  }
}

// drawtext normally resolves a font BY NAME via fontconfig — but fontconfig
// is frequently unconfigured on Windows (exactly the "Cannot load default
// config file" warning ffmpeg-static throws there), which can leave overlay
// text rendering with a broken or fallback font. Pointing drawtext straight
// at a font FILE sidesteps fontconfig entirely. Arial ships with every
// Windows install, so this is a safe default there; Linux/Mac typically
// have working fontconfig already, so we leave drawtext's default behavior
// alone on those platforms rather than guessing at a path that may not exist.
function getDefaultFontFileArg() {
  if (process.platform === 'win32') {
    return `fontfile='C\\:/Windows/Fonts/arial.ttf':`;
  }
  return '';
}

// For drawtext TEXT content (as opposed to path-type options like
// fontfile=), single quotes alone already protect a colon from being
// misread as a filter-option separator — backslash-escaping it ON TOP of
// that renders a literal, visible backslash character on screen (verified:
// "GTA 6: The Truth" would show as "GTA 6\: The Truth" in the final video).
// Only backslashes and single quotes in the text itself need escaping here.
function escapeDrawtext(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

// ── 6. FFmpeg rendering ────────────────────────────────────────────────────────
async function renderMontage(timelinePlan, opts) {
  const {
    outputPath, narrationPath, musicPath,
    overlays = {},
    audioMixing = { musicVolumeDb: -18, duckedVolumeDb: -28, fadeInSeconds: 1.5, fadeOutSeconds: 2.0 }
  } = opts;

  const { timeline, transitionDuration, style } = timelinePlan;
  const n = timeline.length;
  const transitions = planTransitions(n - 1, style);
  const effectsPerClip = planEffects(n, style);

  const inputArgs = [];
  const perClipFilters = [];

  for (let i = 0; i < n; i++) {
    const clip = timeline[i];
    const srcDuration = await getDuration(clip.candidate.path);
    const { start } = chooseTrimWindow(srcDuration, clip.plannedDuration);
    clip.trimStart = start;
    clip.trimEnd = start + clip.plannedDuration;

    inputArgs.push('-ss', String(Math.max(0, start)), '-t', String(clip.plannedDuration), '-i', clip.candidate.path);

    const effect = effectsPerClip[i];
    const effectFrag = effect ? effectFilterFragment(effect, clip.plannedDuration) : null;
    clip.effectApplied = effect;

    const baseScale = `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase,crop=${WIDTH}:${HEIGHT},fps=${RENDER_FPS}`;
    const chain = effectFrag ? `${baseScale},${effectFrag}` : baseScale;
    perClipFilters.push(`[${i}:v]${chain},setpts=PTS-STARTPTS[v${i}]`);
  }

  let filterComplex = perClipFilters.join(';') + ';';
  let lastLabel = 'v0';
  let cumulative = timeline[0].plannedDuration;

  for (let i = 1; i < n; i++) {
    const t = transitions[i - 1];
    const nextLabel = `v${i}`;
    const outLabel = i === n - 1 ? 'vout' : `vx${i}`;
    const xfadeType = t.xfade || 'fade';
    const dur = t.xfade === null ? Math.min(0.08, transitionDuration) : transitionDuration;
    const offset = Math.max(0, cumulative - dur);

    filterComplex += `[${lastLabel}][${nextLabel}]xfade=transition=${xfadeType}:duration=${dur.toFixed(3)}:offset=${offset.toFixed(3)}[${outLabel}];`;
    cumulative = cumulative + timeline[i].plannedDuration - dur;
    lastLabel = outLabel;
  }

  const montageVideoDuration = cumulative;

  const drawtextFrags = [];
  const fontFileArg = getDefaultFontFileArg();
  if (overlays.seriesName) {
    drawtextFrags.push(`drawtext=${fontFileArg}text='${escapeDrawtext(overlays.seriesName)}${overlays.episodeNumber ? ` - Part ${overlays.episodeNumber}` : ''}':fontcolor=white:fontsize=42:x=40:y=60:box=1:boxcolor=black@0.4:boxborderw=12`);
  }
  if (overlays.topicName) {
    drawtextFrags.push(`drawtext=${fontFileArg}text='${escapeDrawtext(overlays.topicName)}':fontcolor=white:fontsize=32:x=40:y=140:box=1:boxcolor=black@0.3:boxborderw=8`);
  }
  if (overlays.showProgressBar) {
    drawtextFrags.push(`drawbox=x=0:y=ih-8:w='iw*t/${montageVideoDuration.toFixed(2)}':h=8:color=white@0.8:t=fill`);
  }

  if (drawtextFrags.length) {
    filterComplex += `[vout]${drawtextFrags.join(',')}[voutlabeled];`;
    lastLabel = 'voutlabeled';
  }

  const narrationInputIdx = n;
  inputArgs.push('-i', narrationPath);
  let audioOutLabel = `${narrationInputIdx}:a`;
  let audioIsFilterLabel = false;

  if (musicPath) {
    const musicInputIdx = n + 1;
    inputArgs.push('-stream_loop', '-1', '-i', musicPath);

    const { musicVolumeDb, fadeInSeconds, fadeOutSeconds } = audioMixing;
    filterComplex +=
      `[${musicInputIdx}:a]atrim=0:${montageVideoDuration.toFixed(2)},volume=${musicVolumeDb}dB,` +
      `afade=t=in:st=0:d=${fadeInSeconds},afade=t=out:st=${Math.max(0, montageVideoDuration - fadeOutSeconds).toFixed(2)}:d=${fadeOutSeconds}[music];` +
      `[music][${narrationInputIdx}:a]sidechaincompress=threshold=0.05:ratio=8:attack=150:release=400:makeup=1[ducked];` +
      `[ducked][${narrationInputIdx}:a]amix=inputs=2:duration=first:weights=1 1[aout];`;
    audioOutLabel = 'aout';
    audioIsFilterLabel = true;
  }

  filterComplex = filterComplex.replace(/;$/, '');

  const args = [
    '-y', ...inputArgs,
    '-filter_complex', filterComplex,
    '-map', `[${lastLabel}]`, '-map', audioIsFilterLabel ? `[${audioOutLabel}]` : audioOutLabel,
    '-c:v', 'libx264', '-preset', 'fast', '-crf', '21',
    '-c:a', 'aac',
    '-t', String(montageVideoDuration),
    '-movflags', '+faststart',
    outputPath
  ];

  const startTime = Date.now();
  await run(ffmpegPath, args);
  const renderTimeSeconds = (Date.now() - startTime) / 1000;

  return {
    outputPath, montageVideoDuration, transitions, effectsPerClip, renderTimeSeconds,
    clipDetails: timeline.map((c, i) => ({
      title: c.candidate.title, score: c.score, category: c.category,
      plannedDuration: c.plannedDuration, trimStart: c.trimStart, trimEnd: c.trimEnd,
      transitionAfter: i < n - 1 ? transitions[i].name : null,
      effect: effectsPerClip[i]
    }))
  };
}

// ── 7. Montage report export ───────────────────────────────────────────────────
function buildMontageReport(styleName, renderResult) {
  return {
    style: styleName,
    clipsUsed: renderResult.clipDetails.length,
    averageClipLength: +(renderResult.clipDetails.reduce((a, c) => a + c.plannedDuration, 0) / renderResult.clipDetails.length).toFixed(2),
    transitions: renderResult.transitions.filter(t => t.xfade !== null).length,
    effectsApplied: renderResult.effectsPerClip.filter(Boolean).length,
    renderTime: `${renderResult.renderTimeSeconds.toFixed(1)}s`,
    clips: renderResult.clipDetails
  };
}

module.exports = {
  loadMontageConfig, resolveStyle, pickRandomStyle,
  buildTimeline, selectClipsForMontage, chooseTrimWindow,
  planTransitions, planEffects, renderMontage, buildMontageReport,
  weightedPick, titleKeywordOverlap
};
