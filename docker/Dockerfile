FROM node:24.22.3-bookworm-slim AS build
WORKDIR /app
RUN npm install -g pnpm@11.25.0
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build && pnpm --filter @memrova/web build
RUN CI=true pnpm install --prod --frozen-lockfile
FROM node:24.22.3-bookworm-slim
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json /app/LICENSE ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/skills ./skills
COPY --from=build --chown=node:node /app/apps/web/dist ./dist/apps/web/dist
RUN mkdir /data && chown node:node /data
ENV MEMROVA_HOME=/data
USER node
ENTRYPOINT ["node","dist/apps/cli/index.js"]
CMD ["server","start","--web"]
