const gTTS = require('node-gtts');

/**
 * @returns {Promise<{audioPath: string, wordTimestamps: null}>}
 */
async function generate(text, outputPath, mode, language) {
  const lang = language.iso6391; // 'en' or 'hi' — both supported by Google Translate TTS
  const tts = gTTS(lang);

  return new Promise((resolve, reject) => {
    tts.save(outputPath, text.replace(/\s+/g, ' ').trim(), (err) => {
      if (err) return reject(new Error(`gTTS failed: ${err.message}`));
      resolve({ audioPath: outputPath, wordTimestamps: null });
    });
  });
}

module.exports = { generate };
