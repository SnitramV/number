const { app, BrowserWindow, ipcMain, dialog, Menu, shell, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { SpotifyAuth, REDIRECT_URI } = require('./spotify-auth');
const { SpotifyApi } = require('./spotify-api');

function loadEnvFile() {
    const envPath = path.join(__dirname, '..', '.env');
    if (!fs.existsSync(envPath)) return;
    try {
        const content = fs.readFileSync(envPath, 'utf8');
        for (const line of content.split('\n')) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) continue;
            const eq = trimmed.indexOf('=');
            if (eq === -1) continue;
            const key = trimmed.slice(0, eq).trim();
            let val = trimmed.slice(eq + 1).trim();
            if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
                val = val.slice(1, -1);
            }
            if (!process.env[key]) process.env[key] = val;
        }
    } catch (err) {
        console.warn('Falha ao carregar .env:', err.message);
    }
}

loadEnvFile();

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
            webSecurity: true,
            backgroundThrottling: false
        },
        show: false,
        autoHideMenuBar: !isDev
    };

    if (fs.existsSync(iconPath)) {
        winOptions.icon = iconPath;
    }

    mainWindow = new BrowserWindow(winOptions);
    const win = mainWindow;
    let closing = false;
    win.on('close', async event => {
        if (closing) return;
        event.preventDefault(); closing = true;
        let timer;
        try {
            await Promise.race([
                win.webContents.executeJavaScript('window.MixMaster?.app?.flushStorage?.()'),
                new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Tempo limite ao salvar antes de fechar')), 5000); })
            ]);
        } catch (error) { console.warn('Salvar ao fechar:', error.message); }
        finally { clearTimeout(timer); if (!win.isDestroyed()) win.destroy(); }
    });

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
                            // Lê a versão real do package.json (mesma fonte usada pelo IPC
                            // 'app:getVersion') em vez de um texto fixo que ficava
                            // desatualizado a cada bump de versão.
                            message: `MixMaster DJ v${app.getVersion()}`,
                            detail: 'Mesa de DJ profissional com automix, playlists e transições inteligentes.'
                        });
                    }
                }
            ]
        }
    ];

    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.flac', '.aac', '.m4a', '.wma'];

