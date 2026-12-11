# Learn the Script (LTS)

Tim F Nash's letter-by-frequency reader for Biblical Greek, Biblical Hebrew and Arabic. Live at
https://lts.languagegateways.com/. This directory is the whole app; the repo also holds the unrelated
*Flourishing in Diversity* course (root `CLAUDE.md`, `site/`, `supabase/`): ignore it here.

**Shared rules:** `docs/DEVELOPMENT.md` is the working agreement that applies to everyone, whichever AI tool or
person is working (Mohammad's tool reads `AGENTS.md`, which points to the same file). Read it first; this file adds
Claude-specific notes.

## Hard rules

- **`learn-the-script` is the production branch** (Railway deploys it once production is connected to the repo: see
  `docs/DEVELOPMENT.md`). Never push to it directly and never merge without Tim's say-so. Work on `lts/<topic>` branches and open a PR into `learn-the-script`.
- Try risky changes on the **staging** branch (`learn-the-script-staging`) first: see `docs/DEVELOPMENT.md`.
- **Never commit secrets or user data.** `.env`, `*.db` (except `site/data/word-morphology.db`) and OAuth files are
  git-ignored. The repo is public. Production credentials and the user database live only in Railway.
- **Never point local code at the production database or a production Resend key.** `run-local.sh` refuses a
  non-SQLite `DATABASE_URL` unless `ALLOW_REMOTE_DB=1`. Local email is disabled by default.
- British English in UI text.

## Run locally

```bash
./run-local.sh            # http://localhost:8010, local SQLite user DB (user_data.dev.db)
```

First run creates `.venv`, installs `requirements.txt` and copies `.env.example` to `.env`.

## Layout

- `server.py`: stdlib HTTP server and API; `user_store.py` (accounts; SQLite locally, Postgres on Railway),
  `activity_store.py`, `account_notifications.py` (Resend), `shared_auth.py`, `word_morphology.py`.
- `site/`: front end (`learn-script.js`, `learn-script.css`, `index.html`) and `site/data/` learning material
  (public SQLite/JSON; `arabic_frequency.db.xz` is unpacked on start).
- `pipeline/`: data build scripts (for example `build_hebrew_roots.py`).
- Deployment: `railway.json` (Railpack, `python3 server.py --port $PORT`, health check `/api/languages`).

## Before opening a PR

Run the app, check the change in the browser, and say what you did and did not verify.
