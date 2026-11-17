# Разработка и тестирование

Описание продукта и остальные руководства — в [README проекта](../README.md).
Установка production, HTTPS, обновления и данные — в
[руководстве по эксплуатации](deployment.md).

## Окружение

- Node.js **26.13.0**; версия закреплена в `.nvmrc` и `package.json`.
- pnpm **10.28.2**: `npm install --global pnpm@10.28.2`.
- PostgreSQL **16** и отдельная база для разработки.

Скопируйте [.env.example](../.env.example) в `.env` и задайте `DATABASE_URL`,
`JWT_SECRET` и нужные способы входа. CLI миграций читает `DATABASE_URL` из
окружения процесса: перед запуском команды передайте переменную через shell
или выбранный локальный инструмент загрузки окружения. Compose передаёт её
через `env_file`. Не используйте рабочую базу для разработки и тестов.

## Локальный запуск

```sh
pnpm install --frozen-lockfile
pnpm run migrate
pnpm run start:dev
```

В другом терминале:

```sh
pnpm run dev:client
```

Интерфейс доступен на `http://localhost:5173`. Vite направляет `/api`,
`/socket.io` и `/avatars` на NestJS с портом 3000. При изменении `APP_PORT`
нужно также изменить адреса proxy в `frontend/vite.config.mjs`.

## Сборка

```sh
pnpm run build
pnpm run start:prod
```

`build:server` собирает NestJS в `dist/`, `build:client` — интерфейс в
`client-dist/`. Один процесс отдаёт страницы `/`, `/myboards`, `/board/:id`,
`/profile`, ресурсы `/assets`, аватары, API и Socket.IO. Для production
используйте настройки HTTPS из руководства по эксплуатации.

## Проверки

```sh
pnpm test --runInBand
pnpm run test:client
```

Серверные интеграционные тесты PostgreSQL включаются отдельно и проверяют
назначение тестового подключения. Пропущенные тесты без соответствующих
переменных окружения не означают успешную проверку БД. Для SQL-гонок,
миграций и браузерных тестов нужны отдельные временные базы.

Локальные `docker-compose.test.yml`, `frontend/playwright.config.mjs` и
`scripts/test-migrations.cjs` исключены из Git по политике проекта. Команды ниже
предполагают, что эти helpers подготовлены; чистый checkout их не содержит.

Изолированный Docker-запуск создаёт собственную сеть и PostgreSQL:

```sh
docker compose -p ohmyretro-check -f docker-compose.test.yml up --build --abort-on-container-exit --exit-code-from tests
docker compose -p ohmyretro-check -f docker-compose.test.yml down
```

Для браузерного запуска вне Docker установите Chromium и задайте `DATABASE_URL`
**временной тестовой базы**, а также тестовый `JWT_SECRET`:

```sh
pnpm exec playwright install chromium
pnpm run test:browser
```

Браузерный runner применяет миграции и запускает свой процесс NestJS.
По умолчанию используется Chromium; `PLAYWRIGHT_BROWSER=firefox` выбирает
установленный Firefox. `PLAYWRIGHT_BASE_URL` позволяет использовать уже
работающий изолированный сервер. Скриншоты и трассировки ошибок находятся
в `test-results/`. Проверки гостевого входа не заменяют проверки реальных
LDAP/OAuth-провайдеров.

## Структура исходников

- `frontend/src/pages` — страницы входа, списка досок, доски и профиля.
- `frontend/src/components` — формы и компоненты интерфейса.
- `frontend/src/lib/useBoard.js` — подключение к доске и подтверждение команд.
- `frontend/src/lib/board-state.js` — применение событий к состоянию клиента.
- `frontend/src/lib/policy.js` — доступность действий в интерфейсе; окончательное
  решение всегда принимает сервер.
- `frontend/src/lib/i18n.js` — русский и английский интерфейсы.
- `src/boards` — серверная работа досок, права, синхронизация и редактирование.
- `migrations` — последовательные SQL-миграции; применённые файлы не изменяют.
- `src/frontend` — выдача SPA и публичной конфигурации интерфейса.

Обычные ошибки API содержат безопасный `code` и `correlationId` для диагностики;
внутренние SQL-сообщения и пользовательские секреты клиенту не передаются.
Повтор команды сохраняет её исходный идентификатор и данные, а сервер повторно
проверяет актуальный доступ. Авторизация, блокировки редактирования и порядок
изменений требуют проверки серверными тестами, а не только браузером.

Приложение рассчитано на один серверный процесс. Несколько реплик требуют
отдельного решения для совместных блокировок, присутствия и доставки событий.