// IPC: selecionar arquivos de áudio
ipcMain.handle('dialog:openAudioFiles', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
        properties: ['openFile', 'multiSelections'],
        filters: [
            { name: 'Áudio', extensions: AUDIO_EXTENSIONS.map(e => e.slice(1)) }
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
// A extensão é validada contra AUDIO_EXTENSIONS antes de ler — o caminho
// normalmente vem do diálogo nativo do SO ou de um drag-and-drop do próprio
// usuário, então não é "input malicioso" no sentido usual. Mas esta é a
// única ponte no bridge do Electron que devolve o CONTEÚDO de um arquivo
// arbitrário pro renderer — se o renderer fosse comprometido por qualquer
// outra via (dependência maliciosa, etc.), este handler seria o caminho
// óbvio pra tentar ler algo como spotify-auth.json ou uma chave SSH. Isso
// fecha essa porta sem afetar o uso normal (áudio).
ipcMain.handle('fs:readAudioFile', async (_event, filePath) => {
    try {
        if (typeof filePath !== 'string' || !AUDIO_EXTENSIONS.includes(path.extname(filePath).toLowerCase())) {
            return { ok: false, error: 'Tipo de arquivo não permitido.' };
        }
        const buffer = fs.readFileSync(filePath);
        return { ok: true, data: buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength), name: path.basename(filePath), path: filePath };
    } catch (err) {
        return { ok: false, error: err.message };
    }
});

// IPC: ler todos os áudios de uma pasta
ipcMain.handle('fs:readFolderAudio', async (_event, folderPath) => {
    try {
        const files = fs.readdirSync(folderPath)
            .filter(f => AUDIO_EXTENSIONS.includes(path.extname(f).toLowerCase()))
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

const pythonRoot = path.join(__dirname, '..').replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
const localPython = path.join(pythonRoot, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const PYTHON_CANDIDATES = [process.env.MIXMASTER_PYTHON, fs.existsSync(localPython) ? localPython : null,
    ...(process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'])].filter(Boolean);
const PYTHON_ANALYZE_TIMEOUT_MS = 60000;

// Roda o analyzer.py tentando os comandos de Python disponíveis em ordem
// (python3 primeiro — python sozinho não existe ou aponta pro Python 2 em
// vários sistemas) e com um teto de tempo: sem isto, um arquivo de áudio
// corrompido ou gigante travando o librosa.load() deixava essa promise
// pendurada pra sempre, e a análise em segundo plano do automix nunca
// terminava nem falhava — só ficava presa.
// `args` é um array de argumentos extras pro script (ex: [filePath] pro modo
// padrão, ou [filePath, '--mode=transition_clip'] pro modo de trechos de
// transição — ver analyze_transition_clip em analyzer.py). Generalizado a
// partir de um `filePath` único (antes só suportava um script de análise);
// todo call site antigo agora passa [filePath] explicitamente.
function runPythonAnalyzer(scriptPath, args, cwd) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (result) => {
            if (settled) return;
            settled = true;
            resolve(result);
        };

        function tryCommand(index) {
            if (index >= PYTHON_CANDIDATES.length) {
                finish({
                    ok: false,
                    error: `Python não encontrado (tentei: ${PYTHON_CANDIDATES.join(', ')}). Instale o Python 3 e as dependências em requirements.txt.`
                });
                return;
            }

            const cmd = PYTHON_CANDIDATES[index];
            const proc = spawn(cmd, [scriptPath, ...args], { cwd, windowsHide: true });

            let stdout = '';
            let stderr = '';
            let started = false;
            let abandoned = false; // true assim que desistimos deste candidato

            const timeout = setTimeout(() => {
                proc.kill();
                finish({ ok: false, error: `Análise excedeu o tempo limite (${PYTHON_ANALYZE_TIMEOUT_MS / 1000}s) e foi encerrada.` });
            }, PYTHON_ANALYZE_TIMEOUT_MS);

            proc.stdout.on('data', (chunk) => { started = true; stdout += chunk.toString(); });
            proc.stderr.on('data', (chunk) => { started = true; stderr += chunk.toString(); });

            proc.on('error', (err) => {
                clearTimeout(timeout);
                // ENOENT = este comando não existe no sistema — tenta o
                // próximo candidato. Qualquer outro erro já é definitivo.
                if (err.code === 'ENOENT' && !started) {
                    // O processo que falhou ainda vai emitir 'close' de
                    // forma assíncrona (comportamento documentado do Node
                    // pra falha de spawn), com um código sem sentido. Sem
                    // marcar como abandonado, esse 'close' tardio podia
                    // vencer a corrida contra o resultado de verdade do
                    // próximo candidato e resolver a promise inteira com um
                    // erro falso mesmo quando o candidato seguinte funciona.
                    abandoned = true;
                    tryCommand(index + 1);
                } else {
                    finish({ ok: false, error: err.message });
                }
            });

            proc.on('close', (code) => {
                clearTimeout(timeout);
                if (abandoned) return;

                // analyzer.py sempre tenta imprimir um JSON informativo no
                // stdout, mesmo em erro esperado (faixa curta demais,
                // Librosa não instalado) — inclusive nos dois casos em que
                // termina com exit code 1 (import do Librosa falhou, ou
                // argv ausente). Por isso tentamos interpretar o stdout como
                // esse JSON PRIMEIRO, independente do código de saída, em
                // vez de descartar essa mensagem específica e mostrar só
                // "Python exit code 1" — sem isto, o erro mais comum e mais
                // fácil de resolver (Librosa não instalado) nunca chegava
                // legível até a UI.
                const parsed = (() => {
                    try {
                        const data = JSON.parse(stdout.trim());
                        return (data && typeof data === 'object' && 'ok' in data) ? data : null;
                    } catch (_) {
                        return null;
                    }
                })();

                if (parsed) {
                    if (!parsed.ok && code === 1 && /Dependência de análise ausente/.test(parsed.error || '') && index + 1 < PYTHON_CANDIDATES.length) {
                        abandoned = true; tryCommand(index + 1); return;
                    }
                    finish(parsed.ok ? { ok: true, data: parsed } : { ok: false, error: parsed.error || `Python exit code ${code}` });
                    return;
                }

                if (code !== 0) {
                    if ((code === 9009 || code === 127) && index + 1 < PYTHON_CANDIDATES.length) { abandoned = true; tryCommand(index + 1); return; }
                    finish({ ok: false, error: stderr.trim() || `Python exit code ${code}` });
                    return;
                }

                finish({ ok: false, error: `Resposta JSON inválida: ${stdout.trim()}` });
            });
        }

        tryCommand(0);
    });
}

// IPC: análise de áudio via backend Python (ai_engine/analyzer.py)
ipcMain.handle('analyze-audio-ai', async (_event, filePath) => {
    if (!filePath || typeof filePath !== 'string') {
        return { ok: false, error: 'Caminho de arquivo inválido' };
    }

    const projectRoot = pythonRoot;
    const scriptPath = path.join(projectRoot, 'ai_engine', 'analyzer.py');

    return runPythonAnalyzer(scriptPath, [filePath], projectRoot);
});

// IPC: análise de um trechinho de áudio de UMA transição (não a faixa
// inteira) — usado por learned-transitions.js/js/transition-image-extractor.js
// pra tirar BPM/duração/grade de batidas reais de um exemplo de transição
// que o usuário gravou (ver ai_engine/analyzer.py#analyze_transition_clip).
ipcMain.handle('analyze-transition-clip', async (_event, filePath) => {
    if (!filePath || typeof filePath !== 'string') {
        return { ok: false, error: 'Caminho de arquivo inválido' };
    }

    const projectRoot = pythonRoot;
    const scriptPath = path.join(projectRoot, 'ai_engine', 'analyzer.py');

    return runPythonAnalyzer(scriptPath, [filePath, '--mode=transition_clip'], projectRoot);
});

ipcMain.handle('analysis:getStatus', () => runPythonAnalyzer(path.join(pythonRoot, 'ai_engine', 'analyzer.py'), ['--check'], pythonRoot));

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

ipcMain.handle('spotify:getRedirectUri', async () => REDIRECT_URI);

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

ipcMain.handle('spotify:getAudioAnalysis', async (_event, trackId) => {
    if (!spotifyApi) initSpotify();
    return spotifyApi.getAudioAnalysis(trackId);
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
