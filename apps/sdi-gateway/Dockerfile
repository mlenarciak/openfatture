FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS build
WORKDIR /build
# Lock the receiver on its own. Changes in the web, API and infrastructure workspaces
# must not roll either SdI task definition.
COPY apps/sdi-gateway/package.json apps/sdi-gateway/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY apps/sdi-gateway/src ./apps/sdi-gateway/src
WORKDIR /build/apps/sdi-gateway
RUN ../../node_modules/.bin/esbuild src/server.ts --bundle --platform=node --target=node24 --format=cjs --outfile=/artifact/server.cjs

FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS runtime
ENV NODE_ENV=production
ENV PORT=8080
WORKDIR /app
COPY --from=build --chown=node:node /artifact/server.cjs ./server.cjs
USER node
EXPOSE 8080
CMD ["node", "server.cjs"]
