const fs = require('fs');
const path = require('path');

const CONFIG_KEYWORDS_PATH = path.join(process.cwd(), 'config', 'keywords.json');
const CONFIG_WEIGHTS_PATH  = path.join(process.cwd(), 'config', 'scoring-weights.json');

const FALLBACK_KEYWORDS = { Epic: ['epic', 'insane'], Funny: ['funny', 'lol'] };
const FALLBACK_WEIGHTS  = {
  weights: { metadata: 25, popularity: 20, recency: 15, categoryMatch: 15, audioEnergy: 10, motion: 10, randomBonus: 5 },
  recencyDecayDays: 365, popularityLogBase: 10, randomBonusMax: 5,
  creatorDiversity: { recentPenaltyMultiplier: 0.5, freshBonus: 1.05 },
  duplicateDetection: { titleSimilarityThreshold: 0.75 },
  candidateRefinement: { topNForDeepAnalysis: 15 }
};

function loadJson(filePath, fallback) {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); }
  catch { return fallback; }
}

function getKeywordDict()   { return loadJson(CONFIG_KEYWORDS_PATH, FALLBACK_KEYWORDS); }
function getScoringConfig() { return loadJson(CONFIG_WEIGHTS_PATH, FALLBACK_WEIGHTS); }

// ── Individual scoring factors ────────────────────────────────────────────────
// Each factor is a pure function returning 0-100. Registered in FACTOR_REGISTRY
// below so new factors can be added without touching the functions that call
// them — see registerScoringFactor() at the bottom for the extension point.

/**
 * Metadata Score: keyword matches (config/keywords.json) + basic title
 * quality heuristics. A generic/empty title scores low regardless of
 * keyword luck; a specific, descriptive, keyword-rich title scores high.
 */
function metadataScore(candidate) {
  const title = (candidate.title || '').trim();
  if (!title || /^(untitled|video|clip|clip\d*)$/i.test(title)) return 8;

  const lower = title.toLowerCase();
  const keywordDict = getKeywordDict();
  let keywordHits = 0;
  for (const [key, words] of Object.entries(keywordDict)) {
    if (key.startsWith('_') || !Array.isArray(words)) continue;
    for (const w of words) if (lower.includes(w.toLowerCase())) keywordHits++;
  }

  // Base score for having a real, reasonably-sized title, then add per
  // keyword hit (diminishing returns past a handful of hits).
  const lengthScore = Math.min(1, title.length / 40) * 40;
  const keywordScore = Math.min(1, keywordHits / 4) * 50;
  const tagBonus = (candidate.tags && candidate.tags.length > 0) ? 10 : 0;

  return Math.max(8, Math.min(100, lengthScore + keywordScore + tagBonus));
}

/**
 * Popularity Score: log-scaled so a 10M-view clip doesn't automatically
 * dominate a 50K-view clip by a 200x margin — diminishing returns past a
 * point, as requested ("do not allow extremely viral clips to dominate").
 */
function popularityScore(candidate, context = {}) {
  const views = candidate.viewCount;
  if (views == null) return 40; // neutral when we genuinely have no data (common for YouTube search results)

  const base = getScoringConfig().popularityLogBase || 10;
  const logViews = Math.log(views + 1) / Math.log(base);
  const maxLogViews = Math.log((context.maxViewsSeen || views) + 1) / Math.log(base);
  if (maxLogViews <= 0) return 50;

  return Math.max(0, Math.min(100, (logViews / maxLogViews) * 100));
}

/**
 * Recency Score: newer clips score higher, decaying toward a floor rather
 * than zero — an older clip can still be great, this is a soft nudge.
 */
function recencyScore(candidate, context = {}) {
  if (!candidate.uploadedAt) return 50; // unknown age — neutral, not penalised
  const decayDays = getScoringConfig().recencyDecayDays || 365;
  const ageDays = ((context.now || Date.now()) - candidate.uploadedAt) / (1000 * 60 * 60 * 24);
  const decayed = 100 * Math.exp(-ageDays / decayDays);
  return Math.max(15, Math.min(100, decayed));
}

