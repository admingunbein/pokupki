# v7 verification

- Base: full v6.2 source.
- Implemented: aggregate `all` tab, stable palette with category color_slot, source-category row tint, optional category label, category-scoped delete guard.
- Safety: no changes in `src/session-recovery.js`, `src/shopping-push-client.js`, `public/sw.js`, `public/push-sw-events.js`, `supabase/001_schema.sql` through `004_delete.sql`, or task logic.
- Backend: additive `supabase/005_category_colors.sql`; existing category rows assigned color slots without changing shopping_items; two new categories in same list receive unique slots under advisory transaction lock.
- Unit tests: 48/48 pass with `node --test tests/*.test.js`.
- PostgreSQL integration test provided for GitHub CI; not executed locally (PGlite absent).
- Vite build and real iPhone/supabase deployment: not verified locally.
