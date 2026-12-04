# One image for every backend service; docker-compose.yml picks the command.
FROM node:24-alpine
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter "!@darwin/web"
# .env and data/ are mounted at runtime and never baked into the image.
ENV NODE_ENV=production
# The container has no IPv6 and connects to Google APIs from the VPS often take
# longer than Node's default 250 ms per-address attempt, so every Gemini call
# failed with ETIMEDOUT.
ENV NODE_OPTIONS=--network-family-autoselection-attempt-timeout=2000
