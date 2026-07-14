require('dotenv').config();
const axios = require('axios');

// As of mid-2026, Groq deprecated llama-3.3-70b-versatile and llama-3.1-8b-instant.
// These are the recommended replacements per Groq's own deprecation notice.
const DEFAULT_MODEL = 'openai/gpt-oss-120b';
const DEFAULT_FALLBACK_MODELS = ['qwen/qwen3.6-27b', 'openai/gpt-oss-20b'];

const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function getApiKey() {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) throw new Error('Missing GROQ_API_KEY in .env');
  return apiKey;
}

function getCandidateModels() {
  const primary = (process.env.GROQ_MODEL || DEFAULT_MODEL).trim();
  const fallbacks = process.env.GROQ_FALLBACK_MODELS
    ? process.env.GROQ_FALLBACK_MODELS.split(',').map(m => m.trim()).filter(Boolean)
    : DEFAULT_FALLBACK_MODELS;
  return [...new Set([primary, ...fallbacks])];
}

/**
 * @param {string} prompt - full prompt, expected to instruct JSON-only output
 * @param {object} opts - { retries, baseDelay }
 * @returns {Promise<object>} parsed JSON response
 */
async function generate(prompt, opts = {}) {
  const retries = opts.retries ?? 4;
  const baseDelay = opts.baseDelay ?? 4000;
  const apiKey = getApiKey();
  const modelNames = getCandidateModels();

  console.log(`   [Groq] candidates: ${modelNames.join(' -> ')}`);

  let lastFailures = [];

  for (let attempt = 1; attempt <= retries; attempt++) {
    const attemptFailures = [];

    for (const modelName of modelNames) {
      try {
        console.log(`   [Groq] trying ${modelName}...`);
        const response = await axios.post(
          GROQ_ENDPOINT,
          {
            model: modelName,
            messages: [{ role: 'user', content: prompt }],
            response_format: { type: 'json_object' },
            temperature: 0.9
          },
          {
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json'
            },
            timeout: 30000
          }
        );

        const raw = response.data?.choices?.[0]?.message?.content;
        if (!raw) throw new Error('Empty response from Groq');
        const cleaned = raw.replace(/```json|```/g, '').trim();
        return JSON.parse(cleaned);
      } catch (err) {
        const status = err.response?.status;
        const msg = err.response?.data?.error?.message || err.message;
        attemptFailures.push({ model: modelName, status, message: msg });
        console.error(`   [Groq] ⚠️ ${modelName} [${status ?? 'unknown'}]: ${msg}`);

        const isRetryable = status === 429 || status === 503 || !status;
        if (!isRetryable) continue; // try next model in chain immediately, no point retrying a 400
      }
    }

    lastFailures = attemptFailures;

    if (attempt === retries) {
      throw new Error(`Groq failed after ${retries} rounds: ${attemptFailures.map(f => `${f.model}[${f.status}]`).join(', ')}`);
    }

    const delay = baseDelay * Math.pow(2, attempt - 1);
    console.warn(`   [Groq] all candidates failed round ${attempt}, retrying in ${delay / 1000}s...`);
    await sleep(delay);
  }

  throw new Error(`Groq failed: ${lastFailures.map(f => `${f.model}[${f.status}]`).join(', ')}`);
}

module.exports = { generate };
