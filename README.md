# Webnovel Translator — NSFW Gemini + Local Fallback

Gemini remains the primary provider and the original application workflow is preserved. The only routing addition is a local HY-MT3 fallback for individual Gemini tasks explicitly blocked with `PROHIBITED_CONTENT`.

## NSFW paragraph routing and per-task fallback

- Phase 1 runs a local, zero-API-cost NSFW scanner over paragraph IDs before translation. The scanner uses conservative English and Chinese phrase patterns; it is a heuristic, not a guarantee that it matches Google's safety classifier.
- Risk-flagged paragraphs are replaced with protected paragraph-ID tokens in the single Gemini chapter request. This keeps the Gemini request count at one and prevents the flagged paragraph text from being sent to Gemini.
- Gemini translates the safe chapter content. Each flagged paragraph is then translated by local HY-MT3 using the exact same `masterPrompt` function and the immediately preceding/following source paragraphs as context; only the flagged paragraph is the SOURCE to translate.
- Protected paragraph tokens are validated and replaced by the corresponding local paragraph output. If Gemini still returns `PROHIBITED_CONTENT` after masking, a paragraph token is lost, or partial local translation fails validation, the complete original chapter is translated locally to avoid a corrupted mixed result.
- Gemini remains primary for source cleaning, glossary extraction, automatic glossary, novel style analysis, Phase 2 polish and corrective polish requests. If one of those Gemini API tasks returns `PROHIBITED_CONTENT`, only that task uses local HY-MT3 7B through Ollama.
- The next task returns to Gemini. Successful stages are not repeated.
- Quota, rate-limit, network, timeout, invalid output and other errors do not trigger local fallback; their original retry, backup-key, save and batch-skip behavior is retained.
- Existing prompts, phase order, NameLock, glossary logic, database, UI flow, and Excel import/export remain unchanged.
- Tencent TokenHub cloud API integration and settings have been removed.

## Local HY-MT3 setup

The fallback expects Ollama at `http://127.0.0.1:11434` and a compatible HY-MT3 7B model registered under the tag `hy-mt3-7b`. The EXE does not include or automatically download model weights. Import a compatible GGUF model locally (use the actual downloaded GGUF path):

```text
FROM C:\\Models\\hy-mt3-7b-q4_k_m.gguf
```

Save the above as `Modelfile`, then run:

```powershell
ollama create hy-mt3-7b -f .\\Modelfile
ollama list
```

Keep Ollama running while using the app. Confirm the exact tag shown by `ollama list` matches `HYMT3_LOCAL_MODEL`.

## Desktop .env

The EXE uses `%APPDATA%\\Webnovel Translator NSFW\\.env`. On first launch it copies the existing regular app's Gemini settings if available, then adds local fallback settings. Set:

```env
LOCAL_AI_BASE_URL=http://127.0.0.1:11434
HYMT3_LOCAL_MODEL=hy-mt3-7b
LOCAL_AI_TIMEOUT_MS=600000
```

The desktop app manages its own isolated SQLite database automatically.

## Build

```powershell
npm install
npm run desktop:dist
```

The Windows installer is produced by the branch's GitHub Actions workflow.
