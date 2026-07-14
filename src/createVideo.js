require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
const ffprobePath = require('ffprobe-static').path;
const { buildCaptionsAss, escapeFfmpegFilterPath } = require('./captions');

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 1024 * 1024 * 100 }, (err, stdout, stderr) => {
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

// Probes a clip's raw dimensions — used by pipeline.js to decide whether the
// attention-loop filler is needed (only for non-16:9 source footage).
async function getVideoDimensions(filePath) {
  const { stdout } = await run(ffprobePath, [
    '-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height',
    '-of', 'json', filePath
  ]);
  const stream = JSON.parse(stdout).streams?.[0] || {};
  return { width: stream.width || 0, height: stream.height || 0 };
}

/**
 * Split-screen layout (the "brainrot" format):
 *   ┌─────────────────────────────┐
 *   │                             │ ← main content (60%, color-graded)
 *   │   Topic-relevant b-roll     │
 *   │                             │
 *   ├─────────────────────────────┤
 *   │  Attention loop (40%)       │ ← satisfying/looping clip, always moving
 *   └─────────────────────────────┘
 * Total: 1080 × 1920 portrait
 *
 * If no attention clip was found, falls back to full-screen main content.
 */
const MAIN_H = 1152;   // 60% of 1920
const LOOP_H = 768;    // 40% of 1920
const WIDTH  = 1080;

// Caption vertical position, measured in px from the bottom of the full
// 1080x1920 canvas (ASS Alignment=2 is bottom-center, MarginV offsets up
// from there). Split-screen needs a bigger margin so captions stay inside
// the top (main) region instead of overlapping the attention loop below it.
const FULL_SCREEN_CAPTION_MARGIN  = 260;
const SPLIT_SCREEN_CAPTION_MARGIN = 920;

async function createVideo(mainClips, voiceResult, metadata, mode, language, musicPath, attentionClipPath, outputPath, workDir) {
  const resolvedWork  = path.resolve(workDir);
  const resolvedVoice = path.resolve(voiceResult.audioPath);
  const resolvedOut   = path.resolve(outputPath);
  const resolvedMusic = musicPath && fs.existsSync(musicPath) ? path.resolve(musicPath) : null;
  const splitScreen   = !!attentionClipPath && fs.existsSync(attentionClipPath);

  const audioDuration = await getDuration(resolvedVoice);
  const layout = splitScreen ? 'split-screen' : 'full-screen';
  console.log(`🎞️  Creating video [${mode.label} / ${language.label} / ${layout} / captions on] (${audioDuration.toFixed(1)}s)...`);
  fs.mkdirSync(resolvedWork, { recursive: true });

  // ── 1. Process main content clips ─────────────────────────────────────────
  const targetH      = splitScreen ? MAIN_H : 1920;
  const clipDuration = audioDuration / mainClips.length;
  const processedPaths = [];

  for (let i = 0; i < mainClips.length; i++) {
    const input  = path.resolve(mainClips[i].path);
    const output = path.join(resolvedWork, `main_${i}.mp4`);
    const vf = `scale=${WIDTH}:${targetH}:force_original_aspect_ratio=increase,crop=${WIDTH}:${targetH},${mode.colorGrade}`;

    await run(ffmpegPath, [
      '-y', '-i', input,
      '-vf', vf,
      '-t', String(clipDuration),
      '-an', '-r', '30',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '22',
      output
    ]);
    processedPaths.push(output);
    console.log(`   ✂️  Clip ${i + 1}/${mainClips.length}`);
  }

  // ── 2. Concatenate main clips (silent) ────────────────────────────────────
  const concatTxt = path.join(resolvedWork, 'concat.txt');
  const concatMain = path.join(resolvedWork, 'main_concat.mp4');
  fs.writeFileSync(concatTxt, processedPaths.map(p => `file '${path.basename(p)}'`).join('\n'));

  await run(ffmpegPath, ['-y', '-f', 'concat', '-safe', '0', '-i', concatTxt, '-c', 'copy', concatMain]);
  console.log('   🔗 Main clips concatenated');

  // ── 3. Build audio mix (voice + optional ducked background music) ─────────
  //    We do this as a separate step so the final mux command stays readable.
  const mixedAudio = path.join(resolvedWork, 'audio_mix.aac');
  if (resolvedMusic) {
    // Mix: voiceover + music at 14% volume, looped and trimmed to voice length
    await run(ffmpegPath, [
      '-y',
      '-i', resolvedVoice,
      '-stream_loop', '-1', '-i', resolvedMusic,
      '-filter_complex',
      `[1:a]volume=0.14,atrim=0:${audioDuration}[music];` +
      `[0:a][music]amix=inputs=2:duration=first:normalize=0[mixed];` +
      `[mixed]alimiter=limit=0.95[aout]`,
      '-map', '[aout]',
      '-c:a', 'aac', '-t', String(audioDuration),
      mixedAudio
    ]);
  } else {
    // Just encode voice to aac for consistent muxing
    await run(ffmpegPath, [
      '-y', '-i', resolvedVoice,
      '-c:a', 'aac', '-t', String(audioDuration), mixedAudio
    ]);
  }
  console.log('   🔊 Audio ready');

  // ── 3b. Captions (always burned in — compulsory for every video) ──────────
  const captionMarginV = splitScreen ? SPLIT_SCREEN_CAPTION_MARGIN : FULL_SCREEN_CAPTION_MARGIN;
  const assPath = path.join(resolvedWork, 'captions.ass');
  buildCaptionsAss({
    script: metadata.script || '',
    wordTimestamps: voiceResult.wordTimestamps,
    totalDuration: audioDuration,
    mode, language,
    marginV: captionMarginV,
    outPath: assPath
  });
  const assFilterPath = escapeFfmpegFilterPath(path.resolve(assPath));
  console.log('   💬 Captions generated');

  // ── 4. Final mux ──────────────────────────────────────────────────────────
  if (splitScreen) {
    // Process attention clip: scale to 1080x768, loop for audio duration
    const attentionProc = path.join(resolvedWork, 'attention.mp4');
    await run(ffmpegPath, [
      '-y',
      '-stream_loop', '-1', '-i', path.resolve(attentionClipPath),
      '-vf', `scale=${WIDTH}:${LOOP_H}:force_original_aspect_ratio=increase,crop=${WIDTH}:${LOOP_H},setpts=PTS-STARTPTS`,
      '-t', String(audioDuration),
      '-an', '-r', '30',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '22',
      attentionProc
    ]);
    console.log('   🎮 Attention clip processed');

    // Stack: main (top, 1080x1152) + attention loop (bottom, 1080x768) = 1080x1920
    // then burn captions on top of the stacked frame.
    await run(ffmpegPath, [
      '-y',
      '-i', concatMain,
      '-i', attentionProc,
      '-i', mixedAudio,
      '-filter_complex', `[0:v][1:v]vstack=inputs=2[stacked];[stacked]subtitles=filename='${assFilterPath}'[vout]`,
      '-map', '[vout]', '-map', '2:a:0',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '22',
      '-c:a', 'copy',
      '-shortest', '-movflags', '+faststart',
      resolvedOut
    ]);
  } else {
    // Full-screen: mux main content + audio, burning captions on top
    await run(ffmpegPath, [
      '-y',
      '-i', concatMain,
      '-i', mixedAudio,
      '-map', '0:v:0', '-map', '1:a:0',
      '-vf', `subtitles=filename='${assFilterPath}'`,
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '22',
      '-c:a', 'copy',
      '-shortest', '-movflags', '+faststart',
      resolvedOut
    ]);
  }

  // ── 5. Cleanup ─────────────────────────────────────────────────────────────
  for (const f of [...processedPaths, concatMain, concatTxt, mixedAudio, assPath]) {
    try { fs.unlinkSync(f); } catch {}
  }

  console.log(`✅ Video ready: ${resolvedOut}`);
  return resolvedOut;
}

module.exports = { createVideo, getVideoDimensions };
