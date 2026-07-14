const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const PROJECT_ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(__dirname, 'public');
const RUNS_DIR = path.join(PROJECT_ROOT, 'assets', 'dashboard-runs');
const RUNS_INDEX_PATH = path.join(RUNS_DIR, 'index.json');
// Render (and most PaaS hosts) inject PORT and expect the app to bind to
// it — DASHBOARD_PORT stays as the local-dev override so `npm run dashboard`
// on your own machine behaves exactly as before.
const PORT = Number(process.env.PORT) || Number(process.env.DASHBOARD_PORT) || 4545;

// Optional access gate. Off by default (undefined) so local `npm run
// dashboard` needs zero setup, same as before this existed. Once deployed
// somewhere with a public URL, this dashboard can trigger real YouTube
// uploads and burn through paid API quotas (Gemini/ElevenLabs/etc) — set
// DASHBOARD_PASSWORD as an env var on the host to require it.
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || null;
const IS_LIKELY_CLOUD = !!process.env.PORT; // Render (and similar) always set this; local dev normally doesn't

if (IS_LIKELY_CLOUD && !DASHBOARD_PASSWORD) {
  console.warn(
    '\n⚠️   PORT is set (looks like a cloud deploy) but DASHBOARD_PASSWORD is not.\n' +
    '    This dashboard is about to be reachable on a public URL with NO password —\n' +
    '    anyone with the link can trigger runs, burn your API quota, and upload to\n' +
    '    your YouTube channel. Set DASHBOARD_PASSWORD as an environment variable.\n'
  );
}

function checkAuth(req) {
  if (!DASHBOARD_PASSWORD) return true; // gate disabled — local dev default
  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ')) return false;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const [, pass] = decoded.split(':'); // username is ignored, only the password matters
  return pass === DASHBOARD_PASSWORD;
}
const MAX_BUFFERED_LINES = 4000; // per active run, in memory

fs.mkdirSync(RUNS_DIR, { recursive: true });

// ── Run registry ────────────────────────────────────────────────────────────
// One run at a time by design — this drives real ffmpeg encodes and network
// calls; letting two run concurrently on one machine would just make both
// slower and risks colliding on shared work directories.
let runs = loadRunsIndex();
let activeRun = null; // { record, proc, lines: string[] }

function loadRunsIndex() {
  try { return JSON.parse(fs.readFileSync(RUNS_INDEX_PATH, 'utf8')); }
  catch { return []; }
}

function saveRunsIndex() {
  // Keep the persisted index light — full logs live in per-run .log files,
  // not here.
  const trimmed = runs.slice(0, 200).map(r => ({ ...r }));
  fs.writeFileSync(RUNS_INDEX_PATH, JSON.stringify(trimmed, null, 2), 'utf8');
}

// Stage detection is just regex matching against pipeline.js's own console
// output — no instrumentation of the pipeline code needed, so this stays
// accurate automatically as long as the log lines below don't change.
const STAGE_MARKERS = [
  [/📝 Generating/, 'script'],
  [/✅ Script generated/, 'script'],
  [/🎙️\s*Generating voiceover/, 'voiceover'],
  [/✅ Voiceover generated/, 'voiceover'],
  [/🎮 Fetching gameplay/, 'gameplay'],
  [/Running audio \+ motion analysis/, 'analysis'],
  [/🎵 Music/, 'music'],
  [/🎬 Montage/, 'render'],
  [/🎞️\s*Creating video/, 'render'],
  [/💬 Captions generated/, 'captions'],
  [/📤 Uploading to YouTube/, 'upload'],
  [/🎉 Pipeline complete/, 'done'],
  [/❌ Pipeline failed/, 'failed']
];

function detectStage(line) {
  for (const [re, stage] of STAGE_MARKERS) if (re.test(line)) return stage;
  return null;
}

function buildArgs(opts) {
  const args = [];
  if (opts.mode) args.push('--mode', String(opts.mode));
  if (opts.lang) args.push('--lang', String(opts.lang));
  if (opts.series) args.push('--series', String(opts.series));
  if (opts.game) args.push('--game', String(opts.game));
  if (opts.noGame) args.push('--no-game');
  if (opts.category) args.push('--category', String(opts.category));
  if (opts.montage) args.push('--montage');
  if (opts.montageStyle) args.push('--montage-style', String(opts.montageStyle));
  if (opts.montagePreset) args.push('--montage-preset', String(opts.montagePreset));
  if (opts.topic && opts.topic.trim()) args.push(opts.topic.trim());
  return args;
}

