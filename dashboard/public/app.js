const STAGE_ORDER = ['script', 'voiceover', 'gameplay', 'analysis', 'music', 'render', 'captions', 'upload', 'done'];
const STAGE_LABELS = {
  script: 'Script', voiceover: 'Voice', gameplay: 'Gameplay', analysis: 'Analysis',
  music: 'Music', render: 'Render', captions: 'Captions', upload: 'Upload', done: 'Done'
};

const el = (id) => document.getElementById(id);

let config = null;
let activeRun = null;       // run object currently in progress, or null
let viewedRunId = null;     // whichever run's log is shown (active run, or a clicked history row)
let viewedLogCursor = 0;
let pollTimer = null;

// ── Config loading + form population ──────────────────────────────────────────
async function loadConfig() {
  const res = await fetch('/api/config');
  config = await res.json();

  fillSelect('modeSelect', config.modes.map(m => ({ value: m.key, label: m.label })), true);
  fillSelect('langSelect', config.languages.map(l => ({ value: l.key, label: l.label })), false, config.defaultLanguage);

  const seriesOptions = config.series.map(s => ({ value: s.displayName, label: `${s.displayName} — Part ${s.part + 1} next` }));
  fillSelect('seriesSelect', seriesOptions, false, null, [
    { value: '__random__', label: '🎲 Random' },
    { value: '__custom__', label: '✍️ New / custom…' }
  ]);

  fillSelect('gameSelect', config.games.map(g => ({ value: g, label: g })), false, null, [
    { value: '__random__', label: '🎲 Random (weighted)' },
    { value: '__none__', label: '🚫 No gameplay (stock footage)' }
  ]);

  fillSelect('categorySelect', config.categories.map(c => ({ value: c, label: c })), true);
  fillSelect('montageStyleSelect', config.montageStyles.map(s => ({ value: s, label: s })), true);
  fillSelect('montagePresetSelect', config.montagePresets.map(p => ({ value: p, label: p })), false, null, [{ value: '', label: 'None' }]);
}

function fillSelect(id, options, randomFirst, selectDefault, prependOptions) {
  const sel = el(id);
  sel.innerHTML = '';
  if (randomFirst) sel.appendChild(new Option('🎲 Random', ''));
  if (prependOptions) for (const o of prependOptions) sel.appendChild(new Option(o.label, o.value));
  for (const o of options) sel.appendChild(new Option(o.label, o.value));
  if (selectDefault) sel.value = selectDefault;
}

// ── Form show/hide interactivity ──────────────────────────────────────────────
el('seriesSelect').addEventListener('change', () => {
  el('seriesCustomWrap').classList.toggle('visible', el('seriesSelect').value === '__custom__');
});

el('gameSelect').addEventListener('change', () => {
  const isNone = el('gameSelect').value === '__none__';
  el('gameplayOptionsWrap').classList.toggle('visible', !isNone);
  if (isNone) { el('montageCheck').checked = false; el('montageOptionsWrap').classList.remove('visible'); }
});

el('montageCheck').addEventListener('change', () => {
  el('montageOptionsWrap').classList.toggle('visible', el('montageCheck').checked);
});

// ── Building the run payload from form state ──────────────────────────────────
function buildRunPayload() {
  const payload = {};

  const topic = el('topicInput').value.trim();
  if (topic) payload.topic = topic;

  if (el('modeSelect').value) payload.mode = el('modeSelect').value;
  payload.lang = el('langSelect').value;

  const seriesVal = el('seriesSelect').value;
  if (seriesVal === '__custom__') {
    const custom = el('seriesCustomInput').value.trim();
    if (custom) payload.series = custom;
  } else if (seriesVal !== '__random__') {
    payload.series = seriesVal;
  }

  const gameVal = el('gameSelect').value;
  if (gameVal === '__none__') {
    payload.noGame = true;
  } else if (gameVal !== '__random__') {
    payload.game = gameVal;
  }

  if (gameVal !== '__none__') {
    if (el('categorySelect').value) payload.category = el('categorySelect').value;
    if (el('montageCheck').checked) {
      payload.montage = true;
      if (el('montageStyleSelect').value) payload.montageStyle = el('montageStyleSelect').value;
      if (el('montagePresetSelect').value) payload.montagePreset = el('montagePresetSelect').value;
    }
  }

  return payload;
}

// ── Run control ────────────────────────────────────────────────────────────────
el('runBtn').addEventListener('click', async () => {
  if (activeRun) {
    await fetch(`/api/runs/${activeRun.id}/stop`, { method: 'POST' });
    return;
  }

  const payload = buildRunPayload();
  el('runBtn').disabled = true;
  try {
    const res = await fetch('/api/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) {
      el('runHint').textContent = `⚠ ${data.error}`;
      el('runHint').style.color = 'var(--error)';
      el('runBtn').disabled = false;
      return;
    }
    activeRun = data;
    viewedRunId = data.id;
    viewedLogCursor = 0;
    clearLogPane();
    setRunningUI(true);
    renderRunMeta(activeRun);
    renderStageTracker(activeRun);
  } catch (err) {
    el('runHint').textContent = `⚠ Could not reach dashboard server: ${err.message}`;
    el('runHint').style.color = 'var(--error)';
    el('runBtn').disabled = false;
  }
});

function setRunningUI(running) {
  const btn = el('runBtn');
  btn.disabled = false;
  btn.textContent = running ? '■ Stop Run' : '▶ Start Run';
  btn.className = running ? 'run-btn stop' : 'run-btn start';
  el('runHint').style.color = 'var(--text-dimmer)';
  el('runHint').textContent = running
    ? 'A run is in progress — you can stop it, but you cannot start another until it finishes.'
    : 'Only one run can be active at a time — starting a new one is blocked while another is in progress.';
}

