require('dotenv').config();
const fs = require('fs');
const axios = require('axios');

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const DEFAULT_VOICE_ID = 'pNInz6obpgDQGcFmaJgB'; // "Adam" — standard premade voice on every ElevenLabs account

function getApiKey() {
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
  if (!apiKey) throw new Error('Missing ELEVENLABS_API_KEY in .env');
  return apiKey;
}

function resolveVoiceId(mode) {
  return (
    process.env[`ELEVENLABS_VOICE_ID_${mode.key.toUpperCase()}`]?.trim() ||
    process.env.ELEVENLABS_VOICE_ID?.trim() ||
    DEFAULT_VOICE_ID
  );
}

/**
 * @returns {Promise<{audioPath: string, wordTimestamps: null}>}
 * (No timestamp extraction here — ElevenLabs is a fallback tier; captions
 * fall back to estimated proportional timing in that case, see createVideo.js)
 */
async function generate(text, outputPath, mode, language, retries = 3, baseDelay = 3000) {
  const voiceId = resolveVoiceId(mode);
  const voiceSettings = mode.voice.elevenlabs;

  let lastError;

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const response = await axios.post(
        `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`,
        {
          text,
          model_id: 'eleven_multilingual_v2', // covers English + Hindi + 27 other languages with one voice
          voice_settings: voiceSettings
        },
        {
          headers: {
            'xi-api-key': getApiKey(),
            'Content-Type': 'application/json',
            Accept: 'audio/mpeg'
          },
          responseType: 'arraybuffer',
          timeout: 30000
        }
      );

      fs.writeFileSync(outputPath, Buffer.from(response.data));
      return { audioPath: outputPath, wordTimestamps: null };
    } catch (err) {
      const status = err.response?.status;
      let msg = err.message;
      try {
        msg = Buffer.isBuffer(err.response?.data)
          ? JSON.parse(err.response.data.toString()).detail?.message || msg
          : msg;
      } catch { /* keep default msg */ }

      lastError = new Error(`ElevenLabs [${status ?? 'unknown'}]: ${msg}`);

      if (status === 401) throw new Error(`ElevenLabs auth failed — check ELEVENLABS_API_KEY. ${msg}`);

      const isRetryable = status === 429 || status === 500 || !status;
      if (!isRetryable || attempt === retries) throw lastError;

      const delay = baseDelay * Math.pow(2, attempt - 1);
      console.warn(`   [ElevenLabs] ⚠️ attempt ${attempt}/${retries} failed [${status}], retrying in ${delay / 1000}s...`);
      await sleep(delay);
    }
  }

  throw lastError;
}

module.exports = { generate };
