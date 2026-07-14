require('dotenv').config();
const axios = require('axios');
const { google } = require('googleapis');
const { getOAuth2Client } = require('./youtubeAuth');
const { getRecentCategories } = require('./topicHistory');

// Default to India — change via TREND_REGION in .env
const DEFAULT_REGION      = process.env.TREND_REGION       || 'IN';
const DEFAULT_WINDOW_DAYS = Number(process.env.TREND_WINDOW_DAYS || 7);

// ── YouTube Shorts lanes ──────────────────────────────────────────────────────
// Mix of India-specific and global. selectLanes() rotates them each run.

const ALL_YOUTUBE_LANES = [
  // Indian-specific
  { lane: 'bollywood',        query: 'bollywood news controversy viral shorts' },
  { lane: 'cricket',          query: 'cricket IPL viral moment shorts' },
  { lane: 'indian-politics',  query: 'India politics government news shorts' },
  { lane: 'indian-economy',   query: 'India economy market rupee viral shorts' },
  { lane: 'desi-drama',       query: 'desi drama roast viral shorts india' },
  { lane: 'indian-crime',     query: 'India crime case viral shorts' },
  { lane: 'indian-tech',      query: 'India startup tech viral shorts' },
  { lane: 'hindi-culture',    query: 'Hindi trending viral shorts India' },
  // Global entertainment
  { lane: 'gaming',           query: 'gaming controversy viral shorts' },
  { lane: 'movies',           query: 'movie reaction controversy shorts' },
  { lane: 'anime',            query: 'anime manga viral shorts' },
  { lane: 'streaming',        query: 'netflix amazon controversy shorts' },
  { lane: 'music',            query: 'music artist drama viral shorts' },
  { lane: 'celebrity',        query: 'celebrity drama exposed viral shorts' },
  // News & Current events
  { lane: 'world-politics',   query: 'world politics election news shorts' },
  { lane: 'world-news',       query: 'world news breaking viral shorts' },
  { lane: 'crime',            query: 'crime justice viral news shorts' },
  { lane: 'science',          query: 'science discovery mind blowing shorts' },
  { lane: 'sports',           query: 'sports viral moment controversy shorts' },
  { lane: 'internet-culture', query: 'viral meme internet culture shorts' },
];

// ── Google News RSS lanes ─────────────────────────────────────────────────────

const ALL_NEWS_LANES = [
  // India-specific
  { lane: 'indian-politics',  query: 'India BJP Congress Modi election government policy controversy' },
  { lane: 'bollywood',        query: 'Bollywood actor actress controversy scandal film box office' },
  { lane: 'cricket',          query: 'India cricket IPL BCCI player controversy match' },
  { lane: 'indian-economy',   query: 'India economy RBI rupee market inflation GDP budget' },
  { lane: 'indian-crime',     query: 'India crime arrest court verdict scam fraud' },
  { lane: 'india-world',      query: 'India Pakistan China US relations border diplomatic' },
  { lane: 'indian-startup',   query: 'India startup unicorn tech funding Zomato Swiggy' },
  { lane: 'indian-social',    query: 'India viral protest social issue caste religion controversy' },
  // Global
  { lane: 'world-politics',   query: 'election president prime minister government controversy corruption' },
  { lane: 'world-news',       query: 'war conflict international crisis disaster' },
  { lane: 'crime',            query: 'crime arrest trial verdict court shocking' },
  { lane: 'economy',          query: 'economy stock market crash recession inflation' },
  { lane: 'tech',             query: 'AI technology company launch scandal layoffs' },
  { lane: 'science',          query: 'scientific discovery breakthrough NASA space research' },
  { lane: 'celebrity',        query: 'celebrity scandal drama controversy Hollywood' },
  { lane: 'movies',           query: 'movie flop box office trailer controversy' },
  { lane: 'sports',           query: 'sports scandal controversy viral moment' },
  { lane: 'business',         query: 'billionaire CEO startup scandal funding fraud' },
];

function shuffle(arr) {
  return [...arr].sort(() => Math.random() - 0.5);
}

