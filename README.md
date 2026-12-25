# Edge XI application foundation

A web-only, read-only sports intelligence dashboard for the Edge XI project.

## Included
- Responsive dashboard with Overview, Fixtures, Predictions, Performance, Data Health and Basketball sections.
- Read-only API routes: `/api/health`, `/api/overview`, `/api/fixtures`, `/api/predictions`, `/api/performance`.
- Neon connection uses the existing `POSTGRES_URL` first, then `DATABASE_URL` or `NEON_DATABASE_URL`.
- No schema migrations, database writes, bookmaker integrations, Telegram, or automatic betting.
- Football market display matches the agreed scope: Home O0.5, Away O0.5, Total O1.5 and BTTS Yes.

## Local checks

```bash
node --check api/health.js
node --check api/overview.js
node --check api/fixtures.js
node --check api/predictions.js
node --check api/performance.js
```

Run locally with `npm install` and `npm run dev` after configuring a local `POSTGRES_URL`.

## Safety and deployment notes

- All API routes are GET-only and read-only.
- Do not publish predictions until historical fixtures, pre-match odds, model versions and settlement logic have been independently validated.
- Do not reuse legacy pickle models until their feature manifests have been audited for target leakage and temporal validity.
- The existing Vercel deployment contains two SportAPI.ai coverage-audit routes under `src/src/api`. Preserve those routes when integrating this application into that project. The current Vercel deployment is not replaced by this starter archive.
- Deploy to Preview first. Never promote to Production without an explicit review.
