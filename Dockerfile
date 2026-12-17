FROM node:26.13.0-alpine AS base
WORKDIR /app

FROM base AS package-manager
RUN npm install --global pnpm@10.28.2
COPY pnpm-lock.yaml package.json ./

FROM package-manager AS dependencies
RUN pnpm install --frozen-lockfile

FROM package-manager AS production-dependencies
RUN pnpm install --prod --frozen-lockfile

FROM dependencies AS build
COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY scripts/*.cjs scripts/*.d.cts ./scripts/
COPY frontend/index.html frontend/vite.config.mjs ./frontend/
COPY frontend/src ./frontend/src
COPY frontend/public ./frontend/public
RUN pnpm run build

FROM build AS browser-tools
RUN apk add --no-cache chromium openssl postgresql-client

FROM browser-tools AS test
COPY tsconfig.spec.json eslint.config.mjs .prettierrc entrypoint.sh ./
COPY test ./test
COPY frontend/playwright.ci.config.mjs ./frontend/
COPY frontend/tests ./frontend/tests
COPY scripts/ci ./scripts/ci
COPY scripts/migrate.sh ./scripts/
COPY migrations ./migrations
COPY assets/report-fonts ./assets/report-fonts
ENV PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium
CMD ["pnpm", "run", "test:browser"]

FROM base AS runtime
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
ENV NODE_ENV=production
RUN apk add --no-cache postgresql16-client \
    && mkdir -p /app/static/avatars
COPY package.json LICENSE THIRD_PARTY_NOTICES.md ./
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/client-dist ./client-dist
COPY src/i18n/lang/*.json ./src/i18n/lang/
COPY scripts/app-config.cjs scripts/app-path.cjs scripts/ai-summary-config.cjs scripts/ai-summary-document.cjs scripts/avatars.cjs scripts/migrate.cjs scripts/migrate.sh scripts/pg-client.cjs scripts/backup-runtime.cjs ./scripts/
COPY scripts/backup ./scripts/backup/
COPY --chmod=755 scripts/backup-command ./scripts/
COPY migrations ./migrations
COPY assets/report-fonts ./assets/report-fonts
COPY --chmod=755 entrypoint.sh ./
RUN ln -s /app/scripts/backup-command /usr/local/bin/backup \
    && ln -s /app/scripts/backup-command /usr/local/bin/inspect \
    && ln -s /app/scripts/backup-command /usr/local/bin/restore
ARG OHMYRETRO_BUILD_REVISION
RUN printf '%s\n' "$OHMYRETRO_BUILD_REVISION" > /app/build-revision
EXPOSE 3000
ENTRYPOINT ["/app/entrypoint.sh"]
