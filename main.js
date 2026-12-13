// main.js — Electron main process for Lantern.
//
// - Hosts the SmartSpectra main-process SDK through the official IPC bridge.
// - Grants camera (video only) to our own local page and nothing else.
// - Optionally reads SMARTSPECTRA_API_KEY from the environment or a local
//   .env file so you don't have to paste it each time. The key is passed to
//   the local page only; it is never sent anywhere except Presage's SDK.

'use strict';

const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, session } = require('electron');

// Packaged builds ship the native runtime unpacked in resources/smartspectra.
if (app.isPackaged && !process.env.SMARTSPECTRA_CAPI_PATH) {
    const LIB = { darwin: 'libsmartspectra_capi.dylib', win32: 'smartspectra_capi.dll', linux: 'libsmartspectra_capi.so' }[process.platform];
    if (LIB) process.env.SMARTSPECTRA_CAPI_PATH = path.join(process.resourcesPath, 'smartspectra', LIB);
}

const { bindSmartSpectraIpc } = require('@smartspectra/node-sdk/main');

function readApiKey() {
    if (process.env.SMARTSPECTRA_API_KEY) return process.env.SMARTSPECTRA_API_KEY.trim();
    const envPath = path.join(app.isPackaged ? path.dirname(process.execPath) : __dirname, '.env');
    try {
        const txt = fs.readFileSync(envPath, 'utf8');
        const m = txt.match(/^\s*SMARTSPECTRA_API_KEY\s*=\s*"?([^"\r\n]+)"?\s*$/m);
        return m ? m[1].trim() : '';
    } catch {
        return '';
    }
}

function createWindow() {
    const win = new BrowserWindow({
        width: 1280,
        height: 800,
        minWidth: 900,
        minHeight: 620,
        backgroundColor: '#060818',
        title: 'Lantern',
        autoHideMenuBar: true,
        webPreferences: {
            preload: require.resolve('@smartspectra/node-sdk/preload'),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
        },
    });

    bindSmartSpectraIpc(win);

    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());

    const key = readApiKey();
    win.loadFile(path.join(__dirname, 'index.html'), key ? { query: { key } } : undefined);
    if (process.env.LANTERN_DEVTOOLS === '1') win.webContents.openDevTools({ mode: 'detach' });
}

app.whenReady().then(() => {
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
        const url = (details && details.requestingUrl) || (wc && wc.getURL()) || '';
        const mediaTypes = (details && details.mediaTypes) || [];
        const cameraOnly = mediaTypes.length === 1 && mediaTypes[0] === 'video';
        callback(permission === 'media' && cameraOnly && url.startsWith('file://'));
    });
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
