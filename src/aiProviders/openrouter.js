require('dotenv').config();
const axios = require('axios');

const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// Free Qwen models on OpenRouter — falls through in order on failure
const DEFAULT_MODEL = 'qwen/qwen3-235b-a22b:free';
const DEFAULT_FALLBACK_MODELS = [
  'qwen/qwen3-30b-a3b:free',
  'meta-llama/llama-3.3-70b-instruct:free'
];

function getCandidateModels() {
  const primary = (process.env.OPENROUTER_MODEL || DEFAULT_MODEL).trim();
  const fallbacks = process.env.OPENROUTER_FALLBACK_MODELS
    ? process.env.OPENROUTER_FALLBACK_MODELS.split(',').map(m => m.trim()).filter(Boolean)
    : DEFAULT_FALLBACK_MODELS;
  return [...new Set([primary, ...fallbacks])];
}

/**
 * OpenRouter supports the OpenAI chat completions format.
 * We split our single prompt into system + user for best Qwen output:
 *   - system: persona/role (concise — Qwen follows this strictly)
 *   - user:   the actual task with all constraints
 *
 * @param {string} systemPrompt - role/persona
 * @param {string} userPrompt   - task content
 * @param {object} opts         - { retries, baseDelay }
 * @returns {Promise<object>} parsed JSON response
 */
async function generate(systemPrompt, userPrompt, opts = {}) {
  const retries = opts.retries ?? 4;
  const baseDelay = opts.baseDelay ?? 4000;
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) throw new Error('Missing OPENROUTER_API_KEY in .env');

  const modelNames = getCandidateModels();
  console.log(`   [OpenRouter] candidates: ${modelNames.join(' -> ')}`);

  let lastFailures = [];

  for (let attempt = 1; attempt <= retries; attempt++) {
    const attemptFailures = [];

    for (const modelName of modelNames) {
      try {
        console.log(`   [OpenRouter] trying ${modelName}...`);

        const response = await axios.post(
          ENDPOINT,
          {
            model: modelName,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user',   content: userPrompt   }
            ],
            temperature: 0.9,
            max_tokens: 1200,
            // response_format only works on some OpenRouter models — we
            // handle JSON extraction ourselves in case the model ignores it
            response_format: { type: 'json_object' }
          },
          {
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
              'HTTP-Referer': 'https://github.com/yt-shorts-bot',
              'X-Title': 'YT Shorts Bot'
            },
            timeout: 45000
          }
        );

        const raw = response.data?.choices?.[0]?.message?.content;
        if (!raw) throw new Error('OpenRouter returned empty content');

        // Strip any markdown fences the model may have added despite response_format
        const cleaned = raw.replace(/```json|```/g, '').trim();
        return JSON.parse(cleaned);

      } catch (err) {
        const status = err.response?.status;
        const msg = err.response?.data?.error?.message || err.message;
        attemptFailures.push({ model: modelName, status, message: msg });
        console.error(`   [OpenRouter] ⚠️  ${modelName} [${status ?? 'unknown'}]: ${msg}`);

        const isRetryable = status === 429 || status === 503 || !status;
        if (!isRetryable) continue; // try next model immediately, no wait
      }
    }

    lastFailures = attemptFailures;
    if (attempt === retries) {
      throw new Error(`OpenRouter failed after ${retries} rounds: ${attemptFailures.map(f => `${f.model}[${f.status}]`).join(', ')}`);
    }

    const delay = baseDelay * Math.pow(2, attempt - 1);
    console.warn(`   [OpenRouter] all candidates failed round ${attempt}, retrying in ${delay / 1000}s...`);
    await sleep(delay);
  }

  throw new Error(`OpenRouter failed: ${lastFailures.map(f => `${f.model}[${f.status}]`).join(', ')}`);
}

module.exports = { generate };
