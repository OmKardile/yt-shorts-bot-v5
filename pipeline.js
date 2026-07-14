require('dotenv').config();
const path = require('path');
const fs   = require('fs');

const { getMode, listModes, MODES, DEFAULT_MODE }     = require('./src/contentModes');
const { getLanguage, listLanguages, DEFAULT_LANGUAGE } = require('./src/languages');
const { generateScript }                               = require('./src/generateScript');
const { generateVoiceover }                            = require('./src/generateVoiceover');
const { fetchMainClips, fetchAttentionClip }           = require('./src/fetchFootage');
const { fetchGameplayClips }                           = require('./src/fetchGameplay');
const { pickRandomMusicTrack }                         = require('./src/fetchMusic');
const { createVideo, getVideoDimensions }              = require('./src/createVideo');
const { uploadToYoutube }                              = require('./src/uploadYoutube');
const { getTrendingTopicSeed }                         = require('./src/getTrendingTopic');
const { recordTopic }                                  = require('./src/topicHistory');
const { getNextPart, listSeries }                      = require('./src/seriesManager');
const { pickWeightedGame, pickWeightedCategory }        = require('./src/gameplayConfig');
const { runMontagePipeline }                            = require('./src/runMontagePipeline');
const { loadMontageConfig }                              = require('./src/montageBuilder');
const stateSync                                           = require('./src/githubStateSync');

// ─────────────────────────────────────────────────────────────────────────────
// CLI
//   node pipeline.js --mode savage --lang hi "topic"
//   node pipeline.js --mode funny                          ← auto trending
//   node pipeline.js --mode gaming --series "Speed Test" --game "Minecraft"
//   node pipeline.js --game "GTA 5"                        ← gameplay-only run
//   node pipeline.js --game "Minecraft" --category funny   ← request a content mood
//   node pipeline.js                                       ← fully random mode/series/game/category
//   node pipeline.js --no-game "some specific topic"       ← force stock-footage, no random game
//   node pipeline.js --game "Minecraft" --montage                       ← multi-clip montage instead of single clip
//   node pipeline.js --game "Minecraft" --montage --montage-style "Hyper Edit"
//   node pipeline.js --game "Minecraft" --montage --montage-preset gaming-shorts
//   node pipeline.js --list-modes / --list-languages / --list-series
//
// Any of --mode / --series / --game left unspecified gets randomly picked —
// --game uses weighted selection from config/gameplay-config.json (popular
// games show up more often; edit that file to retune, no code changes
// needed). --category (e.g. funny, epic, clutch, horror...) biases which
// kind of gameplay moment gets fetched; if omitted it's picked the same
// weighted way. Use --no-game to opt out of random gameplay footage
// entirely (e.g. when you're passing your own topic and want normal stock
// footage instead).
//
// --montage is OFF by default — omitting it runs the exact same
// single-clip pipeline as before (full backward compatibility). It only
// applies when gameplay footage is in play (--game, explicit or random);
// it's a no-op with stock footage. --montage-style picks a style from
// config/montage.json (random if omitted); --montage-preset picks a named
// preset instead (overrides --montage-style if both are given).
// ─────────────────────────────────────────────────────────────────────────────

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

// Game selection is weighted (config/gameplay-config.json → trendingGames) —
// see pickWeightedGame(). Series stays a simple uniform pick since there's
// no natural "popularity" signal for series names the way there is for games.
const RANDOM_SERIES_POOL = [
  'Gaming Facts', 'Mind-Blowing Facts', 'Savage Roasts', 'Untold Stories',
  'Viral Moments', 'Crime Files', 'Bollywood Drama', 'Tech Truths',
  'History Mysteries', 'World Records', 'Celebrity Secrets', 'Science Shockers',
  'Internet Chaos', 'Sports Legends', 'Money Moves'
];

