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
    onMenuShowShortcuts: (cb) => ipcRenderer.on('menu-show-shortcuts', cb)
});
