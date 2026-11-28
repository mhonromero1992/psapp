# PS-ACCESS API server. One image runs either program:
#   node dist/index.js      the API (default)
#   node dist/simulator.js  the Core Gateway simulator (demos and integration testing only)
# Runs the same on PSMBFI's servers (Docker / Podman / Kubernetes) or in a cloud.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY scripts ./scripts
COPY src ./src
COPY simulator ./simulator
RUN npm run build

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
RUN mkdir -p /app/data/uploads && chown -R node:node /app/data
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- "http://127.0.0.1:${PORT:-4000}/health/live" >/dev/null || exit 1
CMD ["node", "dist/index.js"]
