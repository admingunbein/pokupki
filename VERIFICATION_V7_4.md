# Verification v7.4

- `node --test tests/*.test.js`: 75/75 pass (71 existing + 4 new SW/offline regression tests).
- `node --check src/app.js`, `node --check public/sw.js`, `node --check vite.config.js`: pass.
- Injection performed with fake `dist/assets/*.js,*.css`, both referenced in final SW and versioned cache key generated.
- Runtime test uses Node vm to simulate successful install when icons fail and offline navigation with network unavailable; returns precached HTML without any fetch attempt.
- Real Chromium offline navigation testing was attempted but local HTTP service was blocked by the browser's administrative network policy (ERR_BLOCKED_BY_ADMINISTRATOR). It is not claimed to have passed.
- Full Vite build and SQL integration tests not completed in this environment because `node_modules` is incomplete; CI must verify them. SQL unchanged.
- Physical iPhone test not performed.
