const axios = require('axios');
const fs = require('fs');
const path = require('path');

// ── What this is ──────────────────────────────────────────────────────────────
// Render's free tier has no persistent disk, and its own free "Key Value"
// and Postgres offerings don't solve this either (Key Value is wiped on
// every restart; free Postgres auto-deletes after 30 days regardless of
// activity — verified against Render's docs, not assumed). This module is a
// zero-additional-cost alternative that fits THIS project specifically well:
// it's already git-deployed, the state is three small JSON files, and only
// one pipeline run ever happens at a time (see dashboard/server.js) — so
// there's no concurrent-write race to worry about, which is normally the
// risky part of using git as a datastore.
//
// Entirely opt-in: does nothing unless GITHUB_STATE_TOKEN + GITHUB_STATE_REPO
// are set. Local dev and any deploy that doesn't configure this behaves
// exactly as before — pure local files, no network calls, no behavior change.
//
// IMPORTANT: GITHUB_STATE_BRANCH must NOT be the branch Render auto-deploys
// from. Pushing here after every run would otherwise trigger a fresh deploy
// every time, burning your 750 free monthly instance-hours on redeploys and
// potentially killing an in-progress render. Defaults to "bot-state" — a
// dedicated branch, separate from main, created automatically if it doesn't
// exist yet.

const REPO   = process.env.GITHUB_STATE_REPO;   // e.g. "yourname/yt-shorts-bot-v3"
const TOKEN  = process.env.GITHUB_STATE_TOKEN;  // GitHub PAT — fine-grained "Contents: Read and write" is enough
const BRANCH = process.env.GITHUB_STATE_BRANCH || 'bot-state';
const API_BASE = 'https://api.github.com';

const SYNCED_FILES = [
  'assets/series.json',
  'assets/clip-history.json',
  'assets/creator-history.json'
];

function isEnabled() {
  return !!(REPO && TOKEN);
}

function headers() {
  return { Authorization: `token ${TOKEN}`, Accept: 'application/vnd.github+json' };
}

let _branchChecked = false;

async function ensureBranchExists() {
  if (_branchChecked) return true;
  try {
    await axios.get(`${API_BASE}/repos/${REPO}/git/ref/heads/${BRANCH}`, { headers: headers(), timeout: 10000 });
    _branchChecked = true;
    return true;
  } catch (err) {
    if (err.response?.status !== 404) {
      console.warn(`   [StateSync] Could not check branch "${BRANCH}": ${err.response?.status || err.message}`);
      return false;
    }
  }

  // Branch doesn't exist yet — create it from the repo's current default branch.
  try {
    const repoInfo = await axios.get(`${API_BASE}/repos/${REPO}`, { headers: headers(), timeout: 10000 });
    const defaultBranch = repoInfo.data.default_branch;
    const ref = await axios.get(`${API_BASE}/repos/${REPO}/git/ref/heads/${defaultBranch}`, { headers: headers(), timeout: 10000 });
    await axios.post(
      `${API_BASE}/repos/${REPO}/git/refs`,
      { ref: `refs/heads/${BRANCH}`, sha: ref.data.object.sha },
      { headers: headers(), timeout: 10000 }
    );
    console.log(`   [StateSync] Created dedicated branch "${BRANCH}" for state sync`);
    _branchChecked = true;
    return true;
  } catch (err) {
    console.warn(`   [StateSync] Could not create branch "${BRANCH}": ${err.response?.status || err.message}`);
    return false;
  }
}

async function pullFile(relPath) {
  try {
    const res = await axios.get(`${API_BASE}/repos/${REPO}/contents/${relPath}`, {
      headers: headers(), params: { ref: BRANCH }, timeout: 10000
    });
    const content = Buffer.from(res.data.content, 'base64').toString('utf8');
    const localPath = path.join(process.cwd(), relPath);
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    fs.writeFileSync(localPath, content, 'utf8');
    return true;
  } catch (err) {
    if (err.response?.status === 404) return false; // nothing synced yet — fine on first run
    console.warn(`   [StateSync] Pull failed for ${relPath}: ${err.response?.status || err.message}`);
    return false;
  }
}

async function pushFile(relPath) {
  const localPath = path.join(process.cwd(), relPath);
  if (!fs.existsSync(localPath)) return false;

  const content = fs.readFileSync(localPath, 'utf8');
  const contentB64 = Buffer.from(content, 'utf8').toString('base64');

  try {
    let sha;
    try {
      const existing = await axios.get(`${API_BASE}/repos/${REPO}/contents/${relPath}`, {
        headers: headers(), params: { ref: BRANCH }, timeout: 10000
      });
      sha = existing.data.sha;
    } catch (err) {
      if (err.response?.status !== 404) throw err; // 404 = creating this file for the first time, no sha needed
    }

    await axios.put(
      `${API_BASE}/repos/${REPO}/contents/${relPath}`,
      { message: `chore: sync ${path.basename(relPath)}`, content: contentB64, branch: BRANCH, ...(sha ? { sha } : {}) },
      { headers: headers(), timeout: 15000 }
    );
    return true;
  } catch (err) {
    console.warn(`   [StateSync] Push failed for ${relPath}: ${err.response?.status || err.message}`);
    return false;
  }
}

async function pullAll() {
  if (!isEnabled()) return;
  console.log('   [StateSync] Pulling persisted state from GitHub...');
  for (const f of SYNCED_FILES) await pullFile(f);
}

async function pushAll() {
  if (!isEnabled()) return;
  const branchReady = await ensureBranchExists();
  if (!branchReady) return;
  console.log('   [StateSync] Pushing updated state to GitHub...');
  for (const f of SYNCED_FILES) await pushFile(f);
}

module.exports = { isEnabled, pullAll, pushAll, SYNCED_FILES };
