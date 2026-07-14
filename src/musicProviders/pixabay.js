// ── Provider interface ────────────────────────────────────────────────────────
// { name, isAvailable(), search(opts), download(track, destPath) }
//
// IMPORTANT — read before wiring this in:
// Pixabay's public, documented API (https://pixabay.com/api/docs/) covers
// images and videos only. There is a "Music" browsing section on the
// pixabay.com *website*, but no documented REST endpoint to search or
// download it programmatically — verified July 2026. Implementing this
// against a guessed/undocumented endpoint would silently break the moment
// Pixabay changes anything, with no official support to fall back on.
//
// This file exists so the provider slot is ready: isAvailable() returns
// false so musicEngine.js skips it automatically and falls through to
// Jamendo / local folder. If Pixabay ever ships a real music API (or you
// have access to a partner/undocumented endpoint), fill in search() and
// download() below — the interface contract is identical to the other
// providers, so nothing else needs to change.

const name = 'pixabay';

function isAvailable() {
  return false;
}

async function search() {
  throw new Error(
    'Pixabay has no documented public music API (images/video only) — this provider is a placeholder. ' +
    'It is automatically skipped; Jamendo or your local assets/music/ folder are used instead.'
  );
}

async function download() {
  throw new Error('Pixabay music download is not implemented — see the notice at the top of src/musicProviders/pixabay.js.');
}

module.exports = { name, isAvailable, search, download };
