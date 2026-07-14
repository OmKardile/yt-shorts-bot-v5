FROM node:20-slim

# yt-dlp needs Python. ffmpeg itself is NOT installed here on purpose — the
# ffmpeg-static npm package (already a dependency) downloads its own bundled
# binary during `npm install` below, and both pipeline.js and fetchGameplay.js
# already point yt-dlp at that exact binary via --ffmpeg-location. Installing
# a second system ffmpeg would be redundant.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-pip ca-certificates \
  && pip3 install --break-system-packages --no-cache-dir yt-dlp \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy manifest first so `npm install` is cached by Docker as long as
# package.json/package-lock.json haven't changed — faster rebuilds.
COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY . .

ENV NODE_ENV=production

# Render assigns $PORT dynamically at runtime — dashboard/server.js already
# reads it (falls back to DASHBOARD_PORT, then 4545, for local Docker runs).
EXPOSE 4545

CMD ["node", "dashboard/server.js"]
