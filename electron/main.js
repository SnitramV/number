const { app, BrowserWindow, ipcMain, dialog, Menu, shell, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const { SpotifyAuth } = require('./spotify-auth');
const { SpotifyApi } = require('./spotify-api');

let mainWindow = null;
let spotifyAuth = null;
let spotifyApi = null;
const isDev = process.argv.includes('--dev');

function getSpotifyCachePath() {
    return path.join(app.getPath('userData'), 'spotify-cache.json');
}

function initSpotify() {
    const userData = app.getPath('userData');
    spotifyAuth = new SpotifyAuth(userData);
    spotifyApi = new SpotifyApi(spotifyAuth);
}

function createWindow() {
    const iconPath = path.join(__dirname, '..', 'assets', 'icon.png');
    const winOptions = {
        width: 1440,
        height: 900,
        minWidth: 1200,
        minHeight: 700,
        title: 'MixMaster DJ',
        backgroundColor: '#0a0a0f',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            webSecurity: true
        },
        show: false,
        autoHideMenuBar: !isDev
    };

    if (fs.existsSync(iconPath)) {
        winOptions.icon = iconPath;
    }

    mainWindow = new BrowserWindow(winOptions);

    mainWindow.loadFile(path.join(__dirname, '..', 'index.html'));

    mainWindow.once('ready-to-show', () => {
        mainWindow.show();
        mainWindow.focus();
    });

    if (isDev) {
        mainWindow.webContents.openDevTools({ mode: 'detach' });
    }

    mainWindow.on('closed', () => {
        mainWindow = null;
    });

    createMenu();
}

function createMenu() {
    const template = [
        {
            label: 'Arquivo',
            submenu: [
                {
                    label: 'Adicionar Músicas...',
                    accelerator: 'CmdOrCtrl+O',
                    click: () => mainWindow?.webContents.send('menu-add-files')
                },
                {
                    label: 'Nova Playlist...',
                    accelerator: 'CmdOrCtrl+N',
                    click: () => mainWindow?.webContents.send('menu-new-playlist')
                },
                { type: 'separator' },
                {
                    label: 'Sair',
                    accelerator: 'CmdOrCtrl+Q',
                    click: () => app.quit()
                }
            ]
        },
        {
            label: 'Reprodução',
            submenu: [
                { label: 'Play/Pause Deck A', accelerator: 'Q', click: () => mainWindow?.webContents.send('menu-deck-action', 'A', 'play') },
                { label: 'Play/Pause Deck B', accelerator: 'U', click: () => mainWindow?.webContents.send('menu-deck-action', 'B', 'play') },
                { type: 'separator' },
                { label: 'Automix', accelerator: 'CmdOrCtrl+M', click: () => mainWindow?.webContents.send('menu-toggle-automix') }
            ]
        },
        {
            label: 'Ajuda',
            submenu: [
                {
                    label: 'Atalhos de Teclado',
                    accelerator: '?',
                    click: () => mainWindow?.webContents.send('menu-show-shortcuts')
                },
                { type: 'separator' },
                {
                    label: 'Sobre MixMaster DJ',
                    click: () => {
                        dialog.showMessageBox(mainWindow, {
                            type: 'info',
                            title: 'MixMaster DJ',
                            message: 'MixMaster DJ v2.0',
                            detail: 'Mesa de DJ profissional com automix, playlists e transições inteligentes.'
                        });
                    }
                }
            ]
        }
    ];

    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// IPC: selecionar arquivos de áudio
ipcMain.handle('dialog:openAudioFiles', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
        properties: ['openFile', 'multiSelections'],
        filters: [
            { name: 'Áudio', extensions: ['mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a', 'wma'] }
        ]
    });
    if (result.canceled) return [];
    return result.filePaths;
});

// IPC: selecionar pasta com músicas
ipcMain.handle('dialog:openFolder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
        properties: ['openDirectory']
    });
    if (result.canceled) return null;
    return result.filePaths[0];
});

// IPC: ler arquivo de áudio como ArrayBuffer
ipcMain.handle('fs:readAudioFile', async (_event, filePath) => {
    try {
        const buffer = fs.readFileSync(filePath);
        return { ok: true, data: buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength), name: path.basename(filePath), path: filePath };
    } catch (err) {
        return { ok: false, error: err.message };
    }
});

// IPC: ler todos os áudios de uma pasta
ipcMain.handle('fs:readFolderAudio', async (_event, folderPath) => {
    const audioExts = ['.mp3', '.wav', '.ogg', '.flac', '.aac', '.m4a', '.wma'];
    try {
        const files = fs.readdirSync(folderPath)
            .filter(f => audioExts.includes(path.extname(f).toLowerCase()))
            .map(f => path.join(folderPath, f));
        return { ok: true, files };
    } catch (err) {
        return { ok: false, error: err.message };
    }
});

