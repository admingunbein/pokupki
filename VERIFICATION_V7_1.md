# v7.1 verification

- Scope: UI checkbox speed and batched UI concurrency, no SQL/Push/Auth changes.
- Unit contract tests: 54 passed / 54 run.
- Browser smoke: one item moves to completed and back, counts/visibility updated; ~0.8 ms synchronous DOM operation in a minimal headless Chromium fixture.
- Backend PGlite integration tests were NOT run locally because the installed package files are incomplete. Run `npm ci && npm test && npm run build` in GitHub Actions before release.
- The published GitHub site and physical iPhones are NOT updated or tested by this artifact.

Safety invariants: persistent operation UUIDs, per-user queue isolation, sequential RPCs, no Supabase schema modification, no access/push modifications, visible error and automatic idempotent retry for unknown network outcomes. Other products remain tappable while one request is outstanding.