// ── Stage tracker rendering ────────────────────────────────────────────────────
function renderStageTracker(run) {
  const tracker = el('stageTracker');
  tracker.innerHTML = '';

  const currentIdx = run ? STAGE_ORDER.indexOf(run.stage) : -1;
  const isFailed = run && (run.status === 'failed' || run.status === 'stopped');
  const isDone = run && run.status === 'success';

  STAGE_ORDER.forEach((stage, i) => {
    const node = document.createElement('div');
    let cls = 'stage-node';

    if (run) {
      if (isDone) {
        cls += ' done';
      } else if (isFailed && i === currentIdx) {
        cls += ' failed';
      } else if (i < currentIdx || (isFailed && i < currentIdx)) {
        cls += ' passed';
      } else if (i === currentIdx && !isFailed) {
        cls += ' active';
      }
    }

    node.className = cls;
    node.innerHTML = `<div class="stage-line"></div><div class="stage-dot"></div><div class="stage-label">${STAGE_LABELS[stage]}</div>`;
    tracker.appendChild(node);
  });
}

// ── Run meta + log rendering ───────────────────────────────────────────────────
function renderRunMeta(run) {
  const meta = el('runMeta');
  if (!run) { meta.innerHTML = '<span class="cmd">No run selected</span>'; return; }

  const elapsed = formatElapsed(run);
  const badgeClass = run.status === 'success' ? 'success' : (run.status === 'running' ? 'running' : 'failed');

  meta.innerHTML = `
    <span class="cmd">${escapeHtml(run.cmdDisplay)}</span>
    <span style="display:flex;align-items:center;gap:10px">
      <span>${elapsed}</span>
      <span class="badge ${badgeClass}">${run.status}</span>
    </span>
  `;
}

function formatElapsed(run) {
  const end = run.endedAt || Date.now();
  const secs = Math.max(0, Math.round((end - run.startedAt) / 1000));
  const m = Math.floor(secs / 60), s = secs % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function clearLogPane() {
  el('logPane').innerHTML = '';
}

function appendLogLines(lines) {
  if (!lines.length) return;
  const pane = el('logPane');
  const wasNearBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 60;

  for (const line of lines) {
    const div = document.createElement('div');
    div.className = 'line' + (/❌|failed|error/i.test(line) ? ' err' : (/✅|🎉/.test(line) ? ' ok' : ''));
    div.textContent = line;
    pane.appendChild(div);
  }

  if (wasNearBottom) pane.scrollTop = pane.scrollHeight;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ── History table ──────────────────────────────────────────────────────────────
async function refreshHistory() {
  const res = await fetch('/api/runs');
  const { runs } = await res.json();

  const body = el('historyBody');
  const emptyMsg = el('historyEmpty');
  body.innerHTML = '';

  if (!runs.length) { emptyMsg.style.display = 'block'; return; }
  emptyMsg.style.display = 'none';

  for (const run of runs) {
    const tr = document.createElement('tr');
    if (run.id === viewedRunId) tr.classList.add('selected');
    const badgeClass = run.status === 'success' ? 'success' : (run.status === 'running' ? 'running' : 'failed');
    const started = new Date(run.startedAt).toLocaleString();
    tr.innerHTML = `
      <td>${started}</td>
      <td class="cmd-cell">${escapeHtml(run.cmdDisplay)}</td>
      <td><span class="badge ${badgeClass}">${run.status}</span></td>
      <td>${formatElapsed(run)}</td>
    `;
    tr.addEventListener('click', () => viewRun(run));
    body.appendChild(tr);
  }
}

async function viewRun(run) {
  viewedRunId = run.id;
  viewedLogCursor = 0;
  clearLogPane();
  renderRunMeta(run);
  renderStageTracker(run);
  await pollViewedLog();
  refreshHistory();
}

// ── Polling loop ───────────────────────────────────────────────────────────────
async function pollViewedLog() {
  if (!viewedRunId) return;
  try {
    const res = await fetch(`/api/runs/${viewedRunId}/log?since=${viewedLogCursor}`);
    const data = await res.json();
    appendLogLines(data.lines);
    viewedLogCursor = data.nextSince;
  } catch { /* transient — next poll will retry */ }
}

async function pollStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();
    setConnection(true);

    const wasActive = !!activeRun;
    activeRun = data.active;

    if (activeRun) {
      if (viewedRunId !== activeRun.id) { viewedRunId = activeRun.id; viewedLogCursor = 0; clearLogPane(); }
      renderRunMeta(activeRun);
      renderStageTracker(activeRun);
      setRunningUI(true);
      await pollViewedLog();
    } else if (wasActive) {
      setRunningUI(false);
      const res2 = await fetch('/api/runs');
      const { runs } = await res2.json();
      const finished = runs.find(r => r.id === viewedRunId);
      if (finished) { renderRunMeta(finished); renderStageTracker(finished); }
      await pollViewedLog();
      refreshHistory();
    }
  } catch {
    setConnection(false);
  }
}

function setConnection(online) {
  el('connDot').className = 'conn-dot ' + (online ? 'online' : 'offline');
  el('connText').textContent = online ? 'connected' : 'disconnected';
}

// ── Boot ───────────────────────────────────────────────────────────────────────
(async function init() {
  await loadConfig();
  await refreshHistory();

  const statusRes = await fetch('/api/status').then(r => r.json()).catch(() => ({ active: null }));
  if (statusRes.active) {
    activeRun = statusRes.active;
    viewedRunId = activeRun.id;
    setRunningUI(true);
    renderRunMeta(activeRun);
    renderStageTracker(activeRun);
    await pollViewedLog();
  } else {
    renderStageTracker(null);
  }

  pollTimer = setInterval(pollStatus, 1200);
  setInterval(refreshHistory, 5000);
})();
