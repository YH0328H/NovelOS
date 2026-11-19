# NovelOS

AI-Native Creative Ecosystem for long-form fiction creation.

## Current status

This repository is the initial engineering scaffold. It is not yet the complete NovelOS application.

## Architecture baseline

- Desktop: Tauri 2 + React + TypeScript + Vite (desktop shell integration is a later task)
- Backend: Python 3.12+ + FastAPI + Pydantic
- Persistence: SQLite initially; SQLAlchemy/Alembic are introduced with the Project Domain task
- Architecture: modular monolith
- API: versioned REST; SSE for long-running task updates when implemented

## Run backend

```bash
cd apps/backend
python -m venv .venv
# Windows: .venv\\Scripts\\activate
# macOS/Linux: source .venv/bin/activate
pip install -e '.[dev]'
uvicorn novelos_api.main:app --reload --port 8000
```

Open http://127.0.0.1:8000/health and http://127.0.0.1:8000/docs.

## Run desktop UI

```bash
cd apps/desktop
npm install
npm run dev
```

## Run backend tests

```bash
cd apps/backend
pytest
```

## Engineering rules

1. Project-scoped data access must validate `project_id` on the backend.
2. Agents must not write Canon directly.
3. Formal project changes must pass through the Project State Manager.
4. Model providers must be accessed through the Model Gateway abstraction.
5. Do not turn provisional choices into permanent architecture without an ADR.
