# Покупки v4 — проверка

Выполнены локально (без сети):

```sh
node --check src/app.js
node --check src/domain.js
node --test tests/domain.test.js tests/ui-contract.test.js tests/session-recovery.test.js tests/categories.test.js
```

**Результат:** 21/21 unit/static тестов прошли.

Подготовлен `tests/categories.integration.js`: проверяет на настоящем PostgreSQL-движке PGlite повторный запуск миграции, сохранение старых товаров, появление категорий на двух аккаунтах, RLS, запрет записи без RPC, защиту от повторов, совместимость старых функций. Он выполняется командой `npm test` в GitHub Actions вместе с существующими `backend.integration.js` и `tasks.integration.js`.

В рабочем контейнере `npm ci` не завершился из-за недоступности npm-реестра: полной сборки Vite и PGlite-интеграции **локально не было**. После загрузки в GitHub Actions нужно дождаться зелёных тестов и сборки. Изменения на реальном iPhone здесь также не проверялись.

Контроль безопасности: **не изменены** `public/sw.js`, `public/push-sw-events.js`, `src/shopping-push-client.js`, `src/session-recovery.js`, `src/config.js`, `supabase/001_schema.sql`, `supabase/002_tasks.sql`, `.github/workflows/pages.yml`. Ключ `pokupki-auth:...` оставлен без изменений.

### v6

- 32 локальных модульных/контрактных теста: PASS (`node --test tests/*.test.js`).
- Node.js syntax checks for changed JS: PASS.
- Mobile Chromium static preview: visible active indicator = 7px, button background transparent, fixed `+` X = 322px before and after category-rail scroll, rail is scrollable: PASS.
- SQL migration `supabase/004_delete.sql`: peer-reviewed source code, not executed on production database.
- `tests/deletion.integration.js` covers RLS, idempotency, stale rows and non-destructive category deletion; requires dependencies in GitHub CI.
- Full Vite build, PGlite integration tests and real iPhone tests: pending GitHub Actions / user verification.
