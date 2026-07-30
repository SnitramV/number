// ============================================================
// MixMaster DJ - Playlist Manager (playlists.js)
// Gerencia múltiplas playlists com persistência, edição e ordem
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.PlaylistManager = class PlaylistManager extends MixMaster.EventEmitter {
    constructor(app) {
        super();
        this.app = app;
        this.playlists = [];       // Array de playlists: { id, name, trackIds[], createdAt, color }
        this.activePlaylistId = null;
        this.nextId = 1;
        this.trackRegistry = new Map(); // trackId -> metadados da faixa (para persistência)
    }

    async init() {
        await this._loadMetadataFromStorage();
        this._bindUI();
        this._renderSidebar();
        this._renderActivePlaylist();
        // Recarregar áudio em background sem bloquear a interface
        this._reloadAudioFromDisk().catch(err => console.warn('Reload áudio:', err));
    }

    // ============================================================
    // CRUD PLAYLISTS (Criar, Ler, Atualizar, Excluir)
    // ============================================================

    createPlaylist(name = null) {
        const id = this.nextId++;
        const playlist = {
            id,
            name: name || `Playlist ${this.playlists.length + 1}`,
            trackIds: [],
            createdAt: Date.now(),
            color: this._randomColor()
        };
        this.playlists.push(playlist);
        this.activePlaylistId = id;
        this._saveToStorage();
        this._renderSidebar();
        this._renderActivePlaylist();
        this.emit('playlistCreated', playlist);
        MixMaster.Utils.showNotification(`Playlist "${playlist.name}" criada`, 'success');
        return playlist;
    }

    deletePlaylist(id) {
        const idx = this.playlists.findIndex(p => p.id === id);
        if (idx === -1) return;
        const name = this.playlists[idx].name;
        this.playlists.splice(idx, 1);
        if (this.activePlaylistId === id) {
            this.activePlaylistId = this.playlists.length > 0 ? this.playlists[0].id : null;
        }
        this._saveToStorage();
        this._renderSidebar();
        this._renderActivePlaylist();
        MixMaster.Utils.showNotification(`Playlist "${name}" removida`, 'info');
    }

    renamePlaylist(id, newName) {
        const pl = this.playlists.find(p => p.id === id);
        if (!pl || !newName.trim()) return;
        pl.name = newName.trim();
        this._saveToStorage();
        this._renderSidebar();
        this.emit('playlistRenamed', pl);
    }

    setActivePlaylist(id) {
        this.activePlaylistId = id;
        this._renderSidebar();
        this._renderActivePlaylist();
        this.emit('activePlaylistChanged', this.getActivePlaylist());
    }

    getActivePlaylist() {
        return this.playlists.find(p => p.id === this.activePlaylistId) || null;
    }

    getActiveTracks() {
        const pl = this.getActivePlaylist();
        if (!pl || !this.app.library) return [];
        return pl.trackIds
            .map(tid => this.app.library.tracks.find(t => t.id === tid))
            .filter(Boolean);
    }

    // ============================================================
    // GESTÃO DE FAIXAS DENTRO DAS PLAYLISTS
    // ============================================================

    addTrackToPlaylist(playlistId, track) {
        const pl = this.playlists.find(p => p.id === playlistId);
        if (!pl || pl.trackIds.includes(track.id)) return;
        pl.trackIds.push(track.id);
        this._registerTrack(track);
        this._saveToStorage();
        if (playlistId === this.activePlaylistId) this._renderActivePlaylist();
        this.emit('trackAdded', { playlistId, track });
    }

    addTracksToActivePlaylist(tracks) {
        const pl = this.getActivePlaylist();
        if (!pl) {
            const newPl = this.createPlaylist();
            tracks.forEach(t => this.addTrackToPlaylist(newPl.id, t));
            return;
        }
        tracks.forEach(t => this.addTrackToPlaylist(pl.id, t));
        this._renderActivePlaylist();
    }

    removeTrackFromPlaylist(playlistId, trackId) {
        const pl = this.playlists.find(p => p.id === playlistId);
        if (!pl) return;
        pl.trackIds = pl.trackIds.filter(id => id !== trackId);
        this._saveToStorage();
        if (playlistId === this.activePlaylistId) this._renderActivePlaylist();
    }

    // Altera a ordem de uma música dentro do array da playlist
    reorderTrack(playlistId, fromIndex, toIndex) {
        const pl = this.playlists.find(p => p.id === playlistId);
        if (!pl) return;
        const [item] = pl.trackIds.splice(fromIndex, 1);
        pl.trackIds.splice(toIndex, 0, item);
        this._saveToStorage();
        this._renderActivePlaylist();
    }

    async importFilesToActivePlaylist(files) {
        const library = this.app.library;
        const added = [];
        for (const file of files) {
            const track = await library.addTrack(file);
            if (track) {
                this.addTrackToPlaylist(this.activePlaylistId || this.createPlaylist().id, track);
                added.push(track);
            }
        }
        return added;
    }

    async importFromPaths(filePaths) {
        const library = this.app.library;
        const added = [];
        for (const filePath of filePaths) {
            try {
                const result = await window.electronAPI.readAudioFile(filePath);
                if (!result.ok) continue;
                const blob = new Blob([new Uint8Array(result.data)]);
                const file = new File([blob], result.name, { type: 'audio/mpeg' });
                file._electronPath = result.path;
                const track = await library.addTrack(file);
                if (track) {
                    track.filePath = result.path;
                    if (!this.activePlaylistId) this.createPlaylist('Minha Playlist');
                    this.addTrackToPlaylist(this.activePlaylistId, track);
                    added.push(track);
                }
            } catch (err) {
                console.error('Erro ao importar:', filePath, err);
            }
        }
        if (added.length > 0) {
            MixMaster.Utils.showNotification(`${added.length} música(s) adicionada(s) à playlist`, 'success');
        }
        return added;
    }

    // ============================================================
    // CONEXÃO COM A INTERFACE (UI)
    // ============================================================

    _bindUI() {
        const btnNew = document.getElementById('btn-new-playlist');
        const btnAddToPl = document.getElementById('btn-add-to-playlist');
        const btnImportFolder = document.getElementById('btn-import-folder');

        if (btnNew) {
            btnNew.addEventListener('click', () => {
                const name = prompt('Nome da nova playlist:', `Playlist ${this.playlists.length + 1}`);
                if (name !== null) this.createPlaylist(name || undefined);
            });
        }

        if (btnAddToPl) {
            btnAddToPl.addEventListener('click', async () => {
                if (window.electronAPI?.isDesktop) {
                    const paths = await window.electronAPI.openAudioFiles();
                    if (paths.length > 0) {
                        if (!this.activePlaylistId) this.createPlaylist('Minha Playlist');
                        await this.importFromPaths(paths);
                    }
                } else {
                    document.getElementById('playlist-file-input')?.click();
                }
            });
        }

        const playlistFileInput = document.getElementById('playlist-file-input');
        if (playlistFileInput) {
            playlistFileInput.addEventListener('change', async (e) => {
                const files = Array.from(e.target.files);
                if (!this.activePlaylistId) this.createPlaylist('Minha Playlist');
                await this.importFilesToActivePlaylist(files);
                playlistFileInput.value = '';
            });
        }

        if (btnImportFolder) {
            if (!window.electronAPI?.isDesktop) {
                btnImportFolder.style.display = 'none';
            } else {
                btnImportFolder.addEventListener('click', async () => {
                    const folder = await window.electronAPI.openFolder();
                    if (!folder) return;
                    const result = await window.electronAPI.readFolderAudio(folder);
                    if (result.ok && result.files.length > 0) {
                        if (!this.activePlaylistId) this.createPlaylist(folder.split(/[/\\]/).pop());
                        await this.importFromPaths(result.files);
                    } else {
                        MixMaster.Utils.showNotification('Nenhum arquivo de áudio encontrado na pasta', 'warning');
                    }
                });
            }
        }

        // Integração com menus nativos no Electron
        if (window.electronAPI?.isDesktop) {
            window.electronAPI.onMenuNewPlaylist(() => this.createPlaylist());
            window.electronAPI.onMenuAddFiles(async () => {
                const paths = await window.electronAPI.openAudioFiles();
                if (paths.length > 0) {
                    if (!this.activePlaylistId) this.createPlaylist('Minha Playlist');
                    await this.importFromPaths(paths);
                }
            });
        }
    }

    _renderSidebar() {
        const sidebar = document.getElementById('playlist-sidebar-list');
        if (!sidebar) return;

        if (this.playlists.length === 0) {
            sidebar.innerHTML = `
                <div class="playlist-empty-hint">
                    <span>🎵</span>
                    <p>Nenhuma playlist ainda</p>
                    <p class="hint-small">Clique em + Nova</p>
                </div>`;
            return;
        }

        sidebar.innerHTML = this.playlists.map(pl => {
            const trackCount = pl.trackIds.length;
            const isActive = pl.id === this.activePlaylistId;
            return `
                <div class="playlist-sidebar-item ${isActive ? 'active' : ''}" data-playlist-id="${pl.id}">
                    <div class="playlist-item-color" style="background:${pl.color}"></div>
                    <div class="playlist-item-info">
                        <span class="playlist-item-name" title="Clique duas vezes para renomear">${this._escape(pl.name)}</span>
                        <span class="playlist-item-count">${trackCount} faixa${trackCount !== 1 ? 's' : ''}</span>
                    </div>
                    <button class="btn-playlist-delete" data-playlist-id="${pl.id}" title="Excluir playlist">🗑️</button>
                </div>`;
        }).join('');

        sidebar.querySelectorAll('.playlist-sidebar-item').forEach(el => {
            // Clique simples para ativar
            el.addEventListener('click', (e) => {
                if (e.target.closest('.btn-playlist-delete')) return;
                this.setActivePlaylist(parseInt(el.dataset.playlistId));
            });

            // Duplo clique para RENOMEAR a playlist
            el.addEventListener('dblclick', (e) => {
                if (e.target.closest('.btn-playlist-delete')) return;
                const id = parseInt(el.dataset.playlistId);
                const playlist = this.playlists.find(p => p.id === id);
                if (playlist) {
                    const novoNome = prompt('Digite o novo nome para a playlist:', playlist.name);
                    if (novoNome && novoNome.trim() !== '') {
                        this.renamePlaylist(id, novoNome);
                    }
                }
            });
        });

        sidebar.querySelectorAll('.btn-playlist-delete').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = parseInt(btn.dataset.playlistId);
                if (confirm('Tem certeza que deseja excluir esta playlist?')) {
                    this.deletePlaylist(id);
                }
            });
        });
    }

    _renderActivePlaylist() {
        const tbody = document.getElementById('playlist-tracks-body');
        const titleEl = document.getElementById('active-playlist-name');
        const pl = this.getActivePlaylist();

        if (titleEl) {
            titleEl.textContent = pl ? pl.name : 'Nenhuma';
        }
        if (!tbody) return;

        if (!pl || pl.trackIds.length === 0) {
            tbody.innerHTML = `
                <tr class="empty-row">
                    <td colspan="7">
                        <div class="empty-state-inline">
                            <span>🎵</span>
                            <p>Adicione músicas com o botão "Adicionar Músicas"</p>
                        </div>
                    </td>
                </tr>`;
            return;
        }

        const tracks = this.getActiveTracks();
        tbody.innerHTML = tracks.map((track, index) => {
            const energyColor = track.energy > 0.7 ? '#ff2d55' : track.energy > 0.4 ? '#ff8c00' : '#00ff88';
            const energyWidth = Math.round(track.energy * 100);
            return `
                <tr class="playlist-track-row" data-track-id="${track.id}" draggable="true">
                    <td class="col-num">${index + 1}</td>
                    <td class="col-title"><span class="track-title">${this._escape(track.name)}</span></td>
                    <td class="col-bpm">${track.bpm > 0 ? track.bpm.toFixed(1) : '---'}</td>
                    <td class="col-key"><span class="key-badge-small">${track.key || '--'}</span></td>
                    <td class="col-duration">${MixMaster.Utils.formatTime(track.duration)}</td>
                    <td class="col-energy">
                        <div class="energy-bar"><div class="energy-fill" style="width:${energyWidth}%;background:${energyColor}"></div></div>
                    </td>
                    <td class="col-actions">
                        <button class="btn-load-deck btn-pl-deck" data-deck="A" data-track-id="${track.id}" title="Deck A">A</button>
                        <button class="btn-load-deck btn-pl-deck" data-deck="B" data-track-id="${track.id}" title="Deck B">B</button>
                        <button class="btn-play-queue" data-track-id="${track.id}" title="Carregar na fila e no deck">Fila</button>
                        <button class="btn-remove-track" data-track-id="${track.id}" title="Remover">❌</button>
                    </td>
                </tr>`;
        }).join('');

        tbody.querySelectorAll('.btn-pl-deck').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const track = this.app.library.tracks.find(t => t.id === parseInt(btn.dataset.trackId));
                if (track) this.app.library._loadTrackToDeck(track, btn.dataset.deck);
            });
        });

        tbody.querySelectorAll('.btn-play-queue').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const trackId = parseInt(btn.dataset.trackId);
                const idx = pl.trackIds.indexOf(trackId);
                if (idx >= 0 && this.app.automix) {
                    this.app.automix.setQueueFromPlaylist(tracks, idx);
                    this.app.automix._loadQueueTrackToDeck(idx);
                }
            });
        });

        tbody.querySelectorAll('.btn-remove-track').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.removeTrackFromPlaylist(pl.id, parseInt(btn.dataset.trackId));
            });
        });

        // Configurar reordenação por Drag and Drop
        this._bindDragReorder(tbody, pl);
    }

    _bindDragReorder(tbody, pl) {
        let dragId = null;

        tbody.querySelectorAll('.playlist-track-row').forEach(row => {
            row.addEventListener('dragstart', (e) => {
                dragId = parseInt(row.dataset.trackId);
                row.classList.add('dragging');
                e.dataTransfer.effectAllowed = 'move';
            });

            row.addEventListener('dragend', () => {
                row.classList.remove('dragging');
                dragId = null;
            });

            row.addEventListener('dragover', (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                row.classList.add('drag-over');
            });

            row.addEventListener('dragleave', () => row.classList.remove('drag-over'));

            row.addEventListener('drop', (e) => {
                e.preventDefault();
                row.classList.remove('drag-over');
                const targetId = parseInt(row.dataset.trackId);

                // Se a música foi solta em cima de outra diferente, atualiza a posição
                if (dragId && dragId !== targetId) {
                    const fromIdx = pl.trackIds.indexOf(dragId);
                    const toIdx = pl.trackIds.indexOf(targetId);
                    if (fromIdx !== -1 && toIdx !== -1) {
                        this.reorderTrack(pl.id, fromIdx, toIdx);
                        MixMaster.Utils.showNotification('Ordem da playlist atualizada!', 'info');
                    }
                }
            });
        });
    }

    // ============================================================
    // PERSISTÊNCIA LOCAL (LOCALSTORAGE)
    // ============================================================

    _saveToStorage() {
        try {
            const data = {
                playlists: this.playlists,
                activePlaylistId: this.activePlaylistId,
                nextId: this.nextId,
                tracks: Array.from(this.trackRegistry.values()).map(t => ({
                    id: t.id,
                    name: t.name,
                    fullName: t.fullName,
                    bpm: t.bpm,
                    key: t.key,
                    duration: t.duration,
                    energy: t.energy,
                    filePath: t.filePath || null
                }))
            };
            localStorage.setItem('mixmaster_playlists_data', JSON.stringify(data));
        } catch (err) {
            console.warn('Erro ao salvar playlists:', err);
        }
    }

    async _loadMetadataFromStorage() {
        try {
            const raw = localStorage.getItem('mixmaster_playlists_data');
            if (!raw) return;
            const data = JSON.parse(raw);
            this.playlists = data.playlists || [];
            this.activePlaylistId = data.activePlaylistId || null;
            this.nextId = data.nextId || 1;
            const tracks = data.tracks || [];
            tracks.forEach(t => this.trackRegistry.set(t.id, t));
        } catch (err) {
            console.warn('Erro ao ler storage de playlists:', err);
        }
    }

    async _reloadAudioFromDisk() {
        if (!window.electronAPI?.isDesktop || !this.app.library) return;
        for (const meta of this.trackRegistry.values()) {
            if (!meta.filePath) continue;
            try {
                const res = await window.electronAPI.readAudioFile(meta.filePath);
                if (!res.ok) continue;
                const blob = new Blob([new Uint8Array(res.data)]);
                const file = new File([blob], res.name, { type: 'audio/mpeg' });
                file._electronPath = res.path;
                const track = await this.app.library.addTrack(file);
                if (track) {
                    track.id = meta.id; // Manter o ID original gravado na playlist
                    track.filePath = res.path;
                    this.trackRegistry.set(track.id, track);
                }
            } catch (err) {
                console.warn('Falha ao recarregar faixa:', meta.filePath, err);
            }
        }
        this._renderActivePlaylist();
    }

    _registerTrack(track) {
        this.trackRegistry.set(track.id, track);
    }

    _randomColor() {
        const cores = ['#ff2d55', '#ff8c00', '#ffd60a', '#00ff88', '#00d4ff', '#5e5ce6', '#bf5af2', '#ff375f'];
        return cores[Math.floor(Math.random() * cores.length)];
    }

    _escape(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }
};