function selectLanes(allLanes, count, recentCategoryUsage) {
  return allLanes
    .map(lane => ({
      ...lane,
      score: Math.random() * 10 - (recentCategoryUsage[lane.lane] || 0) * 2
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, count);
}

function decodeHtml(text) {
  return (text || '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

function normaliseTitle(raw) {
  return decodeHtml(raw)
    .replace(/\s+-\s+[^-]+$/u, '')  // strip "- The Hindu" / "- NDTV" etc.
    .replace(/\s+/g, ' ').trim();
}

function isoDateDaysAgo(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString();
}

// ── Fetchers ──────────────────────────────────────────────────────────────────

async function fetchYouTubeSignals(lanes) {
  let auth;
  try { auth = getOAuth2Client(); }
  catch (e) { console.warn(`   ⚠️  YouTube auth unavailable: ${e.message}`); return []; }

  const youtube = google.youtube({ version: 'v3', auth });
  const signals = [];

  for (const lane of lanes) {
    try {
      const search = await youtube.search.list({
        part: ['snippet'], q: lane.query, type: ['video'],
        maxResults: 4, order: 'viewCount',
        publishedAfter: isoDateDaysAgo(DEFAULT_WINDOW_DAYS),
        regionCode: DEFAULT_REGION, videoDuration: 'short',
        relevanceLanguage: DEFAULT_REGION === 'IN' ? 'hi' : 'en'
      });

      const ids = (search.data.items || []).map(i => i.id?.videoId).filter(Boolean);
      if (!ids.length) continue;

      const details = await youtube.videos.list({ part: ['snippet', 'statistics'], id: ids });
      for (const v of details.data.items || []) {
        signals.push({
          lane: lane.lane, source: 'youtube',
          title: normaliseTitle(v.snippet?.title || ''),
          channel: v.snippet?.channelTitle || '',
          views: Number(v.statistics?.viewCount || 0)
        });
      }
    } catch (e) {
      console.warn(`   ⚠️  YouTube lane "${lane.lane}" failed: ${e.message}`);
    }
  }

  return signals.sort((a, b) => b.views - a.views);
}

async function fetchNewsSignals(lanes) {
  const signals = [];
  const region  = DEFAULT_REGION === 'IN' ? 'IN' : 'US';
  const lang    = DEFAULT_REGION === 'IN' ? 'hi' : 'en'; // pulls Hindi news for IN

  for (const lane of shuffle(lanes)) {
    try {
      // Use country edition of Google News for more relevant regional results
      const url =
        `https://news.google.com/rss/search` +
        `?q=${encodeURIComponent(`(${lane.query}) when:${DEFAULT_WINDOW_DAYS}d`)}` +
        `&hl=${lang}-${region}&gl=${region}&ceid=${region}:${lang}`;

      const res   = await axios.get(url, { timeout: 10000 });
      const items = [...(res.data || '').matchAll(/<item>([\s\S]*?)<\/item>/g)];

      for (const m of items.slice(0, 5)) {
        const t = m[1].match(/<title>([\s\S]*?)<\/title>/)?.[1];
        if (t) signals.push({ lane: lane.lane, source: 'news', title: normaliseTitle(t) });
      }
    } catch (e) {
      console.warn(`   ⚠️  News lane "${lane.lane}" failed: ${e.message}`);
    }
  }

  return signals;
}

// ── Prompt builder ────────────────────────────────────────────────────────────

function buildTrendPrompt(signals) {
  const lines = signals.map((s, i) => {
    const badge = s.source === 'youtube'
      ? `[YouTube/${s.lane}] ${(s.views || 0).toLocaleString()} views`
      : `[News/${s.lane}]`;
    return `${i + 1}. ${badge} — ${s.title}`;
  });

  const laneList = [...new Set(signals.map(s => s.lane))].join(', ');

  return [
    `Live signals from ${DEFAULT_REGION === 'IN' ? 'India' : DEFAULT_REGION} (${signals.length} items | lanes: ${laneList}):`,
    ...lines,
    '',
    'Pick the SINGLE topic with the strongest Short-friendly angle right now.',
    'Prefer: shocking facts, unexpected outcomes, political drama, "nobody saw this coming", outrage, emotional stakes.',
    'Acceptable: politics, crime, celebrity, cricket, Bollywood, economy, world news, science, sports — everything.',
  ].join('\n');
}

// ── Main export ───────────────────────────────────────────────────────────────

async function getTrendingTopicSeed() {
  console.log(`📡 Pulling live trend signals [${DEFAULT_REGION}]...`);

  const recentCategories = getRecentCategories();
  const ytLanes   = selectLanes(ALL_YOUTUBE_LANES, 7, recentCategories);
  const newsLanes = selectLanes(ALL_NEWS_LANES,    8, recentCategories);

  const allSignals = [];
  try { allSignals.push(...await fetchYouTubeSignals(ytLanes)); }
  catch (e) { console.warn(`   YouTube signals failed: ${e.message}`); }

  try { allSignals.push(...await fetchNewsSignals(newsLanes)); }
  catch (e) { console.warn(`   News signals failed: ${e.message}`); }

  // Deduplicate + shuffle
  const seen   = new Set();
  const unique = shuffle(allSignals).filter(s => {
    const key = s.title.toLowerCase().slice(0, 70);
    if (!key || seen.has(key)) return false;
    seen.add(key); return true;
  }).slice(0, 16);

  if (!unique.length) throw new Error('No trend signals. Pass a topic manually.');

  const laneList = [...new Set(unique.map(s => s.lane))].join(', ');
  console.log(`✅ ${unique.length} signals | ${laneList}`);

  return {
    label: `auto-trend-${new Date().toISOString().slice(0, 10)}`,
    prompt: buildTrendPrompt(unique),
    signals: unique
  };
}

module.exports = { getTrendingTopicSeed };
