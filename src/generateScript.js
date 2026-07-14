require('dotenv').config();
const { getRecentTitles }           = require('./topicHistory');
const gemini                        = require('./aiProviders/gemini');
const groq                          = require('./aiProviders/groq');
const openrouter                    = require('./aiProviders/openrouter');

// ── Provider registry ─────────────────────────────────────────────────────────
const PROVIDERS = { gemini, groq, openrouter };
const SYSTEM_USER_PROVIDERS = new Set(['openrouter']);

function getProviderChain() {
  const raw = (process.env.AI_PROVIDER || 'auto').trim().toLowerCase();
  if (raw === 'gemini')     return ['gemini'];
  if (raw === 'groq')       return ['groq'];
  if (raw === 'openrouter') return ['openrouter'];
  return ['gemini', 'groq', 'openrouter'];
}

// ── Persona (system prompt for OpenRouter / Qwen) ────────────────────────────
const SYSTEM_PERSONA = `You are a top-tier YouTube Shorts script writer for a faceless channel with millions of views.
Your scripts go viral because they are punchy, emotionally engaging, grounded in real events, and built for spoken delivery.
You cover all topics: entertainment, politics, crime, economy, world events, science, sports, celebrity drama — nothing is off-limits.
You always respond with ONLY valid JSON. No markdown. No backticks. No explanation.`;

// ── Hook library — gives the AI concrete templates to draw from ───────────────
const HOOK_EXAMPLES = `
Hook type examples (pick the best fit for your topic):
- Contradiction:   "Everyone said [X] was [opinion]. They were completely wrong."
- Revelation:      "What [famous person/event] didn't tell you is..."
- Shocking stat:   "[Specific number]% of [group] [shocking fact]. Let that sink in."
- Scandal opener:  "The [institution/person] just [action] — and almost nobody noticed."
- Reframe:         "You think you know [topic]? Here's what actually happened."
- Stakes opener:   "In [year/time], [person/country] made a decision that changed everything."
- Direct address:  "If you [situation], stop whatever you're doing."`.trim();

// ── Main prompt builder ───────────────────────────────────────────────────────
function buildUserPrompt(topic, mode, language, trendContext, options = {}) {
  const trendSection = trendContext
    ? `Live trend context (pick the strongest, most viral angle):\n${trendContext}\n\n`
    : '';

  const recentTitles = getRecentTitles(language.key);
  const avoidSection = recentTitles.length > 0
    ? `RECENTLY USED — pick something completely different, different subject and angle:\n${recentTitles.map((t, i) => `${i + 1}. ${t}`).join('\n')}\n\n`
    : '';

  // Series context — tells the AI which part to write and how to frame it
  const seriesSection = (options?.seriesName && options?.seriesPart)
    ? `SERIES CONTENT:\nThis is Part ${options.seriesPart} of an ongoing series called "${options.seriesName}".\n` +
      `Title MUST start with "Part ${options.seriesPart} |" — example: "Part ${options.seriesPart} | [punchy subtitle]".\n` +
      `The script must:\n` +
      `  - Open with a hook that rewards returning viewers ("Back again...", "Part ${options.seriesPart}...", "We're back...")\n` +
      `  - Introduce fresh content/variation within the same series format\n` +
      `  - End with a CTA that drives the next part ("Follow for Part ${options.seriesPart + 1}", "Part ${options.seriesPart + 1} drops soon")\n` +
      `Hashtags MUST include #Part${options.seriesPart} #${options.seriesName.replace(/\s+/g, '')} as the first two tags.\n\n`
    : '';

  return `Topic seed: "${topic}"

${trendSection}${avoidSection}${seriesSection}CONTENT MODE: ${mode.label}
${mode.promptStyle}

LANGUAGE: ${language.scriptInstruction}

SCRIPT REQUIREMENTS:
- Spoken duration: 26-32 seconds — ~65-85 words English, proportional Hindi equivalent.
- Anchor to REAL named events, people, or facts from the trend context above — don't be vague or generic.
  For political/news content: facts must be accurate; delivery tone can be opinionated but framing must be factually grounded.
- Hook is everything: the first 2 seconds must stop a scroll. Use one of these hook types:
${HOOK_EXAMPLES}
- After the hook: 3-4 tight beats, zero filler, every line earns its place.
- End on the strongest line — a punchline, an uncomfortable truth, a hard CTA. Never trail off.
- Natural spoken punctuation: full stops, commas, em-dashes, exclamation marks exactly where a speaker pauses or shifts energy.
  ❌ DON'T: "today i want to tell you about something that happened"
  ✅ DO:    "Nobody warned us about this. And now? It's too late to ignore."

SEO & VIRAL KEYWORDS:
- viralKeywords: Extract the SPECIFIC named entities from the trend signal that are making this topic viral right now — celebrity names, athlete names, show names, event names, politician names, brand names. These are what people are actually searching. Example: for the iShowSpeed elevator story → ["iShowSpeed", "World Cup"]. For an Indian politics story → ["Modi", "Budget 2025"]. For Bollywood → ["Shah Rukh Khan", "Pathaan 2"]. Max 4 items. Empty array if no specific names apply.
- title: MUST include at least one viralKeyword verbatim if viralKeywords is non-empty. Viral names in titles massively boost YouTube discovery.

SEARCH TERMS:
- searchTerms: EXACTLY 4 terms forming a VISUAL STORYBOARD that matches the script's narrative flow in ORDER.
  The video plays clip 1 while the script hook is being spoken, clip 2 during the second beat, clip 3 during the third beat, clip 4 during the ending.
  Each term must show what is LITERALLY BEING SAID at that moment — not just the general topic.
  Think scene by scene: if the script says "Modi announced a new tax" → clip should show an Indian leader at a podium, not just "parliament building".
  If the script says "markets crashed" → show stock exchange screens with red numbers, not generic "economy".
  Be SPECIFIC to the actual event/narrative, not the broad subject.
  Examples:
    Script about Indian election results: ["vote counting hall election commission", "BJP workers celebrating crowd", "opposition leader press conference disappointed", "common people watching phone tv results"]
    Script about Bollywood controversy: ["film set camera crew India", "celebrity interview media flash", "social media trending phone screen", "crowd fans outside cinema"]
    Script about stock market crash: ["BSE NSE screen numbers falling red", "worried investor watching charts", "newspaper headline crisis rupee", "finance minister podium statement"]
  English only. Stock-footage-friendly — no brand logos, no named celebrities, no copyrighted elements.
- attentionTerms: 2 visually engaging looping clips for the bottom 40% split-screen (satisfying, colorful, kinetic).

OUTPUT — return ONLY this JSON:
{
  "title": "Under 80 chars, emotionally charged, match the mode's energy",
  "description": "3-4 punchy sentences that summarise the video and add context — write this for viewers who find the video through search, not just those scrolling Shorts. Mention the key viralKeywords naturally. Do NOT include hashtags here — they go in the hashtags field.",
  "hashtags": ["#ViralName", "#EventName", "#SpecificTopic", "#Broader", "#Category", "#Shorts", "#Viral", "#Trending", "...up to 15 total"],
  "viralKeywords": ["ExactName1", "ExactName2"],
  "ytTags": ["exact name no hash", "event name", "category", "topic", "viral", "shorts", "trending", "...up to 20 plain tags for YouTube Tags field"],
  "script": "Full spoken script. Natural punctuation. 65-85 words (English) or proportional Hindi.",
  "searchTerms": ["hook scene visual", "beat 2 scene visual", "beat 3 scene visual", "ending scene visual"],
  "attentionTerms": ["satisfying loop 1", "kinetic visual 2"],
  "topicCategory": "politics|crime|economy|world-news|celebrity|gaming|movies|anime|streaming|sports|tech|science|history|psychology|social-issues|business|health|music|internet-culture|general"
}

HASHTAG STRATEGY — order matters, YouTube shows first 3 prominently:
1-3: Specific viral keywords (#iShowSpeed #WorldCup #ModiBudget) — EXACT names from viralKeywords
4-7: Topic-specific (#CricketControversy #BollywoodDrama #PoliticsIndia)
8-12: Category reach (#Entertainment #News #Facts)
13-15: YouTube reach (#Shorts #Viral #Trending #YouTube)`;
}

