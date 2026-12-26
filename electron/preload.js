const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    isDesktop: true,
    getVersion: () => ipcRenderer.invoke('app:getVersion'),
    // Electron removeu o `File.path` não-padrão a partir da v32 (por
    // segurança) — com contextIsolation+sandbox ligados (ver main.js), um
    // File vindo de drag-and-drop ou de <input type="file"> não carrega
    // mais caminho nenhum sozinho. webUtils.getPathForFile é o substituto
    // oficial; sem isto, library.js nunca sabia o caminho real desses
    // arquivos (só os importados via "Adicionar Pasta"/fs:readFolderAudio
    // tinham `filePath`) — e sem `filePath`, _reloadAudioFromDisk pulava a
    // faixa inteira na próxima abertura do app (`if (!filePath) continue`),
    // então ela nunca era recarregada sozinha, e toda a análise (BPM/tom/
    // energia/vibe/estrutura) tinha que ser refeita do zero sempre que o
    // usuário arrastava o arquivo de volta pra reimportar manualmente.
    getPathForFile: (file) => {
        try {
            return webUtils.getPathForFile(file);
        } catch (err) {
            return null;
        }
    },
    openAudioFiles: () => ipcRenderer.invoke('dialog:openAudioFiles'),
    openFolder: () => ipcRenderer.invoke('dialog:openFolder'),
    readAudioFile: (filePath) => ipcRenderer.invoke('fs:readAudioFile', filePath),
    readFolderAudio: (folderPath) => ipcRenderer.invoke('fs:readFolderAudio', folderPath),
    savePlaylists: (data) => ipcRenderer.invoke('storage:save', data),
    loadPlaylists: () => ipcRenderer.invoke('storage:load'),
    onMenuAddFiles: (cb) => ipcRenderer.on('menu-add-files', cb),
    onMenuNewPlaylist: (cb) => ipcRenderer.on('menu-new-playlist', cb),
    onMenuDeckAction: (cb) => ipcRenderer.on('menu-deck-action', (_e, deck, action) => cb(deck, action)),
    onMenuToggleAutomix: (cb) => ipcRenderer.on('menu-toggle-automix', cb),
    onMenuShowShortcuts: (cb) => ipcRenderer.on('menu-show-shortcuts', cb),
    setGlobalShortcut: (binding) => ipcRenderer.invoke('shortcuts:setGlobal', binding),
    onGlobalShortcutPlayPause: (cb) => ipcRenderer.on('global-shortcut-playpause', cb),
    saveBackupFile: (json, defaultName) => ipcRenderer.invoke('backup:saveFile', json, defaultName),
    analyzeAudioAI: (filePath) => ipcRenderer.invoke('analyze-audio-ai', filePath),
    getAnalysisStatus: () => ipcRenderer.invoke('analysis:getStatus'),
    // Análise de um trechinho de transição (BPM/duração/grade de batidas) —
    // ver ai_engine/analyzer.py#analyze_transition_clip e
    // js/learned-transitions.js.
    analyzeTransitionClip: (filePath) => ipcRenderer.invoke('analyze-transition-clip', filePath),
    spotify: {
        setClientId: (clientId) => ipcRenderer.invoke('spotify:setClientId', clientId),
        getClientId: () => ipcRenderer.invoke('spotify:getClientId'),
        getRedirectUri: () => ipcRenderer.invoke('spotify:getRedirectUri'),
        getStatus: () => ipcRenderer.invoke('spotify:getStatus'),
        startAuth: () => ipcRenderer.invoke('spotify:startAuth'),
        logout: () => ipcRenderer.invoke('spotify:logout'),
        request: (path, options) => ipcRenderer.invoke('spotify:request', path, options),
        getPlaylists: () => ipcRenderer.invoke('spotify:getPlaylists'),
        getPlaylistTracks: (playlistId) => ipcRenderer.invoke('spotify:getPlaylistTracks', playlistId),
        getLikedTracks: () => ipcRenderer.invoke('spotify:getLikedTracks'),
        getAudioFeatures: (trackIds) => ipcRenderer.invoke('spotify:getAudioFeatures', trackIds),
        getAudioAnalysis: (trackId) => ipcRenderer.invoke('spotify:getAudioAnalysis', trackId),
        cacheSave: (data) => ipcRenderer.invoke('spotify:cacheSave', data),
        cacheLoad: () => ipcRenderer.invoke('spotify:cacheLoad')
    }
});
