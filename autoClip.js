require('dotenv').config();
const path = require('path');
const { autoClipFromRecording } = require('./src/autoClipper');

// ─────────────────────────────────────────────────────────────────────────────
// CLI
//   node autoClip.js "C:\recordings\stream1.mp4"
//   node autoClip.js "C:\recordings\stream1.mp4" --clips 8 --duration 40 --mode blur
//   node autoClip.js "C:\recordings\stream1.mp4" --out assets/output/bgmi
// ─────────────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const args = [...argv.slice(2)];

  function pluck(flag, def = null) {
    const i = args.indexOf(flag);
    if (i !== -1 && args[i + 1] !== undefined) {
      const v = args[i + 1];
      args.splice(i, 2);
      return v;
    }
    return def;
  }

  const clips    = Number(pluck('--clips', 5));
  const duration = Number(pluck('--duration', 35));
  const mode     = (pluck('--mode', 'crop') || 'crop').toLowerCase();
  const outDir   = pluck('--out', path.join(process.cwd(), 'assets', 'output'));
  const input    = args.join(' ').trim();

  return { input, clips, duration, mode, outDir };
}

async function main() {
  const { input, clips, duration, mode, outDir } = parseArgs(process.argv);

  if (!input) {
    console.log(
      'Usage: node autoClip.js "path/to/recording.mp4" [--clips 5] [--duration 35] [--mode crop|blur] [--out assets/output]'
    );
    process.exit(1);
  }

  if (!['crop', 'blur'].includes(mode)) {
    console.error(`❌ Unknown --mode "${mode}". Use "crop" or "blur".`);
    process.exit(1);
  }

  try {
    await autoClipFromRecording(input, { clips, duration, mode, outDir });
  } catch (err) {
    console.error(`❌ ${err.message}`);
    process.exit(1);
  }
}

main();