// ── Normaliser ────────────────────────────────────────────────────────────────
function normalise(data) {
  return {
    ...data,
    hashtags:      Array.isArray(data.hashtags)       ? data.hashtags.slice(0, 15)      : [],
    viralKeywords: Array.isArray(data.viralKeywords)  ? data.viralKeywords.slice(0, 4)   : [],
    ytTags:        Array.isArray(data.ytTags)         ? data.ytTags.slice(0, 20)         : [],
    searchTerms:   Array.isArray(data.searchTerms)    ? data.searchTerms.slice(0, 5)     : [],
    attentionTerms:Array.isArray(data.attentionTerms) ? data.attentionTerms.slice(0, 3)  : []
  };
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function generateScript(topic, mode, language, options = {}) {
  console.log(`📝 Generating "${mode.label}" [${language.label}] script for: "${topic}"`);

  const systemPrompt = SYSTEM_PERSONA;
  const userPrompt   = buildUserPrompt(topic, mode, language, options.trendContext, options);
  const singlePrompt = `${systemPrompt}\n\n${userPrompt}`;

  const chain = getProviderChain();
  console.log(`   AI provider chain: ${chain.join(' -> ')}`);

  const failures = [];

  for (const name of chain) {
    const provider = PROVIDERS[name];
    if (!provider) { console.warn(`   ⚠️  Unknown provider "${name}", skipping`); continue; }

    try {
      console.log(`   Trying provider: ${name}`);
      const raw = SYSTEM_USER_PROVIDERS.has(name)
        ? await provider.generate(systemPrompt, userPrompt)
        : await provider.generate(singlePrompt);

      const data = normalise(raw);
      console.log(`✅ Script generated via ${name}: "${data.title}"`);
      return data;

    } catch (err) {
      const brief = err.message.split('\n')[0];
      console.error(`   ❌ ${name} exhausted: ${brief}`);
      failures.push(`${name}: ${brief}`);
    }
  }

  throw new Error(`All AI providers failed.\n${failures.join('\n')}`);
}

module.exports = { generateScript };
