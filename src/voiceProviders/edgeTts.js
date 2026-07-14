const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

function execFileAsync(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, maxBuffer: 1024 * 1024 * 10 }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr, stdout }));
      else resolve({ stdout, stderr });
    });
  });
}

/**
 * On Windows, `pip install edge-tts` often installs the module but doesn't
 * add the `edge-tts` CLI script to PATH. These candidates try common variants
 * in order until one works.
 */
const EDGE_TTS_CANDIDATES = [
  ['edge-tts'],                          // works on Linux/Mac and Windows if PATH is set
  ['python', ['-m', 'edge_tts']],        // Windows: python -m edge_tts
  ['python3', ['-m', 'edge_tts']],       // Linux/Mac alternative
  ['py', ['-m', 'edge_tts']],            // Windows Python Launcher
];

let workingCommand = null; // cached after first successful probe

async function probeEdgeTts(textPath, testOutputPath, voiceArgs) {
  for (const candidate of EDGE_TTS_CANDIDATES) {
    const [cmd, prefix = []] = Array.isArray(candidate[1])
      ? [candidate[0], candidate[1]]
      : [candidate[0], []];

    const args = [...prefix, ...voiceArgs, '--file', textPath, '--write-media', testOutputPath];

    try {
      await execFileAsync(cmd, args);
      return [cmd, prefix]; // found one that works
    } catch (err) {
      const isNotFound = err.code === 'ENOENT' || (err.message || '').toLowerCase().includes('not found');
      if (!isNotFound) throw err; // real error, not a "command not found" — propagate
      // ENOENT = command not on PATH, try next candidate
    }
  }
  throw new Error(
    'edge-tts is not installed or not on PATH.\n' +
    'Fix: open a terminal and run:  pip install edge-tts\n' +
    'Then verify with:              edge-tts --version\n' +
    'The pipeline will fall back to gTTS automatically until edge-tts is available.'
  );
}

async function generate(text, outputPath, mode, language) {
  const voiceConfig = mode.voice.edgeTts[language.key];
  if (!voiceConfig) throw new Error(`No edge-tts voice configured for language "${language.key}"`);

  const tmpDir   = fs.mkdtempSync(path.join(os.tmpdir(), 'yt-shorts-voice-'));
  const textPath = path.join(tmpDir, 'script.txt');
  fs.writeFileSync(textPath, text.replace(/\s+/g, ' ').trim(), 'utf8');

  const voiceArgs = [
    '--voice', voiceConfig.name,
    '--rate',  voiceConfig.rate  || '+0%',
    '--pitch', voiceConfig.pitch || '+0Hz',
  ];

  try {
    // Probe for the working command variant once, then cache it
    if (!workingCommand) {
      workingCommand = await probeEdgeTts(textPath, outputPath, voiceArgs);
    } else {
      const [cmd, prefix] = workingCommand;
      await execFileAsync(cmd, [...prefix, ...voiceArgs, '--file', textPath, '--write-media', outputPath]);
    }
    return { audioPath: outputPath, wordTimestamps: null };
  } finally {
    try { fs.unlinkSync(textPath); } catch {}
    try { fs.rmdirSync(tmpDir);    } catch {}
  }
}

module.exports = { generate };
