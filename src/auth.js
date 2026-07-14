/**
 * Run this ONCE to get your YouTube refresh token:
 *   node src/auth.js
 *
 * Prerequisites:
 *   1. Google Cloud Console → New Project
 *   2. Enable YouTube Data API v3
 *   3. OAuth 2.0 Client ID (Web Application)
 *   4. Add redirect URI: http://localhost:3000/callback
 *   5. Copy Client ID + Secret to .env
 *   6. On the OAuth consent screen, add your own Gmail as a Test User
 *      (otherwise Google blocks the login with "access_denied")
 */

require('dotenv').config();
const { google } = require('googleapis');
const http = require('http');
const { URL } = require('url');

const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly'
];

async function getRefreshToken() {
  const oauth2Client = new google.auth.OAuth2(
    process.env.YOUTUBE_CLIENT_ID,
    process.env.YOUTUBE_CLIENT_SECRET,
    'http://localhost:3000/callback'
  );

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    prompt: 'consent'
  });

  console.log('\n🔗 Open this URL in your browser:\n');
  console.log(authUrl);
  console.log('\n⏳ Waiting for authorization on http://localhost:3000 ...\n');

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const qs = new URL(req.url, 'http://localhost:3000').searchParams;
        const code = qs.get('code');
        if (!code) return;

        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<h1 style="font-family:sans-serif">✅ Done! You can close this tab.</h1>');

        const { tokens } = await oauth2Client.getToken(code);
        server.close();

        console.log('\n✅ Authorization successful!\n');
        console.log('Add this to your .env:\n');
        console.log(`YOUTUBE_REFRESH_TOKEN=${tokens.refresh_token}\n`);
        resolve(tokens.refresh_token);
      } catch (err) {
        reject(err);
      }
    });

    server.listen(3000);
    server.on('error', reject);
  });
}

getRefreshToken().catch(err => {
  console.error('❌ Auth failed:', err.message);
  process.exit(1);
});
