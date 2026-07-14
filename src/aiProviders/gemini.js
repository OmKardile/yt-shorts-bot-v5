require('dotenv').config();
const { GoogleGenerativeAI } = require('@google/generative-ai');

const DEFAULT_MODEL = 'gemini-2.5-flash';
const DEFAULT_FALLBACK_MODELS = ['gemini-2.0-flash', 'gemini-2.5-flash-lite'];

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function getClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error('Missing GEMINI_API_KEY in .env');
  return new GoogleGenerativeAI(apiKey);
}

function getCandidateModels() {
  const primary = (process.env.GEMINI_MODEL || DEFAULT_MODEL).trim();
  const fallbacks = process.env.GEMINI_FALLBACK_MODELS
    ? process.env.GEMINI_FALLBACK_MODELS.split(',').map(m => m.trim()).filter(Boolean)
    : DEFAULT_FALLBACK_MODELS;
  return [...new Set([primary, ...fallbacks])];
}

function extractRetryDelayMs(message) {
  if (!message) return null;
  const secMatch = message.match(/Please retry in\s+([\d.]+)s/i);
  if (secMatch) return Math.ceil(Number(secMatch[1]) * 1000);
  const infoMatch = message.match(/"retryDelay":"(\d+)s"/i);
  if (infoMatch) return Number(infoMatch[1]) * 1000;
  return null;
}

function isQuotaZero(status, message) {
  if (status !== 429 || !message) return false;
  return /limit:\s*0/i.test(message) || /"limit"\s*:\s*0/i.test(message);
}

/**
 * @param {string} prompt - full prompt, expected to instruct JSON-only output
 * @param {object} opts - { retries, baseDelay }
 * @returns {Promise<object>} parsed JSON response
 */
async function generate(prompt, opts = {}) {
  const retries = opts.retries ?? 5;
  const baseDelay = opts.baseDelay ?? 5000;
  const modelNames = getCandidateModels();
  const genAI = getClient();

  console.log(`   [Gemini] candidates: ${modelNames.join(' -> ')}`);

  let lastFailures = [];

  for (let attempt = 1; attempt <= retries; attempt++) {
    const attemptFailures = [];
    let maxSuggestedDelay = 0;

    for (const modelName of modelNames) {
      const model = genAI.getGenerativeModel({
        model: modelName,
        generationConfig: { responseMimeType: 'application/json' }
      });

      try {
        console.log(`   [Gemini] trying ${modelName}...`);
        const result = await model.generateContent(prompt);
        const raw = result.response.text().replace(/```json|```/g, '').trim();
        return JSON.parse(raw);
      } catch (err) {
        const status = err?.status || err?.httpStatus || err?.code;
        const msg = err?.message || String(err);
        const lowerMsg = msg.toLowerCase();
        const quotaIsZero = isQuotaZero(status, msg);
        const suggestedDelay = extractRetryDelayMs(msg) ?? 0;

        maxSuggestedDelay = Math.max(maxSuggestedDelay, suggestedDelay);
        attemptFailures.push({ model: modelName, status, message: msg, quotaIsZero });
        console.error(`   [Gemini] ⚠️ ${modelName} [${status ?? 'unknown'}]: ${msg.split('\n')[0]}`);

        if (quotaIsZero) continue;

        const isRetryable =
          status === 429 || status === 503 ||
          lowerMsg.includes('quota') || lowerMsg.includes('rate') ||
          lowerMsg.includes('high demand') || lowerMsg.includes('service unavailable');

        if (!isRetryable) break;
      }
    }

    lastFailures = attemptFailures;

    const allQuotaZero = attemptFailures.length > 0 && attemptFailures.every(f => f.quotaIsZero);
    if (allQuotaZero) {
      throw new Error(`Gemini quota is 0 for all candidate models. Check aistudio.google.com/apikey for active access. ${attemptFailures.map(f => f.message).join(' | ')}`);
    }

    if (attempt === retries) {
      throw new Error(`Gemini failed after ${retries} rounds: ${attemptFailures.map(f => `${f.model}[${f.status}]`).join(', ')}`);
    }

    const delay = Math.max(baseDelay * Math.pow(2, attempt - 1), maxSuggestedDelay);
    console.warn(`   [Gemini] all candidates failed round ${attempt}, retrying in ${delay / 1000}s...`);
    await sleep(delay);
  }

  throw new Error(`Gemini failed: ${lastFailures.map(f => `${f.model}[${f.status}]`).join(', ')}`);
}

module.exports = { generate };
