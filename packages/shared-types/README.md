# Shared Types

`openapi.json` and `api.d.ts` are generated transport contracts, not domain models.
Run `npm run contracts:generate` from the desktop package after a backend schema change, and `npm run contracts:check` to detect drift without writing files. The generator uses the project's backend virtual environment (or the explicit `NOVELOS_PYTHON` executable) and never starts a server or database.
