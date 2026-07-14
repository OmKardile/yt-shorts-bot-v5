/**
 * Language is a second, independent axis from content mode.
 * node pipeline.js --mode savage --lang hi "topic"
 *
 * Each provider has its own language code convention, so this is the
 * single source of truth that every voice/caption module reads from.
 */

const LANGUAGES = {
  en: {
    label: 'English',
    scriptInstruction: 'Write the script in natural, conversational English.',
    iso6393: 'eng',        // Typecast
    iso6391: 'en',         // ElevenLabs, gTTS
    deepgramSupported: true,
    edgeTtsLocale: 'en-US',
    captionFont: 'Arial Black',
    captionFontFallback: 'Arial',
    uppercaseCaptions: true
  },
  hi: {
    label: 'Hindi',
    scriptInstruction:
      'Write the script in natural, spoken Hindi using Devanagari script (not Hinglish/Roman script). ' +
      'Use everyday conversational Hindi the way a popular Hindi YouTuber would speak, not formal/textbook Hindi.',
    iso6393: 'hin',         // Typecast
    iso6391: 'hi',          // ElevenLabs, gTTS
    deepgramSupported: false, // Deepgram Aura has no Hindi voices — skipped automatically
    edgeTtsLocale: 'hi-IN',
    captionFont: 'Nirmala UI',     // ships with Windows 10/11, renders Devanagari correctly
    captionFontFallback: 'Mangal', // older Windows fallback, also Devanagari-capable
    uppercaseCaptions: false  // Devanagari has no case; uppercasing is a no-op but skip for clarity
  }
};

const DEFAULT_LANGUAGE = 'en';

function getLanguage(code) {
  const key = (code || DEFAULT_LANGUAGE).trim().toLowerCase();
  if (!LANGUAGES[key]) {
    throw new Error(`Unknown language "${code}". Available: ${Object.keys(LANGUAGES).join(', ')}`);
  }
  return { key, ...LANGUAGES[key] };
}

function listLanguages() {
  return Object.entries(LANGUAGES).map(([key, l]) => `${key} — ${l.label}`);
}

module.exports = { getLanguage, listLanguages, LANGUAGES, DEFAULT_LANGUAGE };
