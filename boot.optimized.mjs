import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
const root=path.dirname(fileURLToPath(import.meta.url));
await import(pathToFileURL(path.join(root,'boot.mjs')).href + `?optimized=${Date.now()}`);
