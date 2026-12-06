# Developing Learn the Script

## Branches and deploys

| Branch | Deploys to | Use |
|---|---|---|
| `learn-the-script` | Production once its Railway service is connected to this repo (see below) | Merge PRs here only when Tim approves |
| `learn-the-script-staging` | Railway **staging** environment (connected, working) | Try changes online before production |
| `lts/<topic>` | Nothing | Work in progress; open a PR |

Flow: work on `lts/<topic>`, run `./run-local.sh`, push the branch over `learn-the-script-staging` to test online,
then PR into `learn-the-script`.

## Local environment

`./run-local.sh` uses a local SQLite user database (`user_data.dev.db`, git-ignored) and disables email.
Copy nothing from Railway's production variables into `.env`.

## Railway staging (set up Dec 2026)

- Environment `staging`, service source: GitHub repo `language-gateways`, branch `learn-the-script-staging`,
  root directory `/learn-the-script`, builder Railpack (from `railway.json`), no custom build command.
- Own Postgres; `DATABASE_URL` is a reference to it.
- Variables: `APP_BASE_URL` (the staging `.up.railway.app` address), `RESEND_API_KEY` (a separate staging key),
  `ACCOUNT_NOTIFICATION_FROM`, and `EMAIL_DELIVERY_DISABLED=true` unless testing email.
- Deliberately absent: `GOOGLE_CLIENT_*`, `LTS_RELAY_TOKEN` (when set, the server returns 404 to everything except
  `/api/languages`, so the site cannot be opened directly) and `LTS_RELAY_RELEASE`.
- Never attach the production custom domain (`lts.languagegateways.com`) to staging.

## Production (status when this was written)

The production service was **not** connected to GitHub (Settings → Source showed Connect Repo, root `/`); it was
deployed from a local folder with the Railway CLI, so pushes to `learn-the-script` did not deploy it. To connect it:
Connect Repo → `language-gateways`, branch `learn-the-script`, root directory `/learn-the-script`. That deploys
the branch's current code immediately, so do it only after the same code has been checked on staging.
