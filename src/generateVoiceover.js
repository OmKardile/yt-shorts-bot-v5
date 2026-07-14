require('dotenv').config();

const typecast = require('./voiceProviders/typecast');
const elevenlabs = require('./voiceProviders/elevenlabs');
const deepgram = require('./voiceProviders/deepgram');
const edgeTts = require('./voiceProviders/edgeTts');
const gtts = require('./voiceProviders/gtts');

const PROVIDERS = { typecast, elevenlabs, deepgram, 'edge-tts': edgeTts, gtts };

const DEFAULT_PRIORITY = ['typecast', 'elevenlabs', 'deepgram', 'edge-tts', 'gtts'];

function getPriorityChain() {
  const raw = process.env.VOICE_ENGINE_PRIORITY;
  if (!raw) return DEFAULT_PRIORITY;
  return raw.split(',').map(p => p.trim().toLowerCase()).filter(Boolean);
}

function isApplicable(providerName, language) {
  if (providerName === 'deepgram' && !language.deepgramSupported) return false;
  return true;
}

function hasCredentials(providerName) {
  const keyByProvider = {
    typecast: 'TYPECAST_API_KEY',
    elevenlabs: 'ELEVENLABS_API_KEY',
    deepgram: 'DEEPGRAM_API_KEY'
  };
  const envKey = keyByProvider[providerName];
  if (!envKey) return true; // edge-tts / gtts need no API key
  return Boolean(process.env[envKey]?.trim());
}

/**
 * @returns {Promise<{audioPath: string, wordTimestamps: Array|null, engineUsed: string}>}
 */
async function generateVoiceover(script, outputPath, mode, language) {
  const chain = getPriorityChain().filter(name => isApplicable(name, language));

  console.log(`🎙️  Generating voiceover [${language.label}, ${mode.label}]...`);
  console.log(`   Engine priority: ${chain.join(' -> ')}`);

  const failures = [];

  for (const providerName of chain) {
    const provider = PROVIDERS[providerName];
    if (!provider) {
      console.warn(`   ⚠️  Unknown voice engine "${providerName}" in VOICE_ENGINE_PRIORITY, skipping`);
      continue;
    }

    if (!hasCredentials(providerName)) {
      console.log(`   ⏭️  Skipping ${providerName} (no API key set)`);
      continue;
    }

    try {
      console.log(`   Trying ${providerName}...`);
      const result = await provider.generate(script, outputPath, mode, language);
      console.log(`✅ Voiceover generated via ${providerName}${result.wordTimestamps ? ' (with real word-level timestamps)' : ''}: ${outputPath}`);
      return { ...result, engineUsed: providerName };
    } catch (err) {
      console.error(`   ❌ ${providerName} failed: ${err.message.split('\n')[0]}`);
      failures.push(`${providerName}: ${err.message.split('\n')[0]}`);
    }
  }

  throw new Error(`All voice engines failed or were unavailable. ${failures.join(' | ')}`);
}

module.exports = { generateVoiceover };
