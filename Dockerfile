FROM node:20-alpine

# psql + pnpm
RUN apk add --no-cache postgresql-client \
  && corepack enable \
  && corepack prepare pnpm@10.28.2 --activate

WORKDIR /app

COPY pnpm-lock.yaml package.json ./
RUN pnpm install --frozen-lockfile

COPY . .

RUN pnpm run build

# копируем entrypoint
COPY entrypoint.sh /entrypoint.sh

EXPOSE 3000

ENTRYPOINT ["/entrypoint.sh"]