/**
 * Category Match Score: bonus when the clip's detected category matches
 * what this run requested; neutral (not punishing) when no category was
 * requested at all.
 */
function categoryMatchScore(candidate, context = {}) {
  if (!context.targetCategory) return 60;
  return candidate.detectedCategory === context.targetCategory ? 100 : 25;
}

/**
 * Audio Energy Score: passthrough of the real energy analysis from
 * src/audioAnalysis.js, if it was run for this candidate (see the
 * two-phase refinement note in config/scoring-weights.json — this factor
 * only has real data for the shortlisted top-N candidates that got
 * downloaded, not the full 100-candidate pool).
 */
function audioEnergyScore(candidate) {
  return candidate.audioEnergyScore != null ? candidate.audioEnergyScore : 50;
}

/**
 * Motion Score: passthrough of real frame-difference motion analysis from
 * src/motionAnalysis.js, same two-phase caveat as audio energy above.
 */
function motionScore(candidate) {
  return candidate.motionScoreValue != null ? candidate.motionScoreValue : 50;
}

/**
 * Random Bonus: small, capped, keeps picks from feeling mechanically
 * identical across runs with an otherwise-similar candidate pool.
 */
function randomBonusScore() {
  return Math.random() * 100; // weight (default 5%) does the real scaling work
}

// ── Extensible factor registry ────────────────────────────────────────────────
// New scoring factors (AI vision, OCR, viewer-retention feedback, etc. — see
// README "Future Extensibility") register here without touching
// calculateEntertainmentScore's internals. Each factor: (candidate, context) → 0-100.
const FACTOR_REGISTRY = {
  metadata:      metadataScore,
  popularity:    popularityScore,
  recency:       recencyScore,
  categoryMatch: categoryMatchScore,
  audioEnergy:   audioEnergyScore,
  motion:        motionScore,
  randomBonus:   randomBonusScore
};

function registerScoringFactor(name, weight, fn) {
  FACTOR_REGISTRY[name] = fn;
  const cfg = getScoringConfig();
  cfg.weights[name] = weight;
}

// ── Creator diversity + duplicate detection ───────────────────────────────────

function applyCreatorDiversity(total, candidate, context) {
  const cfg = getScoringConfig().creatorDiversity;
  if (!candidate.creator) return total;
  const recentlyUsed = context.recentCreators && context.recentCreators.has(candidate.creator);
  return recentlyUsed ? total * (cfg.recentPenaltyMultiplier ?? 0.5) : total * (cfg.freshBonus ?? 1.05);
}

// Simple Jaccard-style word-overlap similarity — a real, if basic, technique
// for catching mirrored/duplicate uploads with near-identical titles.
function titleSimilarity(a, b) {
  const wordsA = new Set((a || '').toLowerCase().split(/\W+/).filter(Boolean));
  const wordsB = new Set((b || '').toLowerCase().split(/\W+/).filter(Boolean));
  if (!wordsA.size || !wordsB.size) return 0;
  let intersection = 0;
  for (const w of wordsA) if (wordsB.has(w)) intersection++;
  const union = new Set([...wordsA, ...wordsB]).size;
  return intersection / union;
}

/**
 * Filters out near-duplicate candidates (mirrored uploads, near-identical
 * titles), keeping only the highest-scoring version of each duplicate
 * cluster. Run this AFTER scoring so "highest-scoring" is well-defined.
 */
function dedupeByTitleSimilarity(scoredCandidates) {
  const threshold = getScoringConfig().duplicateDetection.titleSimilarityThreshold ?? 0.75;
  const kept = [];

  for (const candidate of scoredCandidates) {
    const dupIndex = kept.findIndex(k => titleSimilarity(k.candidate.title, candidate.candidate.title) >= threshold);
    if (dupIndex === -1) {
      kept.push(candidate);
    } else if (candidate.total > kept[dupIndex].total) {
      kept[dupIndex] = candidate; // replace with the higher-scoring duplicate
    }
  }
  return kept;
}

