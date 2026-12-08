# Webnovel Translator — NSFW Tencent Variant

This is a separate app variant based on `desktop-exe-migration`. The regular Gemini app and its production branch are not changed.

## Provider routing
- Normal Translate / Run Batch: Phase 1 uses Gemini.
- NSFW Translate / NSFW Batch: Phase 1 uses Tencent TokenHub `hy-mt3-pro`.
- Cleanup, auto-style, Glossary, and Phase 2 polish continue to use the existing Gemini roles.
- NameLock and the existing save/validation flow remain enabled.
- Tencent Hy-MT3 has a 4,096-token input/output limit. Long chapters are internally divided into smaller sequential requests; no chunk controls are added to the UI.

## Tencent API setup
1. For the local-server version, copy your existing app `.env` into this separate app folder so the current database and Gemini settings remain available; add `TENCENT_TOKENHUB_API_KEY` and set `PORT=3001` so it does not collide with the regular local server.
2. If you want a separate database instead, use the sample `.env.example` and set `SQLITE_DATABASE_PATH` to a new file.
3. Keep the Singapore/global endpoint unless your TokenHub account was activated in another region.
4. Restart the app after editing `.env`.

The Electron build uses a separate settings folder and port 43128, but points to the existing SQLite database in `%APPDATA%\\Webnovel Translator\\webnovel-translator.sqlite` so existing novels and glossary remain shared. Do not run the original and NSFW Electron apps against the same SQLite database at the same time. Never put API keys in the frontend or commit your real `.env` file.

## Run locally
```bash
npm install
npm run dev
```
Open http://localhost:3001.
