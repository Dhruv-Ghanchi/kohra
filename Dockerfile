# Base image pinned by version AND digest so builds are reproducible and a re-tagged image can't
# slip in. Dependabot (.github/dependabot.yml) opens PRs when a newer digest is published;
# CI scans the built image with Trivy before merge.

# Build stage: install production dependencies only.
FROM node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS deps
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Runtime stage: Kohra runs `node server.js` and never needs a package manager, so the npm and
# corepack CLIs bundled with the base image are removed (they were the only scanner findings).
FROM node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
ENV NODE_ENV=production
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json server.js ./
COPY --chown=node:node server ./server
COPY --chown=node:node public ./public
USER node
EXPOSE 8080
CMD ["node", "server.js"]
