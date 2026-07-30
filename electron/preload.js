const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    isDesktop: true,
    getVersion: () => ipcRenderer.invoke('app:getVersion'),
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
    spotify: {
        setClientId: (clientId) => ipcRenderer.invoke('spotify:setClientId', clientId),
        getClientId: () => ipcRenderer.invoke('spotify:getClientId'),
        getStatus: () => ipcRenderer.invoke('spotify:getStatus'),
        startAuth: () => ipcRenderer.invoke('spotify:startAuth'),
        logout: () => ipcRenderer.invoke('spotify:logout'),
        request: (path, options) => ipcRenderer.invoke('spotify:request', path, options),
        getPlaylists: () => ipcRenderer.invoke('spotify:getPlaylists'),
        getPlaylistTracks: (playlistId) => ipcRenderer.invoke('spotify:getPlaylistTracks', playlistId),
        getLikedTracks: () => ipcRenderer.invoke('spotify:getLikedTracks'),
        getAudioFeatures: (trackIds) => ipcRenderer.invoke('spotify:getAudioFeatures', trackIds),
        cacheSave: (data) => ipcRenderer.invoke('spotify:cacheSave', data),
        cacheLoad: () => ipcRenderer.invoke('spotify:cacheLoad')
    }
});