// IPC: persistência de playlists
ipcMain.handle('storage:getPath', () => {
    return path.join(app.getPath('userData'), 'playlists.json');
});

ipcMain.handle('storage:save', async (_event, data) => {
    const filePath = path.join(app.getPath('userData'), 'playlists.json');
    try {
        fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err.message };
    }
});

ipcMain.handle('storage:load', async () => {
    const filePath = path.join(app.getPath('userData'), 'playlists.json');
    try {
        if (fs.existsSync(filePath)) {
            return { ok: true, data: JSON.parse(fs.readFileSync(filePath, 'utf8')) };
        }
        return { ok: true, data: null };
    } catch (err) {
        return { ok: false, error: err.message };
    }
});

ipcMain.handle('app:getVersion', () => app.getVersion());
ipcMain.handle('app:isDesktop', () => true);

function unregisterGlobalShortcut() {
    globalShortcut.unregisterAll();
}

function registerGlobalPlayPause(accelerator) {
    unregisterGlobalShortcut();
    if (!accelerator) return { ok: true };
    try {
        const ok = globalShortcut.register(accelerator, () => {
            if (mainWindow && !mainWindow.isFocused()) {
                mainWindow.webContents.send('global-shortcut-playpause');
            }
        });
        return { ok };
    } catch (err) {
        return { ok: false, error: err.message };
    }
}

function bindingToAccelerator(binding) {
    if (!binding?.key) return null;
    const parts = [];
    (binding.modifiers || []).forEach(m => {
        if (m === 'ctrl') parts.push('CommandOrControl');
        if (m === 'alt') parts.push('Alt');
        if (m === 'shift') parts.push('Shift');
    });
    let key = binding.key;
    if (key === ' ') key = 'Space';
    else if (key.length === 1) key = key.toUpperCase();
    parts.push(key);
    return parts.join('+');
}

ipcMain.handle('shortcuts:setGlobal', async (_event, binding) => {
    const accelerator = bindingToAccelerator(binding);
    return registerGlobalPlayPause(accelerator);
});

// IPC: Spotify OAuth e API
ipcMain.handle('spotify:setClientId', async (_event, clientId) => {
    if (!spotifyAuth) initSpotify();
    return spotifyAuth.setClientId(clientId);
});

ipcMain.handle('spotify:getClientId', async () => {
    if (!spotifyAuth) initSpotify();
    return spotifyAuth.getClientId();
});

ipcMain.handle('spotify:getStatus', async () => {
    if (!spotifyAuth) initSpotify();
    return spotifyAuth.getStatus();
});

ipcMain.handle('spotify:startAuth', async () => {
    if (!spotifyAuth) initSpotify();
    return spotifyAuth.startAuth();
});

ipcMain.handle('spotify:logout', async () => {
    if (!spotifyAuth) initSpotify();
    return spotifyAuth.logout();
});

ipcMain.handle('spotify:request', async (_event, apiPath, options) => {
    if (!spotifyApi) initSpotify();
    return spotifyApi.request(apiPath, options || {});
});

ipcMain.handle('spotify:getPlaylists', async () => {
    if (!spotifyApi) initSpotify();
    return spotifyApi.getUserPlaylists();
});

ipcMain.handle('spotify:getPlaylistTracks', async (_event, playlistId) => {
    if (!spotifyApi) initSpotify();
    return spotifyApi.getPlaylistTracks(playlistId);
});

ipcMain.handle('spotify:getLikedTracks', async () => {
    if (!spotifyApi) initSpotify();
    return spotifyApi.getLikedTracks();
});

ipcMain.handle('spotify:getAudioFeatures', async (_event, trackIds) => {
    if (!spotifyApi) initSpotify();
    return spotifyApi.getAudioFeatures(trackIds);
});

ipcMain.handle('spotify:cacheSave', async (_event, data) => {
    const filePath = getSpotifyCachePath();
    try {
        fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err.message };
    }
});

ipcMain.handle('spotify:cacheLoad', async () => {
    const filePath = getSpotifyCachePath();
    try {
        if (fs.existsSync(filePath)) {
            return { ok: true, data: JSON.parse(fs.readFileSync(filePath, 'utf8')) };
        }
        return { ok: true, data: null };
    } catch (err) {
        return { ok: false, error: err.message };
    }
});

ipcMain.handle('backup:saveFile', async (_event, json, defaultName) => {
    const result = await dialog.showSaveDialog(mainWindow, {
        defaultPath: defaultName,
        filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    try {
        fs.writeFileSync(result.filePath, json, 'utf8');
        return { ok: true, path: result.filePath };
    } catch (err) {
        return { ok: false, error: err.message };
    }
});

app.on('will-quit', () => {
    unregisterGlobalShortcut();
});

app.whenReady().then(() => {
    initSpotify();
    createWindow();
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
