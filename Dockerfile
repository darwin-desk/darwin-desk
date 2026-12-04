# One image for every backend service; docker-compose.yml picks the command.
FROM node:24-alpine
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter "!@darwin/web"
# .env and data/ are mounted at runtime and never baked into the image.
ENV NODE_ENV=production
