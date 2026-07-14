const { classifyClip } = require('./clipClassifier');

// Relative influence of each scoring factor — tune these to change behavior
// without touching the scoring logic itself.
const WEIGHTS = {
  popularity:       25,
  durationFit:      15,
  metadataQuality:  10,
  categoryMatch:    25,
  trendWeight:      10,
  freshness:        10,
  creatorDiversity: 10,
  random:           10
};

/**
 * Scores a single candidate clip. Higher = more likely to be a good pick.
 * Every factor is normalised to roughly 0-1 first, so retuning WEIGHTS above
 * changes each factor's influence predictably.
 *
 * @param {object} candidate - { id, title, duration, creator, viewCount?, uploadedAt?, category? }
 * @param {object} context   - { targetCategory?, gameWeight?, recentCreators?, idealDurationSeconds?, maxViewsSeen?, now? }
 */
function scoreCandidate(candidate, context = {}) {
  const {
    targetCategory = null,
    gameWeight = 50,
    recentCreators = new Set(),
    idealDurationSeconds = 40,
    maxViewsSeen = 1,
    now = Date.now()
  } = context;

  // Popularity — Twitch clips carry a view count; YouTube search (flat-playlist
  // mode) usually doesn't. Normalise against the highest view count seen in
  // this batch; fall back to a neutral value when we have no view data at all.
  const popularity = candidate.viewCount != null && maxViewsSeen > 0
    ? Math.min(1, candidate.viewCount / maxViewsSeen)
    : 0.4;

  // Duration suitability — closer to idealDurationSeconds scores higher, with
  // a soft falloff rather than a hard cutoff.
  let durationFit = 0.5;
  if (candidate.duration != null) {
    const diff = Math.abs(candidate.duration - idealDurationSeconds);
    durationFit = Math.max(0, 1 - diff / (idealDurationSeconds * 3));
  }

  // Metadata quality — a real, descriptive title beats an empty/generic one.
  const title = (candidate.title || '').trim();
  const metadataQuality = title.length >= 8 && !/^(untitled|video|clip)$/i.test(title) ? 1 : 0.3;

  // Category match — does the clip's detected category match what this run wants?
  const detectedCategory = candidate.category !== undefined ? candidate.category : classifyClip(title);
  const categoryMatch = targetCategory
    ? (detectedCategory === targetCategory ? 1 : 0.2)
    : 0.6; // no category requested this run — neutral, doesn't penalise anything

  // Trend weight — the game's configured popularity weight (0-100 → 0-1).
  const trendWeight = Math.min(1, Math.max(0, gameWeight / 100));

  // Freshness — newer uploads get a soft nudge upward, not a hard requirement.
  let freshness = 0.5;
  if (candidate.uploadedAt) {
    const ageDays = (now - candidate.uploadedAt) / (1000 * 60 * 60 * 24);
    freshness = Math.max(0, 1 - ageDays / 365);
  }

  // Creator diversity — de-prioritize creators used a lot recently for this
  // game, so one channel doesn't dominate every video.
  const creatorDiversity = candidate.creator && recentCreators.has(candidate.creator) ? 0.2 : 1;

  // Random factor — keeps picks from feeling mechanically identical run to
  // run even when the same candidates qualify.
  const random = Math.random();

  const total =
    popularity       * WEIGHTS.popularity +
    durationFit      * WEIGHTS.durationFit +
    metadataQuality  * WEIGHTS.metadataQuality +
    categoryMatch    * WEIGHTS.categoryMatch +
    trendWeight      * WEIGHTS.trendWeight +
    freshness        * WEIGHTS.freshness +
    creatorDiversity * WEIGHTS.creatorDiversity +
    random           * WEIGHTS.random;

  return {
    total, detectedCategory,
    breakdown: { popularity, durationFit, metadataQuality, categoryMatch, trendWeight, freshness, creatorDiversity, random }
  };
}

/**
 * Scores every candidate, then picks one from the top slice (not a strict
 * argmax) — keeps results consistently good while still feeling varied.
 * Returns { candidate, total, detectedCategory, breakdown } or null if the
 * candidate list is empty.
 */
function pickBestCandidate(candidates, context = {}, topSliceSize = 5) {
  if (!candidates.length) return null;

  const maxViewsSeen = Math.max(1, ...candidates.map(c => c.viewCount || 0));
  const scored = candidates.map(c => ({ candidate: c, ...scoreCandidate(c, { ...context, maxViewsSeen }) }));

  scored.sort((a, b) => b.total - a.total);
  const topSlice = scored.slice(0, Math.min(topSliceSize, scored.length));
  return topSlice[Math.floor(Math.random() * topSlice.length)];
}

module.exports = { scoreCandidate, pickBestCandidate };
