# «Покупки» v7.2 — проверка

- Исходная база: опубликованный ранее архив `POKUPKI_V7_1_FULL_SOURCE.zip`.
- `node --check src/app.js`, `node --check src/task-status-queue.js` — успешно.
- `node --test tests/*.test.js` — **63 из 63 пройдены**.
- Мобильный Chromium: изолированный DOM-тест с оригинальными функциями `taskMarkup()` и `paintTaskImmediately()`: первое и второе задания переходят в «Выполнено» без перерисовки остальных кнопок; возврат задания работает; счётчики корректны.
- Полная сборка Vite и PostgreSQL/PGlite интеграционные тесты здесь **не выполнялись**, так как npm-зависимости недоступны (`npm ci --offline` — ENOTCACHED). Их нужно выполнить в GitHub Actions.
- Сохранены неизменными: SQL-миграции, `src/session-recovery.js`, `src/shopping-push-client.js`, `public/sw.js`, `public/push-sw-events.js`, `src/shopping-status-queue.js`.
- На физическом iPhone не проверялось.
