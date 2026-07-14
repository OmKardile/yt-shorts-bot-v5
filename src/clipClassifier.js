const { getCategoryKeywords } = require('./gameplayConfig');

/**
 * Classifies a clip into one of the configured categories based on its
 * title (and optionally uploader/description, if ever available from a
 * source). Matching is keyword-based: whichever category has the most
 * keyword hits in the text wins. Returns null if nothing matches — callers
 * should treat that as "uncategorized", not as a failure.
 */
function classifyClip(text) {
  if (!text) return null;
  const lower = text.toLowerCase();
  const keywordMap = getCategoryKeywords();

  let bestCategory = null;
  let bestScore = 0;

  for (const [category, keywords] of Object.entries(keywordMap)) {
    if (category.startsWith('_') || !Array.isArray(keywords)) continue;
    let score = 0;
    for (const kw of keywords) {
      if (lower.includes(kw.toLowerCase())) score++;
    }
    if (score > bestScore) {
      bestScore = score;
      bestCategory = category;
    }
  }

  return bestCategory;
}

/**
 * Builds extra search-query phrasings biased toward a target category, so
 * the search itself — not just post-hoc classification — leans toward what
 * was requested (e.g. --category funny actually searches "funny" phrasing).
 */
function categoryQueryHints(category) {
  const keywordMap = getCategoryKeywords();
  const keywords = keywordMap[category];
  if (!keywords || !keywords.length) return [];
  // Use the first (most canonical) keyword for each category as the search hint
  return [keywords[0]];
}

module.exports = { classifyClip, categoryQueryHints };
