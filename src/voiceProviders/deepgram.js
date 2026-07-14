require('dotenv').config();
const fs = require('fs');
const axios = require('axios');

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function getApiKey() {
  const apiKey = process.env.DEEPGRAM_API_KEY?.trim();
  if (!apiKey) throw new Error('Missing DEEPGRAM_API_KEY in .env');
  return apiKey;
}

function resolveVoice(mode) {
  return (
    process.env[`DEEPGRAM_VOICE_${mode.key.toUpperCase()}`]?.trim() ||
    mode.voice.deepgram.voiceEn ||
    'aura-asteria-en' // documented stable default
  );
}

/**
 * @returns {Promise<{audioPath: string, wordTimestamps: null}>}
 */
async function generate(text, outputPath, mode, language, retries = 3, baseDelay = 2500) {
  if (!language.deepgramSupported) {
    throw new Error(`Deepgram Aura has no ${language.label} voices — English only.`);
  }

  const voice = resolveVoice(mode);
  let lastError;

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const response = await axios.post(
        'https://api.deepgram.com/v1/speak',
        { text },
        {
          headers: {
            Authorization: `Token ${getApiKey()}`,
            'Content-Type': 'application/json'
          },
          params: { model: voice, encoding: 'mp3' },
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
        msg = Buffer.isBuffer(err.response?.data) ? err.response.data.toString() : msg;
      } catch { /* keep default msg */ }

      lastError = new Error(`Deepgram [${status ?? 'unknown'}]: ${msg}`);

      if (status === 401) throw new Error(`Deepgram auth failed — check DEEPGRAM_API_KEY. ${msg}`);
      if (status === 400) throw new Error(`Deepgram rejected the voice "${voice}" — set DEEPGRAM_VOICE_${mode.key.toUpperCase()} to a valid model from developers.deepgram.com/docs/tts-models. ${msg}`);

      const isRetryable = status === 429 || status === 503 || !status;
      if (!isRetryable || attempt === retries) throw lastError;

      const delay = baseDelay * Math.pow(2, attempt - 1);
      console.warn(`   [Deepgram] ⚠️ attempt ${attempt}/${retries} failed [${status}], retrying in ${delay / 1000}s...`);
      await sleep(delay);
    }
  }

  throw lastError;
}

module.exports = { generate };
