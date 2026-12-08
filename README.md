# Webnovel Translator — NSFW Tencent Variant

This is a separate app variant based on `desktop-exe-migration`. The regular Gemini app and its production branch are not changed.

## Provider routing
- Normal Translate / Run Batch: Phase 1 uses Gemini.
- NSFW Translate / NSFW Batch: Phase 1 uses Tencent TokenHub `hy-mt3-pro`.
- Cleanup, auto-style, Glossary, and Phase 2 polish continue to use the existing Gemini roles.
- NameLock and the existing save/validation flow remain enabled.
- Tencent Hy-MT3 has a 4,096-token input/output limit. Long chapters are internally divided into smaller sequential requests; no chunk controls are added to the UI.

## Tencent API setup
1. Copy `.env.example` to `.env` beside the app's `server.mjs`.
2. Put your Tencent TokenHub key in `TENCENT_TOKENHUB_API_KEY`.
3. Keep the Singapore/global endpoint unless your TokenHub account was activated in another region.
4. Restart the app after editing `.env`.

Never put API keys in the frontend or commit your real `.env` file.

## Run locally
```bash
npm install
npm run dev
```
Open http://localhost:3000.
