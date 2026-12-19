FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV PUPPETEER_SKIP_DOWNLOAD=true ELECTRON_SKIP_BINARY_DOWNLOAD=1
RUN npm install -g pnpm@11.25.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY index.html capacitor.config.json ./
COPY public ./public
COPY src ./src
RUN pnpm build && pnpm prune --prod
FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends chromium ca-certificates fonts-liberation && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node server ./server
COPY --chown=node:node src/reminders/model.js ./src/reminders/model.js
COPY --chown=node:node src/profile/model.js ./src/profile/model.js
COPY --chown=node:node package.json ./
RUN mkdir /data && chown node:node /data
USER node
ENV NODE_ENV=production ELO_DATA_DIR=/data CHROME_PATH=/usr/bin/chromium
EXPOSE 3443
VOLUME /data
CMD ["node","server/index.js","--production"]
