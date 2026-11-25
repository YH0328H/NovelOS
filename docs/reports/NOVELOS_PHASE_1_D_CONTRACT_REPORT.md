# NovelOS Phase 1-D API contract

2026-11-19: Windows x64, Node 24.22.3, npm 11.19.1, Python 3.12.16.

FastAPI exports OpenAPI 3.1. Versioned health and the legacy alias share the handler. The desktop consumes the generated health type and checks runtime data; request errors use a shared DTO.

Pinned dev dependency: openapi-typescript 7.13.0. Install with scripts disabled exited 0, adding 22 packages without existing version drift.

| Check | Result |
| --- | --- |
| `npm run contracts:generate` and `npm run contracts:check`, twice | Exit 0; both artifact SHA-256s unchanged |
| `npm run lint`, `npm run format:check`, `npm run type-check`, `npm test`, `npm run build` | Exit 0 each; 1 test and Vite production bundle |
| `python -m ruff check .`, `python -m ruff format --check .`, `python -m mypy novelos_api` | Exit 0 each |
| `python -m pytest --basetemp <unique .cache path>` | Initial 1: export had not been generated; subsequent 0: 16 passed |

The contract test compares live OpenAPI with the export and verifies actual success and error bodies. Existing Starlette/httpx deprecation is non-blocking. Native runtime validation is a separate gate. This evidence is recorded in the 1-D implementation commit.
