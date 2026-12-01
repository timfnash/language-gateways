# Learn the Script

This directory contains the public learning interface, its released audio and corpus assets, and the Python server that serves the app and connects it to shared sign-in and saved progress.

Railway builds this directory from the `learn-the-script` branch. The existing Railway service settings define the build folder, start command, and health check. Put changes for the live LTS site on that branch. Changes under this directory trigger an LTS deployment. Railway checks `/api/languages` before serving the new build.

The public site is [Learn the Script](https://lts.languagegateways.com/). Its existing routing service forwards traffic to the LTS app. Production credentials and the private user database are managed in Railway. The SQLite files under `site/data` contain public learning material. See [the scripture data notice](site/data/SCRIPTURE-NOTICE.md) and [audio sources](site/audio-sources.html) for attribution.

## Biblical Hebrew roots

The Root view uses a reference index in `site/data/hebrew-roots.json`. The builder uses the corpus’s lemma records and grammar index with the Open Scriptures Hebrew Lexicon revision documented in `pipeline/build_hebrew_roots.py`. See the [data notice](site/data/SCRIPTURE-NOTICE.md) for attribution.

To rebuild the index, unpack the bundled `site/data/arabic_frequency.db.xz` if needed, check out the pinned lexicon, and run this from the LTS directory.

```sh
python3 pipeline/build_hebrew_roots.py /path/to/HebrewLexicon \
  site/data/arabic_frequency.db site/data/word-morphology.db site/data/hebrew-roots.json
```