function startRun(opts) {
  if (activeRun) {
    const err = new Error('A run is already in progress');
    err.code = 'RUN_ACTIVE';
    throw err;
  }

  const id = `${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
  const args = buildArgs(opts);
  const logPath = path.join(RUNS_DIR, `${id}.log`);
  const logStream = fs.createWriteStream(logPath, { flags: 'a' });

  const record = {
    id,
    startedAt: Date.now(),
    endedAt: null,
    status: 'running',
    stage: 'starting',
    args,
    cmdDisplay: `node pipeline.js ${args.map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`,
    logFile: `${id}.log`
  };

  let proc;
  try {
    proc = spawn('node', ['pipeline.js', ...args], { cwd: PROJECT_ROOT, shell: false });
  } catch (err) {
    logStream.end();
    record.status = 'failed';
    record.stage = 'failed';
    record.endedAt = Date.now();
    runs.unshift(record);
    saveRunsIndex();
    throw err;
  }

  runs.unshift(record);
  saveRunsIndex();
  activeRun = { record, proc, lines: [] };

  const onData = (chunk) => {
    const text = chunk.toString();
    logStream.write(text);
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      activeRun.lines.push(line);
      if (activeRun.lines.length > MAX_BUFFERED_LINES) activeRun.lines.shift();
      const stage = detectStage(line);
      if (stage) record.stage = stage;
    }
  };

  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);

  proc.on('close', (code) => {
    logStream.end();
    // stopRun() already finalized this record's status synchronously before
    // killing the process — the close event still fires afterward (async),
    // and without this check it would clobber 'stopped' with 'failed' (a
    // killed process rarely exits with code 0).
    if (record.status !== 'stopped') {
      record.status = code === 0 && record.stage !== 'failed' ? 'success' : 'failed';
    }
    record.endedAt = record.endedAt || Date.now();
    saveRunsIndex();
    activeRun = null;
  });

  proc.on('error', (err) => {
    logStream.write(`\n[dashboard] Failed to start process: ${err.message}\n`);
    record.status = 'failed';
    record.stage = 'failed';
    record.endedAt = Date.now();
    saveRunsIndex();
    activeRun = null;
  });

  return record;
}

function stopRun(id) {
  if (!activeRun || activeRun.record.id !== id) return false;
  activeRun.proc.kill();
  activeRun.record.status = 'stopped';
  activeRun.record.stage = 'failed';
  activeRun.record.endedAt = Date.now();
  saveRunsIndex();
  activeRun = null;
  return true;
}

function readRunLog(id, sinceIndex) {
  if (activeRun && activeRun.record.id === id) {
    return activeRun.lines.slice(sinceIndex);
  }
  const logPath = path.join(RUNS_DIR, `${id}.log`);
  try {
    const all = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
    return all.slice(sinceIndex);
  } catch {
    return [];
  }
}

// ── Config sourced live from the real project modules ────────────────────────
// so the dashboard never drifts out of sync with config/*.json edits.
function getConfigSnapshot() {
  // Cleared from require cache each request — config files are meant to be
  // hand-edited while the dashboard is running, and the underlying loaders
  // cache in-memory, so without this a running dashboard would show stale
  // options after someone edits config/gameplay-config.json.
  for (const mod of ['../src/contentModes', '../src/languages', '../src/gameplayConfig', '../src/montageBuilder', '../src/seriesManager']) {
    delete require.cache[require.resolve(mod)];
  }
  const { MODES } = require('../src/contentModes');
  const { LANGUAGES, DEFAULT_LANGUAGE } = require('../src/languages');
  const { getTrendingGames, getCategories } = require('../src/gameplayConfig');
  const { loadMontageConfig } = require('../src/montageBuilder');
  const { getAllSeries } = require('../src/seriesManager');

  const montageCfg = loadMontageConfig();

  return {
    modes: Object.entries(MODES).map(([key, m]) => ({ key, label: m.label })),
    languages: Object.entries(LANGUAGES).map(([key, l]) => ({ key, label: l.label })),
    defaultLanguage: DEFAULT_LANGUAGE,
    games: getTrendingGames().map(g => g.name).sort(),
    categories: getCategories().map(c => c.name).sort(),
    montageStyles: Object.keys(montageCfg.styles).filter(k => !k.startsWith('_')),
    montagePresets: Object.keys(montageCfg.presets || {}).filter(k => !k.startsWith('_')),
    series: getAllSeries().sort((a, b) => (b.lastPosted || '').localeCompare(a.lastPosted || ''))
  };
}

// ── Minimal HTTP router ───────────────────────────────────────────────────────
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.json': 'application/json' };

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => { data += chunk; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res, urlPath) {
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  const filePath = path.join(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('Forbidden'); }

  fs.readFile(filePath, (err, content) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const url0 = new URL(req.url, `http://${req.headers.host}`);

  // Unauthenticated on purpose: Render's own health prober has no way to
  // supply Basic Auth credentials, so if this were gated, setting
  // DASHBOARD_PASSWORD would make Render think the service is unhealthy
  // and restart it repeatedly. Deliberately returns nothing sensitive.
  if (url0.pathname === '/healthz') {
    return sendJson(res, 200, { status: 'ok' });
  }

  if (!checkAuth(req)) {
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Shorts Bot Dashboard"', 'Content-Type': 'text/plain' });
    return res.end('Authentication required.');
  }

  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  try {
    if (p === '/api/config' && req.method === 'GET') {
      return sendJson(res, 200, getConfigSnapshot());
    }

    if (p === '/api/status' && req.method === 'GET') {
      return sendJson(res, 200, { active: activeRun ? activeRun.record : null });
    }

    if (p === '/api/run' && req.method === 'POST') {
      const opts = await readBody(req);
      try {
        const record = startRun(opts);
        return sendJson(res, 200, record);
      } catch (err) {
        return sendJson(res, err.code === 'RUN_ACTIVE' ? 409 : 500, { error: err.message });
      }
    }

    const stopMatch = p.match(/^\/api\/runs\/([^/]+)\/stop$/);
    if (stopMatch && req.method === 'POST') {
      const ok = stopRun(stopMatch[1]);
      return sendJson(res, ok ? 200 : 404, { stopped: ok });
    }

    const logMatch = p.match(/^\/api\/runs\/([^/]+)\/log$/);
    if (logMatch && req.method === 'GET') {
      const since = Number(url.searchParams.get('since') || 0);
      const lines = readRunLog(logMatch[1], since);
      return sendJson(res, 200, { lines, nextSince: since + lines.length });
    }

    if (p === '/api/runs' && req.method === 'GET') {
      return sendJson(res, 200, { runs: runs.slice(0, 100) });
    }

    if (req.method === 'GET') return serveStatic(req, res, p);

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`\n🖥️   Dashboard running at http://localhost:${PORT}\n`);
});