function parseArgs(argv) {
  const args = [...argv.slice(2)];

  if (args.includes('--list-modes'))     { console.log('\nModes:\n'); listModes().forEach(l => console.log(' ', l)); process.exit(0); }
  if (args.includes('--list-languages')) { console.log('\nLanguages:\n'); listLanguages().forEach(l => console.log(' ', l)); process.exit(0); }
  if (args.includes('--list-montage-styles')) {
    const cfg = loadMontageConfig();
    console.log('\nMontage styles:\n');
    for (const [name, s] of Object.entries(cfg.styles)) {
      console.log(`  ${name.padEnd(14)} clips ${s.clipDurationSeconds[0]}-${s.clipDurationSeconds[1]}s, count ${s.clipCountRange[0]}-${s.clipCountRange[1]}, cuts: ${s.cutFrequency}`);
    }
    console.log('\nPresets:\n');
    for (const [name, p] of Object.entries(cfg.presets)) {
      if (name.startsWith('_')) continue;
      console.log(`  ${name.padEnd(20)} → style: ${p.style}`);
    }
    process.exit(0);
  }
  if (args.includes('--list-series'))    {
    const lines = listSeries();
    if (!lines.length) console.log('No series yet. Use --series "Name" to start one.');
    else { console.log('\nActive series:\n'); lines.forEach(l => console.log(l)); }
    process.exit(0);
  }

  const noGameIdx = args.indexOf('--no-game');
  const noGame = noGameIdx !== -1;
  if (noGame) args.splice(noGameIdx, 1);

  const montageIdx = args.indexOf('--montage');
  const montage = montageIdx !== -1;
  if (montage) args.splice(montageIdx, 1);

  function pluck(flag) {
    const i = args.indexOf(flag);
    if (i !== -1 && args[i + 1]) { const v = args[i + 1]; args.splice(i, 2); return v; }
    return null;
  }

  const modeName  = pluck('--mode')     || process.env.DEFAULT_MODE_OVERRIDE || null; // null → randomised in run()
  const langCode  = pluck('--lang')     || DEFAULT_LANGUAGE;
  const seriesName= pluck('--series')   || null;   // null → randomised in run()
  const gameNames = pluck('--game')     || null;   // e.g. "Minecraft" or "GTA 5,Valorant"; null → maybe randomised in run()
  const category  = pluck('--category') || null;   // e.g. "funny", "clutch"; null → randomised in run() if gameplay is used
  const montageStyle  = pluck('--montage-style')  || null; // null → randomised in runMontagePipeline if --montage is set
  const montagePreset = pluck('--montage-preset') || null;
  const topic     = args.join(' ').trim() || null;

  return { modeName, langCode, topic, seriesName, gameNames, category, noGame, montage, montageStyle, montagePreset };
}

const STANDARD_ASPECT   = 16 / 9;
const ASPECT_TOLERANCE  = 0.12; // anything within this band counts as "standard 16:9"

// The attention-loop filler is only worth adding when the source footage
// ISN'T standard 16:9 — a non-standard aspect crops awkwardly full-screen on
// its own, and the bottom loop clip helps fill the frame naturally. Standard
// 16:9 clips (the common case, including most gameplay recordings) crop
// cleanly full-screen already, so skip the extra clip and layout entirely.
async function needsAttentionFiller(clips) {
  for (const clip of clips) {
    try {
      const { width, height } = await getVideoDimensions(clip.path);
      if (!width || !height) continue;
      const ratio = width / height;
      if (Math.abs(ratio - STANDARD_ASPECT) > ASPECT_TOLERANCE) return true;
    } catch {
      // If a clip can't be probed, don't let it force split-screen on its own
    }
  }
  return false;
}

async function resolveTopic(cliTopic, gameNames) {
  if (cliTopic) return { displayTopic: cliTopic, promptTopic: cliTopic, trendContext: null };

  // No explicit topic, but a game was passed — derive the topic from it
  // instead of requiring a live trend-signal fetch to succeed.
  if (gameNames) {
    const games = gameNames.split(',').map(g => g.trim()).filter(Boolean).join(' / ');
    return {
      displayTopic: `${games} — gameplay highlight`,
      promptTopic:  `Write about a viral moment, surprising fact, or interesting story related to the game "${games}".`,
      trendContext: null
    };
  }

  const seed = await getTrendingTopicSeed();
  return {
    displayTopic: seed.label,
    promptTopic:  'Pick the strongest live topic from the trend context.',
    trendContext: seed.prompt
  };
}

