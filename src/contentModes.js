/**
 * Content Modes — controls prompt style, TTS voice, caption look, color grade.
 * Two axes: what the SCRIPT sounds like, and how the VIDEO looks/feels.
 *
 * CLI: node pipeline.js --mode breaking --lang en
 */

const MODES = {

  savage: {
    label: 'Savage / Roast',
    description: 'Sharp, smug, brutally honest takedowns — roast energy.',
    promptStyle: `Tone: savage, witty, brutally honest — like a roast comedian dragging something for being overrated, cringe, or hypocritical.
Use sharp one-liners, confident exaggeration, and "I said what I said" energy.
Don't punch down at private individuals. Target trends, public figures' decisions, institutions, industries, or systemic behaviors.
For political/news content: roast the absurdity of the situation, not a political party.`,
    colorGrade: 'eq=contrast=1.22:saturation=1.35:brightness=0.01,colorbalance=rs=0.08:bs=-0.08',
    caption: { color: '&H0000A5FF', outline: '&H00000000', fontSize: 26, bold: true },
    voice: {
      typecast:  { emotion_type: 'angry',   audio_tempo: 1.08, audio_pitch: 1  },
      elevenlabs:{ stability: 0.35, similarity_boost: 0.75, style: 0.65, use_speaker_boost: true },
      deepgram:  { voiceEn: 'aura-zeus-en'   },
      edgeTts:   { en: { name: 'en-US-GuyNeural',         rate: '+12%', pitch: '-3Hz' },
                   hi: { name: 'hi-IN-MadhurNeural',      rate: '+10%', pitch: '-2Hz' } }
    }
  },

  funny: {
    label: 'Funny / Lighthearted',
    description: 'Goofy, comedic energy with playful punchlines.',
    promptStyle: `Tone: funny, lighthearted, fast-talking — like a friend who makes everything hilarious.
Use playful exaggeration, unexpected comparisons, and at least one punchline that lands in the last line.
Even serious topics (news, politics) can be covered here — just find the absurdity in them.`,
    colorGrade: 'eq=contrast=1.12:saturation=1.4:brightness=0.03',
    caption: { color: '&H0000FFFF', outline: '&H00000000', fontSize: 27, bold: true },
    voice: {
      typecast:  { emotion_type: 'happy',   audio_tempo: 1.1,  audio_pitch: 2  },
      elevenlabs:{ stability: 0.3, similarity_boost: 0.7, style: 0.8, use_speaker_boost: true },
      deepgram:  { voiceEn: 'aura-luna-en'   },
      edgeTts:   { en: { name: 'en-US-AnaNeural',          rate: '+10%', pitch: '+4Hz' },
                   hi: { name: 'hi-IN-SwaraNeural',         rate: '+10%', pitch: '+3Hz' } }
    }
  },

  serious: {
    label: 'Dead Serious',
    description: 'Grave, documentary-weight. No jokes, pure tension.',
    promptStyle: `Tone: dead serious, weighty — like a documentary narrator revealing something the audience cannot ignore.
Short, heavy sentences. Let pacing and silence do the work. Build tension toward the final line.
Ideal for political scandals, crime, injustice, world events — deliver facts with maximum gravity.`,
    colorGrade: 'eq=contrast=1.28:saturation=0.7:brightness=-0.03,colorbalance=bs=0.09:rs=-0.05',
    caption: { color: '&H00FFFFFF', outline: '&H00000000', fontSize: 24, bold: true },
    voice: {
      typecast:  { emotion_type: 'tonedown', audio_tempo: 0.95, audio_pitch: -1 },
      elevenlabs:{ stability: 0.65, similarity_boost: 0.8, style: 0.25, use_speaker_boost: true },
      deepgram:  { voiceEn: 'aura-helios-en' },
      edgeTts:   { en: { name: 'en-US-ChristopherNeural', rate: '-4%', pitch: '-2Hz' },
                   hi: { name: 'hi-IN-MadhurNeural',      rate: '-4%', pitch: '-2Hz' } }
    }
  },

  motivational: {
    label: 'Motivational / Hype',
    description: 'High-energy, chest-thumping momentum. Gets people fired up.',
    promptStyle: `Tone: intense, motivational, hype — like a coach giving a speech that gives chills.
Short punchy sentences. Build momentum line by line. End on the most powerful line.
Works for sports stories, underdog wins, success stories, self-improvement topics.`,
    colorGrade: 'eq=contrast=1.2:saturation=1.28:brightness=0.02,colorbalance=rs=0.1:gs=0.03',
    caption: { color: '&H0014A5FF', outline: '&H00000000', fontSize: 28, bold: true },
    voice: {
      typecast:  { emotion_type: 'toneup',  audio_tempo: 1.12, audio_pitch: 1  },
      elevenlabs:{ stability: 0.4, similarity_boost: 0.8, style: 0.7, use_speaker_boost: true },
      deepgram:  { voiceEn: 'aura-arcas-en' },
      edgeTts:   { en: { name: 'en-US-GuyNeural',         rate: '+15%', pitch: '+2Hz' },
                   hi: { name: 'hi-IN-MadhurNeural',      rate: '+14%', pitch: '+1Hz' } }
    }
  },

  commentary: {
    label: 'Commentary / Facts',
    description: 'Sharp YouTube essay energy — informative but never boring.',
    promptStyle: `Tone: confident, analytical commentary — like a sharp YouTube essayist cutting through the noise.
Conversational but intelligent. Lead with the most surprising fact or claim, then explain it fast.
Great for "here's what actually happened" takes on news, politics, tech, science.`,
    colorGrade: 'eq=contrast=1.08:saturation=1.05',
    caption: { color: '&H00FFFF00', outline: '&H00000000', fontSize: 24, bold: true },
    voice: {
      typecast:  { emotion_type: 'normal',  audio_tempo: 1.0,  audio_pitch: 0  },
      elevenlabs:{ stability: 0.55, similarity_boost: 0.75, style: 0.35, use_speaker_boost: true },
      deepgram:  { voiceEn: 'aura-athena-en'},
      edgeTts:   { en: { name: 'en-US-EricNeural',         rate: '+4%',  pitch: '0Hz'  },
                   hi: { name: 'hi-IN-SwaraNeural',         rate: '+2%',  pitch: '0Hz'  } }
    }
  },

  breaking: {
    label: 'Breaking News',
    description: 'Urgent news anchor energy. Just happened. World needs to know.',
    promptStyle: `Tone: urgent, sharp, breaking-news anchor — like a journalist delivering a story that just broke five minutes ago.
Write in short declarative sentences. State what happened first, then why it matters, then what comes next.
No jokes. No fluff. Deliver facts with speed and weight. Ideal for political events, elections, disasters, major decisions.
Factual accuracy is paramount — reference the actual named event/person from the trend context.
Stay politically neutral in framing: report the drama and impact, not a party-line opinion.`,
    colorGrade: 'eq=contrast=1.3:saturation=0.85:brightness=-0.01,colorbalance=rs=0.05:bs=-0.03',
    caption: { color: '&H000000FF', outline: '&H00000000', fontSize: 25, bold: true }, // red
    voice: {
      typecast:  { emotion_type: 'tonedown', audio_tempo: 1.05, audio_pitch: 0 },
      elevenlabs:{ stability: 0.6, similarity_boost: 0.8, style: 0.3, use_speaker_boost: true },
      deepgram:  { voiceEn: 'aura-helios-en'},
      edgeTts:   { en: { name: 'en-US-ChristopherNeural', rate: '+6%',  pitch: '0Hz'  },
                   hi: { name: 'hi-IN-MadhurNeural',      rate: '+6%',  pitch: '0Hz'  } }
    }
  },

  analysis: {
    label: 'Deep Analysis',
    description: 'Calm, measured, intelligent breakdown. The "here\'s what\'s really going on" mode.',
    promptStyle: `Tone: calm, intelligent, deeply informed — like a seasoned analyst who always spots the thing everyone else missed.
Acknowledge complexity without being wishy-washy. Take a clear position based on facts.
Excellent for political stories, geopolitical events, economic shifts, social patterns.
Use specific named examples from the trend context. Show you've done the work.
Stay balanced: present the real stakes without partisan framing.`,
    colorGrade: 'eq=contrast=1.1:saturation=0.9:brightness=0.01,colorbalance=bs=0.04',
    caption: { color: '&H00E0E0E0', outline: '&H00000000', fontSize: 23, bold: false }, // light grey
    voice: {
      typecast:  { emotion_type: 'normal',  audio_tempo: 0.97, audio_pitch: -1 },
      elevenlabs:{ stability: 0.7, similarity_boost: 0.75, style: 0.2, use_speaker_boost: true },
      deepgram:  { voiceEn: 'aura-orion-en' },
      edgeTts:   { en: { name: 'en-US-BrianNeural',        rate: '-2%',  pitch: '-1Hz' },
                   hi: { name: 'hi-IN-MadhurNeural',        rate: '-2%',  pitch: '-1Hz' } }
    }
  }

};

const DEFAULT_MODE = 'savage';

function getMode(name) {
  const key = (name || DEFAULT_MODE).trim().toLowerCase();
  if (!MODES[key]) {
    throw new Error(`Unknown mode "${name}". Available: ${Object.keys(MODES).join(', ')}`);
  }
  return { key, ...MODES[key] };
}

function listModes() {
  return Object.entries(MODES).map(([key, m]) => `${key.padEnd(14)} — ${m.description}`);
}

module.exports = { getMode, listModes, MODES, DEFAULT_MODE };