// ── Main scoring function ─────────────────────────────────────────────────────

/**
 * Computes the full Entertainment Score (0-100) for one candidate.
 * @param {object} candidate - { title, viewCount?, uploadedAt?, creator?, detectedCategory?, audioEnergyScore?, motionScoreValue?, tags? }
 * @param {object} context   - { targetCategory?, maxViewsSeen?, recentCreators?, now? }
 */
function calculateEntertainmentScore(candidate, context = {}) {
  const cfg = getScoringConfig();
  const weights = cfg.weights;
  const totalWeight = Object.values(weights).reduce((a, b) => a + b, 0) || 1;

  const breakdown = {};
  let weightedSum = 0;

  for (const [factorName, weight] of Object.entries(weights)) {
    const fn = FACTOR_REGISTRY[factorName];
    if (!fn) continue;
    const raw = fn(candidate, context);
    breakdown[factorName] = raw;
    weightedSum += (raw * weight) / totalWeight;
  }

  const withDiversity = applyCreatorDiversity(weightedSum, candidate, context);
  const total = Math.max(0, Math.min(100, withDiversity));

  return { total, breakdown, detectedCategory: candidate.detectedCategory || null };
}

/**
 * Scores and ranks a full candidate list, applies duplicate detection, and
 * returns the sorted (descending) result — this is what the montage
 * builder / gameplay fetcher consume.
 */
function rankCandidates(candidates, context = {}) {
  const maxViewsSeen = Math.max(1, ...candidates.map(c => c.viewCount || 0));
  const scored = candidates.map(candidate => ({
    candidate,
    ...calculateEntertainmentScore(candidate, { ...context, maxViewsSeen })
  }));

  const deduped = dedupeByTitleSimilarity(scored);
  deduped.sort((a, b) => b.total - a.total);
  return deduped;
}

// ── Logging helpers (matches the format requested in the spec) ───────────────

function logCandidateScore(scored) {
  const b = scored.breakdown;
  console.log(`\nGameplay Candidate\n\nTitle:\n${scored.candidate.title || '(untitled)'}\n`);
  console.log(`Metadata: ${b.metadata?.toFixed(0) ?? '-'}`);
  console.log(`Popularity: ${b.popularity?.toFixed(0) ?? '-'}`);
  console.log(`Recency: ${b.recency?.toFixed(0) ?? '-'}`);
  console.log(`Category: ${b.categoryMatch?.toFixed(0) ?? '-'}`);
  console.log(`Audio: ${b.audioEnergy?.toFixed(0) ?? '-'}`);
  console.log(`Motion: ${b.motion?.toFixed(0) ?? '-'}`);
  console.log(`Random: ${b.randomBonus?.toFixed(1) ?? '-'}`);
  console.log(`Final Score: ${scored.total.toFixed(1)}`);
}

function logRankingSummary(ranked, acceptedCount) {
  const accepted = ranked.slice(0, acceptedCount);
  const scores = accepted.map(r => r.total);
  console.log(`\nCandidates\n${ranked.length}\n\nAccepted\n${accepted.length}\n\nAverage Score\n${(scores.reduce((a, b) => a + b, 0) / (scores.length || 1)).toFixed(1)}\n\nHighest\n${Math.max(...scores).toFixed(1)}\n\nLowest Selected\n${Math.min(...scores).toFixed(1)}\n`);
}

module.exports = {
  calculateEntertainmentScore, rankCandidates, registerScoringFactor,
  titleSimilarity, dedupeByTitleSimilarity,
  logCandidateScore, logRankingSummary,
  getKeywordDict, getScoringConfig
};
