const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
const ffprobePath = require('ffprobe-static').path;

const { fetchGameplayClips } = require('./fetchGameplay');
const { analyzeClipAudio } = require('./audioAnalysis');
const { analyzeClipMotion } = require('./motionAnalysis');
const { rankCandidates, logRankingSummary } = require('./entertainmentScore');
const { resolveStyle, buildTimeline, renderMontage, buildMontageReport } = require('./montageBuilder');
const { selectMusic } = require('./musicEngine');
const { buildCaptionsAss, escapeFfmpegFilterPath } = require('./captions');

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 1024 * 1024 * 200 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr, stdout }));
      else resolve({ stdout, stderr });
    });
  });
}

async function getAudioDuration(filePath) {
  const { stdout } = await run(ffprobePath, ['-v', 'error', '-print_format', 'json', '-show_format', filePath]);
  return parseFloat(JSON.parse(stdout).format.duration);
}

/**
 * Runs the full Gameplay Montage & Music Intelligence pipeline: fetches a
 * candidate pool via the existing gameplay fetcher, layers real audio/motion
 * analysis on top (two-phase scoring — see config/scoring-weights.json),
 * ranks with the Entertainment Scoring Engine, builds a timeline, selects
 * music, renders with transitions/effects/overlays, and burns captions
 * (compulsory, same as the single-clip pipeline).
 *
 * Independent from gameplay fetching and music selection per the spec —
 * this module is the only place that wires the three together.
 */
async function runMontagePipeline({
  gameNames, category, scriptData, narrationPath, mode, language,
  seriesName, seriesPart, styleName, presetName, workDir, videoPath
}) {
  const games = gameNames.split(',').map(g => g.trim()).filter(Boolean);
  const style = resolveStyle(styleName, presetName);
  const [, maxCount] = style.clipCountRange;
  const poolNeeded = maxCount + 3; // small buffer so scoring has real choices to discriminate between

  console.log(`\n🎮 Gameplay\n\nGame: ${games.join(', ')}\nStyle: ${style.name}${presetName ? ` (preset: ${presetName})` : ''}${category ? `\nCategory: ${category}` : ''}`);

  const rawClips = await fetchGameplayClips(games, path.join(workDir, 'montage-clips'), poolNeeded, category);
  if (rawClips.length < 2) {
    throw new Error(`Only found ${rawClips.length} usable gameplay clip(s) — need at least 2 to build a montage.`);
  }

  // A small manual-clips folder cycled to fill a larger pool request will
  // return the same file path multiple times — dedupe on that BEFORE the
  // expensive audio/motion analysis pass, not after (the entertainment
  // scorer's title-similarity dedup would catch it eventually, but only
  // after wastefully analyzing the same file several times over).
  const seenPaths = new Set();
  const uniqueClips = rawClips.filter(c => (seenPaths.has(c.path) ? false : seenPaths.add(c.path)));
  console.log(`Candidates downloaded: ${rawClips.length}${uniqueClips.length !== rawClips.length ? ` (${uniqueClips.length} unique files)` : ''}`);

  // Two-phase scoring in action: fetchGameplayClips already did cheap
  // metadata-based scoring to pick these; now that they're actually
  // downloaded, run the real (not placeholder) audio + motion analysis on
  // this much smaller set before final montage ranking.
  console.log('Running audio + motion analysis on downloaded clips...');
  const enriched = [];
  for (const clip of uniqueClips) {
    let audioEnergyScore = null, motionScoreValue = null;
    try { audioEnergyScore = (await analyzeClipAudio(clip.path)).energyScore; } catch { /* leave neutral if analysis fails on a bad file */ }
    try { motionScoreValue = (await analyzeClipMotion(clip.path)).motionScore; } catch { /* same */ }
    enriched.push({
      path: clip.path,
      title: clip.title || path.basename(clip.path),
      creator: clip.creator || null,
      detectedCategory: clip.category || null,
      viewCount: clip.viewCount ?? null,
      uploadedAt: clip.uploadedAt ?? null,
      audioEnergyScore, motionScoreValue
    });
  }

  const ranked = rankCandidates(enriched, { targetCategory: category });
  logRankingSummary(ranked, Math.min(maxCount, ranked.length));

  const narrationDuration = await getAudioDuration(narrationPath);
  const timelinePlan = buildTimeline(ranked, style, narrationDuration);

  const musicResult = await selectMusic({
    script: scriptData.script, mode, targetDurationSeconds: narrationDuration
  }).catch(err => { console.warn(`   [Music] Selection failed, continuing without music: ${err.message}`); return null; });

  console.log(`\n🎬 Montage\n\nStyle: ${style.name}\nClips: ${timelinePlan.clipCount}`);

  const rawMontagePath = path.join(workDir, 'montage_raw.mp4');
  const renderResult = await renderMontage(timelinePlan, {
    outputPath: rawMontagePath,
    narrationPath,
    musicPath: musicResult?.localPath || null,
    overlays: { seriesName, episodeNumber: seriesPart, topicName: scriptData.title, showProgressBar: true }
  });

  const avgClipLen = renderResult.clipDetails.reduce((a, c) => a + c.plannedDuration, 0) / renderResult.clipDetails.length;
  console.log(`Transitions: ${renderResult.transitions.filter(t => t.xfade !== null).length}\nAverage Clip Length: ${avgClipLen.toFixed(1)}s\nRender time: ${renderResult.renderTimeSeconds.toFixed(1)}s`);

  // Captions are compulsory for every video (same rule as the single-clip
  // pipeline) — reuse the existing captions module rather than duplicating it.
  const assPath = path.join(workDir, 'montage_captions.ass');
  buildCaptionsAss({
    script: scriptData.script || '', wordTimestamps: null, totalDuration: renderResult.montageVideoDuration,
    mode, language, marginV: 260, outPath: assPath
  });
  const assFilterPath = escapeFfmpegFilterPath(path.resolve(assPath));

  await run(ffmpegPath, [
    '-y', '-i', rawMontagePath,
    '-vf', `subtitles=filename='${assFilterPath}'`,
    '-c:v', 'libx264', '-preset', 'fast', '-crf', '21',
    '-c:a', 'copy',
    '-movflags', '+faststart',
    videoPath
  ]);

  const report = buildMontageReport(style.name, renderResult);
  const reportPath = videoPath.replace(/\.mp4$/, '.montage-report.json');
  fs.writeFileSync(reportPath, JSON.stringify({ ...report, music: musicResult?.metadata || null }, null, 2));

  for (const f of [rawMontagePath, assPath]) { try { fs.unlinkSync(f); } catch {} }

  return { videoPath, reportPath, report, musicUsed: musicResult?.metadata || null, style: style.name };
}

module.exports = { runMontagePipeline };