// ─────────────────────────────────────────────────────────────────────────────
async function run() {
  const { modeName: cliMode, langCode, topic: cliTopic, seriesName: cliSeries, gameNames: cliGame, category: cliCategory, noGame, montage, montageStyle, montagePreset } = parseArgs(process.argv);

  // Opt-in only (see src/githubStateSync.js) — a true no-op unless
  // GITHUB_STATE_TOKEN + GITHUB_STATE_REPO are set. Placed after parseArgs
  // (whose --list-* flags exit early) so informational commands don't
  // trigger a needless pull, but before getNextPart() below and before any
  // clip-history lookups, both of which need fresh local state to be useful.
  await stateSync.pullAll();

  const modeAutoPicked = !cliMode;
  const modeName = cliMode || pickRandom(Object.keys(MODES));
  const mode      = getMode(modeName);
  const language  = getLanguage(langCode);

  const seriesAutoPicked = !cliSeries;
  const seriesName = cliSeries || pickRandom(RANDOM_SERIES_POOL);

  // Only auto-pick a random game when one wasn't given AND no explicit topic
  // was either — forcing random gameplay footage onto a topic you typed
  // yourself would mismatch the script content with the visuals. Use
  // --no-game to opt out of gameplay entirely on a fully blank run too.
  // Selection is weighted (config/gameplay-config.json), not uniform — more
  // popular games show up more often.
  const gameAutoPicked = !cliGame && !noGame && !cliTopic;
  const gameNames = cliGame || (gameAutoPicked ? pickWeightedGame() : null);

  // Category only matters when gameplay footage is actually being fetched.
  // Weighted selection, same as games — see config/gameplay-config.json.
  const categoryAutoPicked = !!gameNames && !cliCategory;
  const category = gameNames ? (cliCategory || pickWeightedCategory()) : null;

  // Series part number — resolved before script generation so AI knows which part
  const seriesPart = getNextPart(seriesName);

  const topicSeed = await resolveTopic(cliTopic, gameNames);

  console.log('\n🚀 YouTube Shorts Bot — v3');
  console.log('='.repeat(47));
  console.log(`🎭 Mode     : ${mode.label}${modeAutoPicked ? ' (random)' : ''}`);
  console.log(`🌐 Language : ${language.label}`);
  console.log(`📺 Series   : "${seriesName}" — Part ${seriesPart}${seriesAutoPicked ? ' (random)' : ''}`);
  if (gameNames)   console.log(`🎮 Gameplay : ${gameNames}${gameAutoPicked ? ' (weighted random)' : ''}`);
  if (category)    console.log(`🎯 Category : ${category}${categoryAutoPicked ? ' (weighted random)' : ''}`);
  if (montage && gameNames) console.log(`🎬 Montage  : enabled${montageStyle ? ` (style: ${montageStyle})` : montagePreset ? ` (preset: ${montagePreset})` : ' (random style)'}`);
  else if (montage) console.log(`🎬 Montage  : requested but skipped — montage needs gameplay footage (--game), not stock footage`);
  console.log(`📌 Topic    : "${topicSeed.displayTopic}"\n`);

  const ts      = Date.now();
  const rootDir = process.cwd();
  const workDir = path.join(rootDir, 'assets', 'work', String(ts));
  const outDir  = path.join(rootDir, 'assets', 'output');
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(outDir,  { recursive: true });

  try {
    // 1. Script
    const scriptData = await generateScript(topicSeed.promptTopic, mode, language, {
      trendContext: topicSeed.trendContext,
      seriesName,
      seriesPart,
      gameNames
    });

    // 2. Voiceover (cascade: Typecast → ElevenLabs → Deepgram → edge-tts → gTTS)
    const audioPath   = path.join(workDir, 'voice.mp3');
    const voiceResult = await generateVoiceover(scriptData.script, audioPath, mode, language);

    // 3. Main content — either a full montage (--montage, needs --game) or
    //    the original single-clip-per-slot pipeline (default, unchanged).
    const useMontage = montage && !!gameNames;
    let videoPath, montageResult = null, singleClipInfo = null;

    if (useMontage) {
      const suffix = [seriesName ? `_part${seriesPart}` : '', '_montage'].join('');
      videoPath = path.join(outDir, `short_${mode.key}_${language.key}${suffix}_${ts}.mp4`);

      montageResult = await runMontagePipeline({
        gameNames, category, scriptData,
        narrationPath: audioPath,
        mode, language, seriesName, seriesPart,
        styleName: montageStyle, presetName: montagePreset,
        workDir, videoPath
      });
    } else {
      let mainClips;
      if (gameNames) {
        const games = gameNames.split(',').map(g => g.trim()).filter(Boolean);
        mainClips = await fetchGameplayClips(games, path.join(workDir, 'gameplay'), 4, category);
      } else {
        mainClips = await fetchMainClips(scriptData.searchTerms, path.join(workDir, 'main'), 4);
      }

      // Attention loop filler — only added when the footage isn't standard
      // 16:9 (see needsAttentionFiller above). Applies uniformly to gameplay
      // and stock footage now, instead of a blanket "gameplay = always
      // full-screen" rule.
      const attentionClipPath = (await needsAttentionFiller(mainClips))
        ? await fetchAttentionClip(scriptData.attentionTerms, workDir)
        : null;

      const musicEnabled = (process.env.ENABLE_MUSIC || 'true').toLowerCase() !== 'false';
      const musicPath    = musicEnabled ? pickRandomMusicTrack() : null;

      const suffix = [
        seriesName ? `_part${seriesPart}` : '',
        gameNames  ? '_gameplay'          : ''
      ].join('');
      videoPath = path.join(outDir, `short_${mode.key}_${language.key}${suffix}_${ts}.mp4`);

      await createVideo(mainClips, voiceResult, scriptData, mode, language, musicPath, attentionClipPath, videoPath, workDir);

      singleClipInfo = { attentionClipPath };
    }

    // 7. Upload
    const videoId = await uploadToYoutube(videoPath, {
      ...scriptData,
      language:   language.key,
      seriesName,
      seriesPart,
      gameNames
    });

    // 8. Record topic so it won't repeat
    recordTopic(scriptData.title, scriptData.topicCategory, language.key, mode.key);

    console.log('\n🎉 Pipeline complete!');
    console.log(`📺  https://www.youtube.com/shorts/${videoId}`);
    console.log(`💾  ${videoPath}`);
    console.log(`🎙️  Voice   : ${voiceResult.engineUsed}`);
    if (useMontage) {
      console.log(`🎬  Montage : "${montageResult.style}" style, ${montageResult.report.clipsUsed} clips, ${montageResult.report.transitions} transitions / captions on`);
      if (montageResult.musicUsed) console.log(`🎵  Music   : "${montageResult.musicUsed.title}" (${montageResult.musicUsed.mood}, ${montageResult.musicUsed.bpm || '?'} BPM)`);
      console.log(`📊  Report  : ${montageResult.reportPath}`);
    } else {
      console.log(`🎞️  Layout  : ${singleClipInfo.attentionClipPath ? 'split-screen (content + loop)' : 'full-screen'} / captions on`);
    }
    if (category)    console.log(`🎯  Category: ${category}`);
    if (seriesName) console.log(`📺  Series  : "${seriesName}" Part ${seriesPart} uploaded ✓`);

  } catch (err) {
    console.error('\n❌ Pipeline failed:', err.message);
    process.exitCode = 1;
  } finally {
    // Runs whether the pipeline succeeded or failed — a failure partway
    // through (e.g. upload step) may still have updated clip-history or
    // series numbering earlier on, and that's still worth persisting.
    await stateSync.pushAll();
  }
}

run();
