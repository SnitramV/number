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
        this._saveTimer = null;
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
            color: this._randomColor(),
            source: 'local'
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
            .map(tid => this._resolveTrack(tid))
            .filter(Boolean);
    }

    _resolveTrack(trackId) {
        const registry = this.trackRegistry.get(trackId);
        if (registry?.source === 'spotify') {
            if (registry.matchStatus === 'matched' && registry.localTrackId) {
                const local = this.app.library.tracks.find(t => t.id === registry.localTrackId);
                if (local) {
                    return {
                        ...local,
                        _spotifyEntry: registry,
                        _displayName: registry.fullName || registry.name,
                        _playable: true
                    };
                }
            }
            return {
                id: trackId,
                name: registry.name,
                fullName: registry.fullName || registry.name,
                artists: registry.artists,
                bpm: registry.bpm || 0,
                key: registry.key || '--',
                duration: registry.duration || 0,
                energy: registry.energy ?? 0.5,
                imageUrl: registry.imageUrl,
                matchStatus: registry.matchStatus || 'missing',
                _spotifyEntry: registry,
                _displayName: registry.fullName || registry.name,
                _playable: false
            };
        }
        const local = this.app.library.tracks.find(t => t.id === trackId);
        if (local) return { ...local, _playable: true, _displayName: local.name };
        if (registry) return { ...registry, _playable: !!registry.filePath, _displayName: registry.name };
        return null;
    }

    isSpotifyPlaylist(playlistId) {
        const pl = this.playlists.find(p => p.id === playlistId);
        return pl?.source === 'spotify';
    }

    getSpotifyMatchStats(playlist) {
        if (!playlist || playlist.source !== 'spotify') return null;
        let matched = 0;
        for (const tid of playlist.trackIds) {
            const entry = this.trackRegistry.get(tid);
            if (entry?.matchStatus === 'matched') matched++;
        }
        const total = playlist.trackIds.length;
        return { matched, total, percent: total ? Math.round((matched / total) * 100) : 0 };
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
        if (pl.source === 'spotify') {
            MixMaster.Utils.showNotification('Playlists Spotify são atualizadas via Sincronizar', 'info');
            return;
        }
        pl.trackIds = pl.trackIds.filter(id => id !== trackId);
        this._saveToStorage();
        if (playlistId === this.activePlaylistId) this._renderActivePlaylist();
    }

    // ============================================================
    // ORDENAÇÃO INTELIGENTE (Algoritmo do Vizinho Mais Próximo)
    // ============================================================

    _getSortMeta(trackId) {
        const track = this._resolveTrack(trackId);
        if (!track) {
            return { id: trackId, bpm: 0, key: null, energy: 0.5, name: '' };
        }
        const key = track.key && track.key !== '--' ? track.key : null;
        return {
            id: trackId,
            bpm: track.bpm || 0,
            key,
            energy: track.energy ?? 0.5,
            name: track.name || track.fullName || ''
        };
    }

    _scoreTrackCompatibility(current, candidate) {
        let score = 0;

        if (current.bpm > 0 && candidate.bpm > 0) {
            const bpmDiff = Math.abs(candidate.bpm - current.bpm);
            const bpmRatio = candidate.bpm / current.bpm;
            if (bpmDiff < current.bpm * 0.03) score += 40;
            else if (bpmDiff < current.bpm * 0.06) score += 25;
            else if (bpmDiff < current.bpm * 0.10) score += 10;
            if (Math.abs(bpmRatio - 2) < 0.05 || Math.abs(bpmRatio - 0.5) < 0.05) score += 20;
        }

        if (current.key && candidate.key) {
            if (current.key === candidate.key) score += 35;
            else if (MixMaster.Utils.areKeysCompatible(current.key, candidate.key)) score += 30;
        }

        if (current.energy != null && candidate.energy != null) {
            const energyDiff = Math.abs(current.energy - candidate.energy);
            if (energyDiff < 0.15) score += 15;
            else if (energyDiff < 0.3) score += 8;
        }

        return score;
    }

    smartSortPlaylist(playlistId = null) {
        const pl = playlistId
            ? this.playlists.find(p => p.id === playlistId)
            : this.getActivePlaylist();

        if (!pl) {
            MixMaster.Utils.showNotification('Selecione uma playlist primeiro', 'warning');
            return false;
        }

        if (pl.trackIds.length < 2) {
            MixMaster.Utils.showNotification('Precisa de pelo menos 2 faixas para ordenar', 'warning');
            return false;
        }

        const metaMap = new Map(pl.trackIds.map(id => [id, this._getSortMeta(id)]));
        const sorted = [pl.trackIds[0]];
        const remaining = new Set(pl.trackIds.slice(1));

        while (remaining.size > 0) {
            const current = metaMap.get(sorted[sorted.length - 1]);
            let bestId = null;
            let bestScore = -1;

            for (const id of remaining) {
                const score = this._scoreTrackCompatibility(current, metaMap.get(id));
                if (score > bestScore) {
                    bestScore = score;
                    bestId = id;
                }
            }

            sorted.push(bestId);
            remaining.delete(bestId);
        }

        pl.trackIds = sorted;
        pl.smartSortedAt = Date.now();
        this._saveToStorage();

        if (pl.id === this.activePlaylistId) {
            this._renderActivePlaylist();
        }
        this._renderSidebar();

        this.emit('playlistSmartSorted', pl);
        MixMaster.Utils.showNotification(
            `"${pl.name}" organizada — transições suaves por BPM, tom e energia`,
            'success'
        );
        return true;
    }

    // Altera a ordem de uma música dentro do array da playlist
    reorderTrack(playlistId, fromIndex, toIndex) {
        const pl = this.playlists.find(p => p.id === playlistId);
        if (!pl) return;
        if (pl.source === 'spotify') return;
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

        const btnSmartSort = document.getElementById('btn-smart-sort-playlist');
        if (btnSmartSort) {
            btnSmartSort.addEventListener('click', () => this.smartSortPlaylist());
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
            const isSpotify = pl.source === 'spotify';
            const matchStats = isSpotify ? this.getSpotifyMatchStats(pl) : null;
            const spotifyBadge = isSpotify
                ? `<span class="playlist-spotify-badge" title="Spotify">${matchStats ? `${matchStats.percent}% local` : 'Spotify'}</span>`
                : '';
            return `
                <div class="playlist-sidebar-item ${isActive ? 'active' : ''} ${isSpotify ? 'spotify-playlist' : ''}" data-playlist-id="${pl.id}">
                    <div class="playlist-item-color" style="background:${pl.color}"></div>
                    <div class="playlist-item-info">
                        <span class="playlist-item-name" title="Clique duas vezes para renomear">${this._escape(pl.name)}${spotifyBadge}</span>
                        <span class="playlist-item-count">${trackCount} faixa${trackCount !== 1 ? 's' : ''}${matchStats ? ` · ${matchStats.matched} tocáveis` : ''}</span>
                    </div>
                    ${isSpotify ? `<button class="btn-playlist-sync" data-playlist-id="${pl.id}" title="Sincronizar Spotify">↻</button>` : ''}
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
                if (e.target.closest('.btn-playlist-delete') || e.target.closest('.btn-playlist-sync')) return;
                const id = parseInt(el.dataset.playlistId);
                const playlist = this.playlists.find(p => p.id === id);
                if (playlist?.source === 'spotify') return;
                if (playlist) {
                    const novoNome = prompt('Digite o novo nome para a playlist:', playlist.name);
                    if (novoNome && novoNome.trim() !== '') {
                        this.renamePlaylist(id, novoNome);
                    }
                }
            });
        });

        sidebar.querySelectorAll('.btn-playlist-sync').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.app.spotify?.syncAll();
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
        const toolbar = document.getElementById('playlist-active-toolbar');
        const btnSmartSort = document.getElementById('btn-smart-sort-playlist');
        const pl = this.getActivePlaylist();

        if (titleEl) {
            if (pl) {
                const syncHint = pl.source === 'spotify' ? ' (Spotify)' : '';
                titleEl.textContent = pl.name + syncHint;
            } else {
                titleEl.textContent = 'Nenhuma';
            }
        }

        if (toolbar) {
            const showToolbar = pl && pl.trackIds.length >= 2;
            toolbar.classList.toggle('hidden', !showToolbar);
        }
        if (btnSmartSort) {
            btnSmartSort.disabled = !pl || pl.trackIds.length < 2;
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
        const isSpotifyPl = pl.source === 'spotify';
        tbody.innerHTML = tracks.map((track, index) => {
            const playable = MixMaster.UI.isTrackPlayable(track);
            const energyColor = track.energy > 0.7 ? '#ff2d55' : track.energy > 0.4 ? '#ff8c00' : '#00ff88';
            const energyWidth = Math.round((track.energy || 0) * 100);
            const displayName = track._displayName || track.name;
            const artistLine = track.artists?.length ? `<span class="track-artist">${this._escape(track.artists.join(', '))}</span>` : '';
            const thumb = track.imageUrl ? `<img class="track-thumb" src="${track.imageUrl}" alt="" loading="lazy">` : '';
            const statusBadge = (isSpotifyPl || MixMaster.UI.getTrackMatchStatus(track))
                ? MixMaster.UI.getPlaylistTrackStatusBadge(track)
                : '';
            const deckBtnClass = playable ? 'btn-pl-deck' : 'btn-pl-deck btn-deck-disabled';
            const deckDisabledAttr = playable ? '' : ' disabled';
            const queueDisabledAttr = playable ? '' : ' disabled';
            return `
                <tr class="playlist-track-row ${playable ? '' : 'track-unavailable'}" data-track-id="${track.id}" data-match-status="${MixMaster.UI.getTrackMatchStatus(track) || 'local'}" draggable="${playable && !isSpotifyPl}">
                    <td class="col-num">${index + 1}</td>
                    <td class="col-title">
                        <div class="track-title-cell">${thumb}<div><span class="track-title">${this._escape(displayName)}</span>${artistLine}${statusBadge}</div></div>
                    </td>
                    <td class="col-bpm">${track.bpm > 0 ? track.bpm.toFixed(1) : '---'}</td>
                    <td class="col-key"><span class="key-badge-small">${track.key || '--'}</span></td>
                    <td class="col-duration">${MixMaster.Utils.formatTime(track.duration)}</td>
                    <td class="col-energy">
                        <div class="energy-bar"><div class="energy-fill" style="width:${energyWidth}%;background:${energyColor}"></div></div>
                    </td>
                    <td class="col-actions">
                        <button class="btn-load-deck ${deckBtnClass}" data-deck="A" data-track-id="${track.id}" title="${playable ? 'Deck A' : 'Adicione o MP3 na biblioteca'}"${deckDisabledAttr}>A</button>
                        <button class="btn-load-deck ${deckBtnClass}" data-deck="B" data-track-id="${track.id}" title="${playable ? 'Deck B' : 'Adicione o MP3 na biblioteca'}"${deckDisabledAttr}>B</button>
                        <button class="btn-play-queue" data-track-id="${track.id}" title="Carregar na fila e no deck"${queueDisabledAttr}>Fila</button>
                        ${isSpotifyPl ? '' : `<button class="btn-remove-track" data-track-id="${track.id}" title="Remover">❌</button>`}
                    </td>
                </tr>`;
        }).join('');

        tbody.querySelectorAll('.btn-pl-deck').forEach(btn => {
            const trackId = parseInt(btn.dataset.trackId);
            const track = tracks.find(t => t.id === trackId);
            MixMaster.UI.applyDeckButtonState(btn, MixMaster.UI.isTrackPlayable(track));

            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (btn.disabled || !MixMaster.UI.isTrackPlayable(track)) return;
                const libraryTrack = track.audioBuffer
                    ? track
                    : this.app.library.tracks.find(t => t.id === track._spotifyEntry?.localTrackId);
                if (libraryTrack) this.app.library._loadTrackToDeck(libraryTrack, btn.dataset.deck);
            });
        });

        tbody.querySelectorAll('.btn-play-queue').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const trackId = parseInt(btn.dataset.trackId);
                const track = tracks.find(t => t.id === trackId);
                if (!MixMaster.UI.isTrackPlayable(track)) return;
                const playableTracks = tracks.filter(t => MixMaster.UI.isTrackPlayable(t))
                    .map(t => t.audioBuffer ? t : this.app.library.tracks.find(lt => lt.id === t._spotifyEntry?.localTrackId))
                    .filter(Boolean);
                const idx = playableTracks.findIndex(t => t.id === trackId || t.id === track?._spotifyEntry?.localTrackId);
                if (idx >= 0 && this.app.automix) {
                    this.app.automix.setQueueFromPlaylist(playableTracks, idx);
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

        if (isSpotifyPl) return;

        // Configurar reordenação por Drag and Drop
        this._bindDragReorder(tbody, pl);
    }

    _bindDragReorder(tbody, pl) {
        let dragId = null;

        tbody.querySelectorAll('.playlist-track-row').forEach(row => {
            row.addEventListener('dragstart', (e) => {
                dragId = parseInt(row.dataset.trackId);
                row.classList.add('dragging');
                e.dataTransfer.effectAllowed = 'copyMove';
                MixMaster.UI.setTrackDragData(e.dataTransfer, dragId);
                MixMaster.UI.notifyTrackDragStart(dragId);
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
    // PERSISTÊNCIA (IndexedDB via MixMaster.Storage)
    // ============================================================

    _buildStoragePayload() {
        return {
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
                filePath: t.filePath || null,
                source: t.source || null,
                spotifyId: t.spotifyId || null,
                spotifyUri: t.spotifyUri || null,
                isrc: t.isrc || null,
                artists: t.artists || null,
                album: t.album || null,
                imageUrl: t.imageUrl || null,
                matchStatus: t.matchStatus || null,
                localTrackId: t.localTrackId || null
            }))
        };
    }

    _saveToStorage() {
        clearTimeout(this._saveTimer);
        this._saveTimer = setTimeout(() => {
            this._persistToStorage().catch(err => {
                MixMaster.Logger.error('playlists', 'Erro ao salvar playlists', err, true);
            });
        }, 150);
    }

    async flushStorage() {
        clearTimeout(this._saveTimer);
        await this._persistToStorage();
    }

    async _persistToStorage() {
        const data = this._buildStoragePayload();
        await MixMaster.Storage.savePlaylistsData(data);
    }

    async _loadMetadataFromStorage() {
        try {
            const data = await MixMaster.Storage.getPlaylistsData();
            if (!data) return;
            this.playlists = data.playlists || [];
            this.activePlaylistId = data.activePlaylistId || null;
            this.nextId = data.nextId || 1;
            const tracks = data.tracks || [];
            tracks.forEach(t => this.trackRegistry.set(t.id, t));
        } catch (err) {
            MixMaster.Logger.error('playlists', 'Erro ao ler storage de playlists', err, true);
        }
    }

    async _reloadAudioFromDisk() {
        if (!window.electronAPI?.isDesktop || !this.app.library) return;
        const reloadedIds = new Set();

        for (const meta of this.trackRegistry.values()) {
            let targetId = meta.id;
            let filePath = meta.filePath;

            if (meta.source === 'spotify' && meta.localTrackId) {
                targetId = meta.localTrackId;
                if (reloadedIds.has(targetId)) continue;
            } else if (meta.source === 'spotify') {
                continue;
            }

            if (!filePath) continue;
            if (reloadedIds.has(targetId)) continue;

            try {
                const res = await window.electronAPI.readAudioFile(filePath);
                if (!res.ok) continue;
                const blob = new Blob([new Uint8Array(res.data)]);
                const file = new File([blob], res.name, { type: 'audio/mpeg' });
                file._electronPath = res.path;
                const track = await this.app.library.addTrack(file);
                if (track) {
                    track.id = targetId;
                    track.filePath = res.path;
                    this.trackRegistry.set(track.id, track);
                    reloadedIds.add(targetId);
                }
            } catch (err) {
                console.warn('Falha ao recarregar faixa:', filePath, err);
            }
        }
        if (MixMaster.SpotifyMatcher) {
            MixMaster.SpotifyMatcher.rematchAll(this.app);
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