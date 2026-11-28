# Learn the Script

This directory contains the public learning interface, its released audio and corpus assets, and the Python server that serves the app and connects it to shared sign-in and saved progress.

Railway builds this directory from the `learn-the-script` branch. The existing Railway service settings define the build folder, start command, and health check. Put changes for the live LTS site on that branch. Changes under this directory trigger an LTS deployment. Railway checks `/api/languages` before serving the new build.

The public site is [Learn the Script](https://lts.languagegateways.com/). Its existing routing service forwards traffic to the LTS app. Production credentials and the private user database are managed in Railway. The SQLite files under `site/data` contain public learning material. See [the scripture data notice](site/data/SCRIPTURE-NOTICE.md) and [audio sources](site/audio-sources.html) for attribution.
