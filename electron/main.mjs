import { app, BrowserWindow, dialog, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import dotenv from 'dotenv';
import { DatabaseSync } from 'node:sqlite';
import { createClient } from '@supabase/supabase-js';
import { createSqliteStore } from './sqlite-store.mjs';
import { migrateSupabaseSnapshot } from './sqlite-migration.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const PORT = 43127;
app.setPath('userData', path.join(app.getPath('appData'), 'Webnovel Translator'));
const BASE_URL = `http://127.0.0.1:${PORT}`;
let mainWindow;
let shubaVerifyWindow = null;

async function writeStartupLog(message) {
  try {
    const logPath = path.join(app.getPath('userData'), 'startup.log');
    await fs.mkdir(path.dirname(logPath), { recursive: true });
    await fs.appendFile(logPath, `[${new Date().toISOString()}] ${message}\n`, 'utf8');
  } catch {}
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      // Show a visible startup window immediately; database migration and the
      // local server can take time on a first launch.
      mainWindow = new BrowserWindow({
        width: 760,
        height: 420,
        resizable: false,
        center: true,
        autoHideMenuBar: true,
        backgroundColor: '#111318',
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
      });
      await mainWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`
        <!doctype html><html><head><meta charset="utf-8"><title>Webnovel Translator</title>
        <style>body{margin:0;background:#111318;color:#f2f2f2;font:16pxSegoe UI,Arial;display:grid;place-items:center;height:100vh}
        main{text-align:center}h2{font-weight:600;letter-spacing:.3px}p{color:#aeb4c0}.dot{display:inline-block;width:7px;height:7px;border-radius:50%;background:#d5b56b;margin:0 4px;animation:p 1s infinite alternate}@keyframes p{to{opacity:.25}}</style></head>
        <body><main><h2>Webnovel Translator</h2><p>App စတင်နေပါတယ်။ ခဏစောင့်ပေးပါ။</p><span class="dot"></span><span class="dot"></span><span class="dot"></span></main></body></html>`));
      await writeStartupLog('Startup window displayed.');

      process.chdir(app.getAppPath());
      const envPath = path.join(app.getPath('userData'), '.env');
      await fs.mkdir(path.dirname(envPath), { recursive: true });
      const templatePath = path.join(app.getAppPath(), 'electron', '.env.example');
      const template = await fs.readFile(templatePath, 'utf8');
      let existingEnv = '';
      try { existingEnv = await fs.readFile(envPath, 'utf8'); }
      catch { existingEnv = ''; }
      // Remove only blank duplicate legacy aliases introduced by the previous
      // oversized template. Never remove or rewrite a populated key/value.
      const obsoleteBlankAliases = /^(\\s*)(?:GEMINI_API_KEY_[23]|GEMINI_FALLBACK_API_KEY_\\d+)(\\s*=\\s*)$/;
      existingEnv = existingEnv.split(/\\r?\\n/).filter(line => !obsoleteBlankAliases.test(line)).join('\\n');
      // Preserve every existing setting and secret. Add only missing variable
      // names from the 13-slot template so upgrades gain the intended key slots safely.
      const existingNames = new Set(
        existingEnv.split(/\r?\n/)
          .map(line => line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/))
          .filter(Boolean)
          .map(match => match[1])
      );
      const missingLines = template.split(/\r?\n/).filter(line => {
        const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
        return match && !existingNames.has(match[1]);
      });
      if (!existingEnv.trim()) {
        await fs.writeFile(envPath, template, { encoding: 'utf8', flag: 'w' });
      } else if (missingLines.length) {
        await fs.appendFile(envPath, (existingEnv.endsWith('\n') ? '' : '\n') +
          '\n# Added automatically by app update: new Gemini key slots\n' + missingLines.join('\n') + '\n', 'utf8');
        await writeStartupLog('Added ' + missingLines.length + ' missing environment variable slots without changing existing values.');
      }
      dotenv.config({ path: envPath });
      await writeStartupLog('Environment file loaded.');

      const databasePath = path.join(app.getPath('userData'), 'webnovel-translator.sqlite');
      let migrationComplete = false;
      try {
        const checkDb = new DatabaseSync(databasePath);
        try {
          migrationComplete = Boolean(checkDb.prepare('SELECT migration_key FROM app_migrations WHERE migration_key = ?').get('supabase-snapshot-v1'));
        } catch {}
        checkDb.close();
      } catch {}

      if (!migrationComplete && process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
        await writeStartupLog('Starting initial Supabase to SQLite migration.');
        const remote = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
        const migrated = await migrateSupabaseSnapshot({ supabase: remote, databasePath });
        await writeStartupLog('Supabase to SQLite migration verified: ' + JSON.stringify(migrated.counts));
      } else if (!migrationComplete) {
        const local = createSqliteStore(databasePath);
        local.close();
        await writeStartupLog('Initialized an empty SQLite database; no Supabase credentials configured.');
      } else {
        await writeStartupLog('Existing SQLite migration marker found.');
      }

      process.env.DATABASE_MODE = 'sqlite';
      process.env.SQLITE_DATABASE_PATH = databasePath;
      process.env.PORT = String(PORT);
      process.env.HOST = '127.0.0.1';

      if (!process.env.GEMINI_API_KEY) {
        throw new Error('Gemini API settings မတွေ့ပါ။ %APPDATA%\\Webnovel Translator\\.env ဖိုင်ထဲမှာ GEMINI_API_KEY ကို ဖြည့်ပေးပါ။');
      }

      await writeStartupLog('Loading Gemini safety and usage monitor.');
      await import('../gemini-safety.mjs');
      await writeStartupLog('Starting local backend.');
      await import('../boot.optimized.mjs');
      let ready = false;
      for (let attempt = 0; attempt < 80; attempt++) {
        try {
          const response = await fetch(BASE_URL, { signal: AbortSignal.timeout(1000) });
          if (response.ok) { ready = true; break; }
        } catch {}
        await delay(250);
      }
      if (!ready) throw new Error('Local Webnovel Translator server did not become ready.');
      await writeStartupLog('Local backend is ready; loading application window.');

      mainWindow.setResizable(true);
      mainWindow.setSize(1440, 940);
      mainWindow.setMinimumSize(1000, 700);
      mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        let host = '';
        try { host = new URL(url).hostname; } catch {}
        if (host === 'www.69shuba.com' || host === '69shuba.com' || host.endsWith('.69shuba.com')) {
          // Reuse one verification window for the whole import batch. The
          // renderer may request verification for every chapter, but that
          // must never create one BrowserWindow per chapter.
          if (shubaVerifyWindow && !shubaVerifyWindow.isDestroyed()) {
            if (shubaVerifyWindow.isMinimized()) shubaVerifyWindow.restore();
            // Reuse the same BrowserWindow, but navigate it to the exact URL
            // that needs verification so its rendered HTML can be handed to
            // the backend cache. Merely focusing the old catalog page meant
            // chapter requests kept retrying against Cloudflare.
            const currentUrl = shubaVerifyWindow.webContents.getURL();
            if (currentUrl !== url && !shubaVerifyWindow.webContents.isLoading()) {
              shubaVerifyWindow.loadURL(url).catch(error => writeStartupLog('69shuba verification navigation failed: ' + String(error?.message || error)));
            }
            shubaVerifyWindow.focus();
            return { action: 'deny' };
          }
          const verifyWindow = shubaVerifyWindow = new BrowserWindow({
            parent: mainWindow, width: 1120, height: 820, show: true,
            title: '69书吧 — Browser Verification',
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
          });
          const verifySession = verifyWindow.webContents.session;
          let syncBusy = false;
          const sync69shubaSession = async (includePage = true) => {
            if (syncBusy || verifyWindow.isDestroyed()) return;
            syncBusy = true;
            try {
              const allCookies = await verifySession.cookies.get({});
              const cookies = allCookies.filter(cookie => String(cookie.domain || '').replace(/^\./, '').toLowerCase().endsWith('69shuba.com'));
              const cookieHeader = cookies.map(cookie => cookie.name + '=' + cookie.value).join('; ');
              const cookieResponse = await fetch(BASE_URL + '/api/69shuba/session', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cookie: cookieHeader }), signal: AbortSignal.timeout(10000)
              });
              if (!cookieResponse.ok) throw new Error('Cookie handoff HTTP ' + cookieResponse.status);
              if (includePage && !verifyWindow.webContents.isLoading()) {
                const pageUrl = verifyWindow.webContents.getURL();
                if (/^https?:\/\/([^/]+\.)?69shuba\.com\//i.test(pageUrl)) {
                  const html = await verifyWindow.webContents.executeJavaScript('document.documentElement ? document.documentElement.outerHTML : ""');
                  if (html.length > 100) {
                    const pageResponse = await fetch(BASE_URL + '/api/69shuba/page', {
                      method: 'POST', headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ url: pageUrl, html }), signal: AbortSignal.timeout(15000)
                    });
                    const pageResult = await pageResponse.json().catch(() => ({}));
                    await writeStartupLog('69shuba browser session synced: cookies=' + cookies.length + ', page=' + pageUrl + ', html=' + html.length + ', accepted=' + Boolean(pageResult.ok) + '.');
                  }
                }
              } else {
                await writeStartupLog('69shuba browser cookies synced (' + cookies.length + ').');
              }
            } catch (error) {
              await writeStartupLog('69shuba session sync failed: ' + String(error?.message || error));
            } finally { syncBusy = false; }
          };
          verifyWindow.webContents.on('did-finish-load', () => {
            for (const wait of [800, 2500, 6000, 12000]) setTimeout(() => sync69shubaSession(true), wait);
          });
          verifySession.cookies.on('changed', () => { setTimeout(() => sync69shubaSession(false), 250); });
          const syncTimer = setInterval(() => sync69shubaSession(true), 3000);
          verifyWindow.loadURL(url);
          verifyWindow.on('closed', async () => {
            clearInterval(syncTimer);
            await sync69shubaSession(false);
            if (shubaVerifyWindow === verifyWindow) shubaVerifyWindow = null;
          });
          return { action: 'deny' };
        }
        if (url.startsWith('https://')) shell.openExternal(url);
        return { action: 'deny' };
      });
      await mainWindow.loadURL(BASE_URL);
      mainWindow.on('closed', () => { mainWindow = null; });
      await writeStartupLog('Application window loaded.');
    } catch (error) {
      const detail = String(error?.stack || error?.message || error);
      console.error('Desktop startup failed:', error);
      await writeStartupLog('STARTUP FAILED: ' + detail);
      await dialog.showMessageBox(mainWindow || undefined, {
        type: 'error',
        title: 'Webnovel Translator',
        message: 'App စတင်မရပါ။',
        detail: detail + '\n\nအသေးစိတ်ကို startup.log ဖိုင်တွင်လည်း သိမ်းထားပါတယ်။'
      });
      app.quit();
    }
  });

  app.on('window-all-closed', () => app.quit());
}
