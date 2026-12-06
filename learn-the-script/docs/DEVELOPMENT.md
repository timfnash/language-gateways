# Developing Learn the Script

## Branches and deploys

| Branch | Deploys to | Use |
|---|---|---|
| `learn-the-script` | Production (lts.languagegateways.com) | Merge PRs here only when Tim approves |
| `learn-the-script-staging` | Railway **staging** environment | Try changes online before production |
| `lts/<topic>` | Nothing | Work in progress; open a PR |

Flow: work on `lts/<topic>`, run `./run-local.sh`, optionally push the branch over `learn-the-script-staging`
to test online, then PR into `learn-the-script`.

## Local environment

`./run-local.sh` uses a local SQLite user database (`user_data.dev.db`, git-ignored) and disables email.
Copy nothing from Railway's production variables into `.env`.

## One-off Railway staging setup (in the Railway dashboard)

1. Project → Environments → **New environment** → duplicate production, name it `staging`.
2. In staging, for the LTS service: Settings → Source → branch `learn-the-script-staging`.
3. Give staging its **own Postgres database** (not a copy of the production connection string) and set its
   `DATABASE_URL` to that.
4. Staging variables: a Resend **test** key (or `EMAIL_DELIVERY_DISABLED=true`), `APP_BASE_URL` set to the staging
   URL, a separate Google OAuth client if Google sign-in is needed (add the staging callback URL), and
   `LTS_RELAY_TOKEN`/`SHARED_AUTH_*` only if staging should use them.
5. In production, confirm the service source is `learn-the-script` and nothing else.
