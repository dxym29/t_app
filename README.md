# Webnovel Translator — NSFW Tencent Variant

This is a separate app variant based on `desktop-exe-migration`. The regular app and its production branch are not modified.

## Separate data and simultaneous use
- Regular app: keeps its existing SQLite database.
- NSFW local-server app: `./data/nsfw-webnovel-translator.sqlite`.
- NSFW Windows desktop app: `%APPDATA%\\Webnovel Translator NSFW\\webnovel-translator-nsfw.sqlite`.
- The NSFW app does not copy, migrate, or read the regular app's novels, chapters, or glossary.
- Local server port: `3001`; desktop app port: `43128`.
- The two apps can run at the same time without sharing a database.

## AI provider routing
- Normal Translate / Run Batch: Phase 1 uses Gemini.
- NSFW Translate / NSFW Batch: Phase 1 uses Tencent TokenHub `hy-mt3-pro`.
- Cleanup, auto-style, Glossary, and Phase 2 polish continue to use Gemini.
- NameLock and existing validation/save behavior remain enabled.
- Tencent long chapters are split internally into sequential requests.

## Configure the local-server app
1. Copy the regular app's `.env` into this separate NSFW app folder. This preserves the Gemini API keys without exposing them in the frontend.
2. Change `SQLITE_DATABASE_PATH=./data/nsfw-webnovel-translator.sqlite`. This is important: do not leave the original app's database path here.
3. Set `PORT=3001` and `HOST=127.0.0.1`.
4. Add your Tencent TokenHub key to `TENCENT_TOKENHUB_API_KEY`.
5. Keep the Tencent endpoint and model values shown in the sample unless your Tencent account specifies a different endpoint/model.
6. Start the local server:

```bash
npm install
npm run dev
```

Open `http://localhost:3001`.

## Configure the Windows desktop app
The EXE uses a separate settings file at `%APPDATA%\\Webnovel Translator NSFW\\.env`. On first launch it copies the existing regular app's Gemini settings if available, then adds blank Tencent settings. Add the Tencent key to this NSFW settings file. The EXE chooses its own isolated SQLite path automatically; no database path edit is needed.

## Environment file reference
- `DATABASE_MODE`: keep `sqlite` for local SQLite storage.
- `SQLITE_DATABASE_PATH`: database file for the local-server version only. Use the NSFW filename above.
- `PORT`: local-server HTTP port. Use `3001` so the regular app can keep its own port.
- `HOST`: bind to `127.0.0.1` for local-only access.
- `GEMINI_API_KEY`: primary Gemini key used by the normal Phase 1 translation and other Gemini tasks.
- `GEMINI_API_KEY_2` / `GEMINI_GLOSSARY_API_KEY`: glossary role credentials/fallback.
- `GEMINI_API_KEY_3` / `GEMINI_POLISH_API_KEY`: polish role credentials/fallback.
- `GEMINI_BACKUP_API_KEY_1..3`: optional Gemini backup keys for quota fallback.
- `TENCENT_TOKENHUB_API_KEY`: your Tencent TokenHub API key. Required only when pressing the NSFW Tencent button.
- `TENCENT_TOKENHUB_BASE_URL`: TokenHub OpenAI-compatible API endpoint.
- `TENCENT_HYMT3_MODEL`: TokenHub model identifier; default `hy-mt3-pro`.

Never share or commit the real `.env` file. Do not paste API keys into chat or screenshots.
