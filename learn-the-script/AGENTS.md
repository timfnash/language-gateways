# Instructions for any AI coding tool or person working on Learn the Script (LTS)

This file is the entry point for tools that read `AGENTS.md` (for example ChatGPT/Codex). Claude reads `CLAUDE.md`,
which points to the same rules. **The rules themselves live in `docs/DEVELOPMENT.md`: read it first and follow it.**
Do not keep a separate copy of the rules in your own tool's settings.

## Non-negotiables (summary; the detail is in `docs/DEVELOPMENT.md`)

1. **Work on a branch and open a pull request.** Branch from `learn-the-script` (name it `lts/<topic>`). Do not push
   straight to `learn-the-script`: merging a pull request into it **deploys production** on Railway.
2. **Test on staging before merging.** Push the same commit to `learn-the-script-staging`, check the Railway staging
   site, then merge. Say in the pull request what you tested and what you did not.
3. **Keep production out of local and staging.** Local runs use `./run-local.sh` (SQLite, email off). Never copy
   production keys, variables or the production database into a local file, a staging variable or a commit.
4. **No secrets or user data in the repo.** It is public. `.env`, `*.db` (except `site/data/word-morphology.db`) and
   OAuth files are git-ignored: keep it that way.
5. **Announce anything unusual**, such as a production deploy by CLI or a change to Railway settings, to Tim and
   Mohammad.
6. British English in anything users read.

## Running it

```bash
cd learn-the-script
./run-local.sh        # http://localhost:8010
```
