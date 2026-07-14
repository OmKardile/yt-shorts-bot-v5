require('dotenv').config();
const fs = require('fs');
const axios = require('axios');

const BASE_URL = 'https://api.typecast.ai';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function getVoiceId(mode) {
  return (
    process.env[`TYPECAST_VOICE_ID_${mode.key.toUpperCase()}`]?.trim() ||
    process.env.TYPECAST_VOICE_ID?.trim() ||
    null
  );
}

/**
 * Extracts audio from the Typecast response — handles every known format.
 * Called twice per attempt: once with JSON response, once with arraybuffer,
 * because some Typecast accounts return raw MP3 bytes instead of JSON.
 */
function extractAudioFromJson(data) {
  if (!data) return null;

  // Plain base64 fields
  if (typeof data.audio === 'string'         && data.audio.length > 50)        return { type: 'base64', value: data.audio };
  if (typeof data.result?.audio === 'string' && data.result.audio.length > 50) return { type: 'base64', value: data.result.audio };
  if (typeof data.data  === 'string'         && data.data.length > 100)         return { type: 'base64', value: data.data };

  // URL-based delivery
  const url = data.url || data.audio_url || data.result?.url || data.result?.audio_url;
  if (typeof url === 'string' && url.startsWith('http')) return { type: 'url', value: url };

  return null; // nothing recognisable
}

async function saveAudio(extracted, outputPath) {
  if (extracted.type === 'base64') {
    fs.writeFileSync(outputPath, Buffer.from(extracted.value, 'base64'));
  } else if (extracted.type === 'buffer') {
    fs.writeFileSync(outputPath, Buffer.isBuffer(extracted.value)
      ? extracted.value
      : Buffer.from(extracted.value));
  } else if (extracted.type === 'url') {
    const dl = await axios.get(extracted.value, { responseType: 'arraybuffer', timeout: 30000 });
    fs.writeFileSync(outputPath, Buffer.from(dl.data));
  }
}

function buildBody(voiceId, text, voiceCfg, level) {
  const base = { voice_id: voiceId, text };
  if (level >= 3) return base;

  const body = {
    ...base,
    model: process.env.TYPECAST_MODEL || 'ssfm-v30',
    output: { volume: 100, audio_format: 'mp3' }
  };
  if (level < 2) {
    body.output.audio_tempo = voiceCfg.audio_tempo;
    body.output.audio_pitch = voiceCfg.audio_pitch;
  }
  if (level < 1) {
    body.prompt = { emotion_type: voiceCfg.emotion_type };
  }
  return body;
}

async function tryRequest(url, body, apiKey, responseType) {
  return axios.post(url, body, {
    headers: { 'X-API-KEY': apiKey, 'Content-Type': 'application/json' },
    responseType,
    timeout: 30000
  });
}

async function generate(text, outputPath, mode) {
  const apiKey = process.env.TYPECAST_API_KEY?.trim();
  if (!apiKey) throw new Error('Missing TYPECAST_API_KEY in .env');

  const voiceId = getVoiceId(mode);
  if (!voiceId) {
    throw new Error(
      'TYPECAST_VOICE_ID not set.\n' +
      'Go to typecast.ai → click a voice → copy the ID from the URL\n' +
      '(e.g. typecast.ai/voice/tc_abc123  →  TYPECAST_VOICE_ID=tc_abc123)'
    );
  }

  const voiceCfg = mode.voice.typecast;
  const endpoint = `${BASE_URL}/v1/text-to-speech`;
  const levels   = [0, 1, 2, 3];
  const labels   = ['full params', 'no emotion', 'no tempo/pitch', 'bare minimum'];

  for (const level of levels) {
    const body  = buildBody(voiceId, text, voiceCfg, level);
    const label = labels[level];

    if (level > 0) console.log(`   [Typecast] retrying with ${label}...`);

    let status, msg;

    // ── Pass 1: JSON response (most accounts) ──────────────────────────────
    try {
      const res = await tryRequest(endpoint, body, apiKey, undefined);

      // If axios gave us a Buffer (binary response), check immediately
      if (Buffer.isBuffer(res.data) && res.data.length > 100) {
        await saveAudio({ type: 'buffer', value: res.data }, outputPath);
        if (level > 0) console.log(`   [Typecast] ✓ worked with ${label} (binary response)`);
        return { audioPath: outputPath, wordTimestamps: null };
      }

      const extracted = extractAudioFromJson(res.data);
      if (extracted) {
        await saveAudio(extracted, outputPath);
        if (level > 0) console.log(`   [Typecast] ✓ worked with ${label}`);
        return { audioPath: outputPath, wordTimestamps: null };
      }

      // JSON response present but no audio field found — log keys and fall through to arraybuffer pass
      const keys = res.data && typeof res.data === 'object' ? Object.keys(res.data) : ['(non-object)'];
      console.warn(`   [Typecast] JSON response had no audio (keys: ${keys.join(', ')}) — trying arraybuffer...`);

    } catch (err) {
      status = err.response?.status;
      msg    = err.response?.data?.message || err.response?.data?.error || err.message;

      if (status === 401) throw new Error(`Typecast auth failed — check TYPECAST_API_KEY. ${msg}`);
      if (status === 402) throw new Error(`Typecast out of credits. ${msg}`);

      if (status === 422 && level < 3) {
        console.warn(`   [Typecast] 422 with ${label}, stripping more params...`);
        await sleep(400);
        continue; // skip arraybuffer pass, move to next level immediately
      }

      if (status && status !== 200) {
        if (level === 3) throw new Error(`Typecast [${status}]: ${msg}`);
        continue;
      }
      // Unknown error — fall through to arraybuffer pass
      console.warn(`   [Typecast] JSON pass error (${msg}), trying arraybuffer...`);
    }

    // ── Pass 2: arraybuffer (accounts that stream raw MP3) ─────────────────
    try {
      const res = await tryRequest(endpoint, body, apiKey, 'arraybuffer');

      if (res.data && res.data.byteLength > 100) {
        await saveAudio({ type: 'buffer', value: res.data }, outputPath);
        if (level > 0) console.log(`   [Typecast] ✓ worked with ${label} (arraybuffer)`);
        return { audioPath: outputPath, wordTimestamps: null };
      }

      console.warn(`   [Typecast] arraybuffer also empty (${res.data?.byteLength ?? 0} bytes)`);

    } catch (err) {
      const s = err.response?.status;
      const m = err.response?.data ? Buffer.from(err.response.data).toString().slice(0, 120) : err.message;
      if (s === 422 && level < 3) {
        console.warn(`   [Typecast] 422 (arraybuffer) with ${label}, moving to next level...`);
        await sleep(400);
        continue;
      }
      console.warn(`   [Typecast] arraybuffer pass also failed [${s ?? 'unknown'}]: ${m}`);
    }

    if (level === 3) {
      throw new Error(
        `Typecast failed all param levels and both response modes.\n` +
        `Voice "${voiceId}" may not be valid. Copy the ID from typecast.ai/voice/<id> into TYPECAST_VOICE_ID.`
      );
    }
  }
}

module.exports = { generate };
