require('dotenv').config();
const fs = require('fs');
const { google } = require('googleapis');
const { getOAuth2Client } = require('./youtubeAuth');

const CATEGORY_BY_TOPIC = {
  'politics':         '25', // News & Politics
  'world-politics':   '25',
  'indian-politics':  '25',
  'world-news':       '25',
  'crime':            '25',
  'indian-crime':     '25',
  'economy':          '25',
  'indian-economy':   '25',
  'india-world':      '25',
  'social-issues':    '25',
  'indian-social':    '25',
  'science':          '28', // Science & Technology
  'tech':             '28',
  'indian-startup':   '28',
  'history':          '27', // Education
  'psychology':       '27',
  'health':           '26', // Howto & Style
  'sports':           '17', // Sports
  'cricket':          '17',
  'gaming':           '20', // Gaming
  'movies':           '1',  // Film & Animation
  'bollywood':        '1',
  'anime':            '1',
  'music':            'music',
  'streaming':        '24', // Entertainment
  'celebrity':        '24',
  'desi-drama':       '24',
  'drama':            '24',
  'internet-culture': '24',
  'business':         '24',
  'hindi-culture':    '24',
  'general':          '24'
};

/**
 * Builds the YouTube description:
 *   - Full description sentences
 *   - Blank line
 *   - All hashtags as a dense block (YouTube shows the first 3 prominently)
 *
 * YouTube allows 5000 chars description + up to 15 hashtags displayed.
 */
function buildDescription(metadata) {
  const desc = (metadata.description || '').trim();

  // Pack all hashtags — YouTube only displays #hashtags from the description field
  const hashtagBlock = (metadata.hashtags || [])
    .map(h => h.startsWith('#') ? h : `#${h}`)
    .join(' ');

  return [desc, '', hashtagBlock].filter(Boolean).join('\n');
}

/**
 * Builds the YouTube Tags array (shown in Studio, used by algorithm):
 *   viralKeywords first (most specific) → ytTags → hashtags without # → fallback
 * YouTube limit: 500 total characters across all tags.
 */
function buildTags(metadata) {
  const viral   = (metadata.viralKeywords || []).map(t => t.trim()).filter(Boolean);
  const ytTags  = (metadata.ytTags        || []).map(t => t.trim()).filter(Boolean);
  const fromHash= (metadata.hashtags      || []).map(h => h.replace(/^#/, '').trim()).filter(Boolean);

  // Series-specific tags — massively helps YouTube surface later parts to viewers of earlier ones
  const seriesTags = [];
  if (metadata.seriesName) {
    seriesTags.push(metadata.seriesName.toLowerCase());
    seriesTags.push(metadata.seriesName.toLowerCase().replace(/\s+/g, ''));
    if (metadata.seriesPart) seriesTags.push(`part ${metadata.seriesPart}`);
  }

  const deduped = [...new Set([...viral, ...seriesTags, ...ytTags, ...fromHash, 'shorts', 'viral', 'trending'])];

  // Respect YouTube's 500-char tag limit
  const tags = [];
  let charCount = 0;
  for (const tag of deduped) {
    if (charCount + tag.length + 1 > 490) break;
    tags.push(tag);
    charCount += tag.length + 1;
  }

  return tags;
}

async function uploadToYoutube(videoPath, metadata) {
  console.log('📤 Uploading to YouTube...');

  const auth       = getOAuth2Client();
  const youtube    = google.youtube({ version: 'v3', auth });
  const categoryId = CATEGORY_BY_TOPIC[metadata.topicCategory] || '24';
  const tags       = buildTags(metadata);
  const description = buildDescription(metadata);

  console.log(`   Category : ${categoryId} | Tags: ${tags.length} | Hashtags: ${(metadata.hashtags || []).length}`);
  console.log(`   Viral KW : ${(metadata.viralKeywords || []).join(', ') || 'none'}`)
  if (metadata.seriesName) console.log(`   Series   : "${metadata.seriesName}" Part ${metadata.seriesPart}`);

  const response = await youtube.videos.insert({
    part: ['snippet', 'status'],
    requestBody: {
      snippet: {
        title:           metadata.title,
        description,
        tags,
        categoryId,
        defaultLanguage: 'en',
        // defaultAudioLanguage lets YouTube surface the video in Hindi feeds too
        defaultAudioLanguage: metadata.language === 'hi' ? 'hi' : 'en'
      },
      status: {
        privacyStatus:          process.env.UPLOAD_PRIVACY || 'public',
        selfDeclaredMadeForKids: false,
        madeForKids:             false
      }
    },
    media: {
      mimeType: 'video/mp4',
      body:     fs.createReadStream(videoPath)
    }
  });

  const videoId = response.data.id;
  console.log(`✅ Uploaded: https://www.youtube.com/shorts/${videoId}`);
  return videoId;
}

module.exports = { uploadToYoutube };
