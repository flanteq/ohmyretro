FROM node:26.13.0-alpine AS base
RUN apk add --no-cache postgresql-client \
  && npm install --global pnpm@10.28.2
WORKDIR /app

FROM base AS dependencies
COPY pnpm-lock.yaml package.json ./
RUN pnpm install --frozen-lockfile

FROM dependencies AS browser-tools
RUN apk add --no-cache chromium openssl

FROM dependencies AS build
COPY . .
RUN pnpm run build

FROM browser-tools AS test
COPY . .
RUN pnpm run build
ENV PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium
CMD ["pnpm", "run", "test:browser"]

FROM build AS runtime
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
EXPOSE 3000
ENTRYPOINT ["/app/entrypoint.sh"]
