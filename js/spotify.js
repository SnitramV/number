// ============================================================
// MixMaster DJ — Spotify Manager (spotify.js)
// Conexão, sync seletiva de playlists e cache offline
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.SpotifyManager = class SpotifyManager extends MixMaster.EventEmitter {
    constructor(app) {
        super();
        this.app = app;
        this.connected = false;
        this.displayName = null;
        this.syncing = false;
        this.lastSyncAt = null;
        this.stats = { playlists: 0, tracks: 0, playable: 0 };
        this._online = navigator.onLine;
        this._syncPrefsKey = 'mixmaster_spotify_sync_ids';
        this._modalPlaylists = [];
        this._restrictedAudio = new Set();
    }

    get isAvailable() {
        return !!window.electronAPI?.spotify;
    }

    async init() {
        if (!this.isAvailable) return;

        window.addEventListener('online', () => { this._online = true; this._updateUI(); });
        window.addEventListener('offline', () => { this._online = false; this._updateUI(); });

        await this._loadClientIdFromStorage();
        await this._loadRedirectUriHint();
        await this.refreshStatus();
        await this._loadCacheIntoPlaylists();
        this._bindUI();
        this._bindModals();
        this._updateUI();
    }

    async _loadRedirectUriHint() {
        const el = document.getElementById('spotify-redirect-uri');
        if (!el) return;
        try {
            const uri = await window.electronAPI.spotify.getRedirectUri();
            if (uri) el.textContent = uri;
        } catch (_) { /* ignore */ }
    }

    async _loadClientIdFromStorage() {
        const stored = localStorage.getItem('mixmaster_spotify_client_id');
        if (stored) {
            await window.electronAPI.spotify.setClientId(stored);
        } else {
            const fromMain = await window.electronAPI.spotify.getClientId();
            if (fromMain) {
                localStorage.setItem('mixmaster_spotify_client_id', fromMain);
                const input = document.getElementById('spotify-client-id');
                if (input && !input.value) input.value = fromMain;
            }
        }
    }

    getSavedSyncIds() {
        try {
            const raw = localStorage.getItem(this._syncPrefsKey);
            return raw ? JSON.parse(raw) : [];
        } catch (_) {
            return [];
        }
    }

    saveSyncIds(ids) {
        localStorage.setItem(this._syncPrefsKey, JSON.stringify(ids));
    }

    async setClientId(clientId) {
        if (!this.isAvailable) return;
        const trimmed = (clientId || '').trim();
        if (trimmed !== localStorage.getItem('mixmaster_spotify_client_id')) this._restrictedAudio.clear();
        localStorage.setItem('mixmaster_spotify_client_id', trimmed);
        await window.electronAPI.spotify.setClientId(trimmed);
    }

    async refreshStatus() {
        if (!this.isAvailable) return;
        const status = await window.electronAPI.spotify.getStatus();
        this.connected = status.connected;
        this.displayName = status.displayName;
        this._updateUI();
    }

    _authErrorMessage(error) {
        const msg = error || '';
        if (/redirect_uri|Not matching/i.test(msg)) {
            return 'Redirect URI não configurado no Spotify Dashboard. Cadastre exatamente: http://127.0.0.1:4387/callback (Settings → Redirect URIs).';
        }
        return msg || 'Falha ao conectar Spotify';
    }

    async connect(openPickerAfter = true) {
        if (!this.isAvailable) {
            MixMaster.Utils.showNotification('Spotify disponível apenas no app desktop', 'warning');
            return false;
        }

        const clientIdInput = document.getElementById('spotify-client-id');
        if (clientIdInput?.value.trim()) {
            await this.setClientId(clientIdInput.value.trim());
        } else {
            const fromMain = await window.electronAPI.spotify.getClientId();
            if (!fromMain) {
                MixMaster.Utils.showNotification(
                    'Configure o Client ID nas Configurações ou no arquivo .env',
                    'warning'
                );
                return false;
            }
        }

        const result = await window.electronAPI.spotify.startAuth();
        if (!result.ok) {
            MixMaster.Utils.showNotification(this._authErrorMessage(result.error), 'error', 8000);
            return false;
        }

        await this.refreshStatus();
        MixMaster.Utils.showNotification(
            `Spotify conectado${result.displayName ? `: ${result.displayName}` : ''}`,
            'success'
        );

        if (openPickerAfter) {
            await this.openPlaylistPickerModal();
        }
        return true;
    }

    async disconnect() {
        if (!this.isAvailable) return;
        await window.electronAPI.spotify.logout();
        this.connected = false;
        this.displayName = null;

        const pm = this.app.playlists;
        if (pm) {
            pm.playlists = pm.playlists.filter(p => p.source !== 'spotify');
            if (pm.activePlaylistId) {
                const active = pm.getActivePlaylist();
                if (!active) {
                    pm.activePlaylistId = pm.playlists.length > 0 ? pm.playlists[0].id : null;
                }
            }
            pm._saveToStorage();
            await this._saveCache(pm);
            pm._renderSidebar();
            pm._renderActivePlaylist();
        }

        this._updateUI();
        MixMaster.Utils.showNotification('Spotify desconectado', 'info');
    }

    async openPlaylistPickerModal() {
        if (!this.connected) {
            MixMaster.Utils.showNotification('Conecte sua conta Spotify primeiro', 'warning');
            return;
        }
        if (!this._online) {
            MixMaster.Utils.showNotification('Sem conexão com a internet', 'warning');
            return;
        }

        const modal = document.getElementById('spotify-playlist-modal');
        const listEl = document.getElementById('spotify-playlist-picker-list');
        if (!modal || !listEl) return;

        listEl.innerHTML = '<p class="modal-hint">Carregando playlists...</p>';
        modal.classList.remove('hidden');

        const plResult = await window.electronAPI.spotify.getPlaylists();
        if (!plResult.ok) {
            listEl.innerHTML = `<p class="modal-hint">Erro: ${this._escape(plResult.error)}</p>`;
            return;
        }

        const playlists = plResult.data || [];
        const savedIds = new Set(this.getSavedSyncIds());
        const likedEntry = {
            id: '__liked_songs__',
            name: 'Liked Songs',
            tracks: { total: '?' },
            images: []
        };

        this._modalPlaylists = [likedEntry, ...playlists];
        const hasSaved = savedIds.size > 0;

        listEl.innerHTML = this._modalPlaylists.map(pl => {
            const checked = hasSaved ? savedIds.has(pl.id) : false;
            const img = pl.images?.[0]?.url
                ? `<img src="${pl.images[0].url}" alt="">`
                : `<div class="spotify-playlist-placeholder">${MixMaster.Utils.iconHtml('music', 'icon')}</div>`;
            const count = pl.tracks?.total != null ? `${pl.tracks.total} faixas` : '';
            return `
                <label class="spotify-playlist-picker-item">
                    <input type="checkbox" value="${this._escapeAttr(pl.id)}" ${checked ? 'checked' : ''}>
                    ${img}
                    <div class="spotify-playlist-picker-info">
                        <strong>${this._escape(pl.name)}</strong>
                        <span>${count}</span>
                    </div>
                </label>`;
        }).join('');

        if (!hasSaved) {
            listEl.querySelectorAll('input[type="checkbox"]').forEach(cb => { cb.checked = false; });
        }
    }

    closePlaylistPickerModal() {
        document.getElementById('spotify-playlist-modal')?.classList.add('hidden');
    }

    _getSelectedPlaylistIdsFromModal() {
        const listEl = document.getElementById('spotify-playlist-picker-list');
        if (!listEl) return [];
        return Array.from(listEl.querySelectorAll('input[type="checkbox"]:checked'))
            .map(cb => cb.value);
    }

    async syncSelected(selectedIds = null) {
        const ids = selectedIds || this._getSelectedPlaylistIdsFromModal();
        if (!ids.length) {
            MixMaster.Utils.showNotification('Selecione pelo menos uma playlist', 'warning');
            return;
        }

        this.saveSyncIds(ids);
        this.closePlaylistPickerModal();
        await this._runSync(ids);
    }

    async syncAll() {
        if (!this.isAvailable) return;
        if (!this.connected) {
            MixMaster.Utils.showNotification('Conecte sua conta Spotify primeiro', 'warning');
            return;
        }
        await this.openPlaylistPickerModal();
    }

    async syncPlaylistBySpotifyId(spotifyId) {
        if (!this.isAvailable || !this.connected || !this._online) {
            MixMaster.Utils.showNotification('Conecte ao Spotify e verifique a internet', 'warning');
            return;
        }
        await this._runSync([spotifyId]);
    }

    async resyncSaved() {
        const ids = this.getSavedSyncIds();
        if (!ids.length) {
            await this.openPlaylistPickerModal();
            return;
        }
        await this._runSync(ids);
    }

    async _runSync(selectedIds) {
        if (this.syncing) return;

        if (!this._online) {
            MixMaster.Utils.showNotification('Sem conexão — usando cache offline', 'warning');
            return;
        }

        if (!this.connected) {
            MixMaster.Utils.showNotification('Conecte sua conta Spotify primeiro', 'warning');
            return;
        }

        this.syncing = true;
        this._updateUI();
        MixMaster.Utils.showNotification('Sincronizando playlists selecionadas...', 'info', 5000);

        try {
            const pm = this.app.playlists;
            if (!pm) throw new Error('Gerenciador de playlists indisponível');

            const includeLiked = selectedIds.includes('__liked_songs__');
            const playlistIds = selectedIds.filter(id => id !== '__liked_songs__');

            if (playlistIds.length) {
                const plResult = await window.electronAPI.spotify.getPlaylists();
                if (!plResult.ok) throw new Error(plResult.error);

                const allPlaylists = plResult.data || [];
                const toSync = allPlaylists.filter(p => playlistIds.includes(p.id));

                for (const spPl of toSync) {
                    await this._syncPlaylist(spPl, pm);
                }

                this._removeStaleSpotifyPlaylists(playlistIds, includeLiked, pm);
            } else if (!includeLiked) {
                this._removeStaleSpotifyPlaylists([], false, pm);
            }

            if (includeLiked) {
                await this._syncLikedSongs(pm);
            } else {
                this._removeLikedSongsPlaylist(pm);
            }

            this.lastSyncAt = Date.now();
            this._computeStats(pm);
            await this._saveCache(pm);
            pm._saveToStorage();
            pm._renderSidebar();
            pm._renderActivePlaylist();
            this._updateUI();

            MixMaster.Utils.showNotification(
                `Sync concluído: ${this.stats.playlists} playlists, ${this.stats.playable}/${this.stats.tracks} tocáveis`,
                'success', 5000
            );
            this.emit('synced', this.stats);
        } catch (err) {
            console.error('Spotify sync:', err);
            MixMaster.Utils.showNotification(`Erro na sync: ${err.message}`, 'error');
        } finally {
            this.syncing = false;
            this._updateUI();
        }
    }

    _removeStaleSpotifyPlaylists(keptIds, keepLiked, pm) {
        const kept = new Set(keptIds);
        pm.playlists = pm.playlists.filter(pl => {
            if (pl.source !== 'spotify') return true;
            if (pl.spotifyId === '__liked_songs__') return keepLiked;
            return kept.has(pl.spotifyId);
        });
    }

    _removeLikedSongsPlaylist(pm) {
        pm.playlists = pm.playlists.filter(
            p => !(p.source === 'spotify' && p.spotifyId === '__liked_songs__')
        );
    }

    async _syncPlaylist(spPl, pm) {
        const tracksResult = await window.electronAPI.spotify.getPlaylistTracks(spPl.id);
        if (!tracksResult.ok) {
            console.warn('Falha playlist:', spPl.name, tracksResult.error);
            return;
        }

        const rawItems = tracksResult.data || [];
        const spTracks = rawItems
            .map(item => item.track)
            .filter(t => t && t.id && t.type === 'track');

        const featuresMap = await this._fetchFeatures(spTracks.map(t => t.id));

        let playlist = pm.playlists.find(p => p.source === 'spotify' && p.spotifyId === spPl.id);
        if (!playlist) {
            playlist = {
                id: pm.nextId++,
                name: spPl.name,
                trackIds: [],
                createdAt: Date.now(),
                color: '#1DB954',
                source: 'spotify',
                spotifyId: spPl.id,
                spotifySnapshotId: spPl.snapshot_id,
                coverUrl: spPl.images?.[0]?.url || null,
                lastSyncedAt: Date.now()
            };
            pm.playlists.push(playlist);
        } else {
            playlist.name = spPl.name;
            playlist.spotifySnapshotId = spPl.snapshot_id;
            playlist.coverUrl = spPl.images?.[0]?.url || playlist.coverUrl;
            playlist.lastSyncedAt = Date.now();
            playlist.trackIds = [];
        }

        for (const spTrack of spTracks) {
            const entry = this._buildRegistryEntry(spTrack, featuresMap[spTrack.id], pm);
            pm._setRegistryEntry(entry.id, entry);
            playlist.trackIds.push(entry.id);
        }
    }

    async _syncLikedSongs(pm) {
        const likedResult = await window.electronAPI.spotify.getLikedTracks();
        if (!likedResult.ok) {
            console.warn('Falha Liked Songs:', likedResult.error);
            return;
        }

        const rawItems = likedResult.data || [];
        const spTracks = rawItems.map(item => item.track).filter(t => t && t.id);
        const featuresMap = await this._fetchFeatures(spTracks.map(t => t.id));

        const LIKED_ID = '__liked_songs__';
        let playlist = pm.playlists.find(p => p.source === 'spotify' && p.spotifyId === LIKED_ID);
        if (!playlist) {
            playlist = {
                id: pm.nextId++,
                name: 'Liked Songs',
                trackIds: [],
                createdAt: Date.now(),
                color: '#1DB954',
                source: 'spotify',
                spotifyId: LIKED_ID,
                coverUrl: null,
                lastSyncedAt: Date.now()
            };
            pm.playlists.push(playlist);
        } else {
            playlist.lastSyncedAt = Date.now();
            playlist.trackIds = [];
        }

        for (const spTrack of spTracks) {
            const entry = this._buildRegistryEntry(spTrack, featuresMap[spTrack.id], pm);
            pm._setRegistryEntry(entry.id, entry);
            playlist.trackIds.push(entry.id);
        }
    }

    _buildRegistryEntry(spTrack, features, pm) {
        const existing = this._findExistingEntry(spTrack.id, pm);
        if (existing) {
            this._updateEntryFromSpotify(existing, spTrack, features);
            this._tryMatch(existing, pm);
            return existing;
        }

        // Garante que o ID mintado aqui não colide com um ID de faixa local
        // já existente (os dois módulos usam contadores independentes que
        // compartilham o mesmo trackRegistry — ver _setRegistryEntry).
        const libraryNextId = this.app.library?.nextId;
        if (libraryNextId != null && libraryNextId > pm.nextId) {
            pm.nextId = libraryNextId;
        }

        const entry = {
            id: pm.nextId++,
            source: 'spotify',
            spotifyId: spTrack.id,
            spotifyUri: spTrack.uri,
            isrc: spTrack.external_ids?.isrc || null,
            name: spTrack.name,
            fullName: `${(spTrack.artists || []).map(a => a.name).join(', ')} - ${spTrack.name}`,
            artists: (spTrack.artists || []).map(a => a.name),
            album: spTrack.album?.name || '',
            duration: (spTrack.duration_ms || 0) / 1000,
            imageUrl: spTrack.album?.images?.[0]?.url || null,
            bpm: features?.tempo ? Math.round(features.tempo * 10) / 10 : 0,
            key: MixMaster.SpotifyMatcher.spotifyKeyToCamelot(features?.key, features?.mode),
            energy: features?.energy ?? 0.5,
            matchStatus: 'missing',
            localTrackId: null,
            filePath: null
        };

        this._tryMatch(entry, pm);
        return entry;
    }

    _findExistingEntry(spotifyId, pm) {
        for (const entry of pm.trackRegistry.values()) {
            if (entry.spotifyId === spotifyId) return entry;
        }
        return null;
    }

    _updateEntryFromSpotify(entry, spTrack, features) {
        entry.name = spTrack.name;
        entry.fullName = `${(spTrack.artists || []).map(a => a.name).join(', ')} - ${spTrack.name}`;
        entry.artists = (spTrack.artists || []).map(a => a.name);
        entry.album = spTrack.album?.name || '';
        entry.duration = (spTrack.duration_ms || 0) / 1000;
        entry.imageUrl = spTrack.album?.images?.[0]?.url || entry.imageUrl;
        entry.isrc = spTrack.external_ids?.isrc || entry.isrc;
        if (features) {
            if (features.tempo) entry.bpm = Math.round(features.tempo * 10) / 10;
            entry.key = MixMaster.SpotifyMatcher.spotifyKeyToCamelot(features.key, features.mode) || entry.key;
            if (features.energy != null) entry.energy = features.energy;
        }
    }

    _tryMatch(entry, pm) {
        const library = this.app.library;
        if (!library) return;

        const result = MixMaster.SpotifyMatcher.findBestMatch(entry, library.tracks);
        if (result) {
            MixMaster.SpotifyMatcher.applyMatch(entry, result.track);
        } else {
            entry.matchStatus = 'missing';
            entry.localTrackId = null;
            entry.filePath = null;
        }
    }

    async _fetchFeatures(trackIds) {
        const map = {};
        if (!trackIds.length || this._restrictedAudio.has('features')) return map;

        const result = await window.electronAPI.spotify.getAudioFeatures(trackIds);
        if (!result.ok) { this._noteAudioRestriction('features', result); return map; }

        for (const f of result.data || []) {
            if (f?.id) map[f.id] = f;
        }
        return map;
    }

    /** GET /v1/audio-analysis/{id} — estrutura de seções para phrase matching no Automix */
    async fetchAudioAnalysis(spotifyId) {
        if (!this.isAvailable || !spotifyId || this._restrictedAudio.has('analysis')) return null;

        if (!this.connected) {
            return null;
        }

        try {
            const result = await window.electronAPI.spotify.getAudioAnalysis(spotifyId);
            if (!result.ok) {
                this._noteAudioRestriction('analysis', result);
                console.warn('Spotify audio-analysis:', result.error);
                return null;
            }
            return result.data;
        } catch (err) {
            console.warn('fetchAudioAnalysis:', err);
            return null;
        }
    }

    _noteAudioRestriction(endpoint, result) {
        if (![403, 404, 410].includes(result.status)) return;
        this._restrictedAudio.add(endpoint);
        const el = document.getElementById('analysis-spotify-status');
        if (el) el.textContent = 'Spotify não disponibilizou a análise de áudio para este aplicativo. BPM, tom e transições continuam usando a análise local.';
    }

    /** Cache em memória para evitar requisições repetidas durante Automix */
    async getAudioAnalysisCached(spotifyId) {
        if (!spotifyId) return null;
        if (!this._analysisCache) this._analysisCache = new Map();
        if (this._analysisCache.has(spotifyId)) {
            return this._analysisCache.get(spotifyId);
        }
        const data = await this.fetchAudioAnalysis(spotifyId);
        if (data) this._analysisCache.set(spotifyId, data);
        return data;
    }

    _computeStats(pm) {
        const spotifyPlaylists = pm.playlists.filter(p => p.source === 'spotify');
        let tracks = 0;
        let playable = 0;

        for (const pl of spotifyPlaylists) {
            for (const tid of pl.trackIds) {
                tracks++;
                const entry = pm.trackRegistry.get(tid);
                if (entry?.matchStatus === 'matched') playable++;
            }
        }

        this.stats = {
            playlists: spotifyPlaylists.length,
            tracks,
            playable
        };
    }

    async _saveCache(pm) {
        const spotifyPlaylists = pm.playlists.filter(p => p.source === 'spotify');
        const trackIds = new Set();
        spotifyPlaylists.forEach(pl => pl.trackIds.forEach(id => trackIds.add(id)));

        const tracks = [];
        trackIds.forEach(id => {
            const t = pm.trackRegistry.get(id);
            if (t) tracks.push({ ...t });
        });

        const cache = {
            version: 1,
            lastSyncAt: this.lastSyncAt,
            playlists: spotifyPlaylists.map(p => ({ ...p, trackIds: [...p.trackIds] })),
            tracks,
            stats: this.stats
        };

        await window.electronAPI.spotify.cacheSave(cache);
    }

    async _loadCacheIntoPlaylists() {
        if (!this.isAvailable) return;

        const result = await window.electronAPI.spotify.cacheLoad();
        if (!result.ok || !result.data) return;

        const cache = result.data;
        const pm = this.app.playlists;
        if (!pm) return;

        this.lastSyncAt = cache.lastSyncAt || null;
        this.stats = cache.stats || this.stats;

        for (const cachedPl of cache.playlists || []) {
            const pl = pm.playlists.find(p => p.source === 'spotify' && p.spotifyId === cachedPl.spotifyId);
            if (!pl) continue;
            Object.assign(pl, cachedPl, { trackIds: [...(cachedPl.trackIds || [])] });
        }

        for (const t of cache.tracks || []) {
            pm._setRegistryEntry(t.id, t);
            this._tryMatch(t, pm);
        }

        pm._saveToStorage();
        pm._renderSidebar();
        pm._renderActivePlaylist();
        await this._saveCache(pm);
    }

    getCacheSnapshot() {
        const pm = this.app.playlists;
        if (!pm) return null;

        const spotifyPlaylists = pm.playlists.filter(p => p.source === 'spotify');
        const trackIds = new Set();
        spotifyPlaylists.forEach(pl => pl.trackIds.forEach(id => trackIds.add(id)));
        const tracks = [];
        trackIds.forEach(id => {
            const t = pm.trackRegistry.get(id);
            if (t) tracks.push({ ...t });
        });

        return {
            version: 1,
            lastSyncAt: this.lastSyncAt,
            playlists: spotifyPlaylists.map(p => ({ ...p, trackIds: [...p.trackIds] })),
            tracks,
            stats: this.stats
        };
    }

    applyCacheFromBackup(spotifyCache, pm) {
        if (!spotifyCache?.playlists) return;
        for (const cachedPl of spotifyCache.playlists) {
            const exists = pm.playlists.find(p => p.source === 'spotify' && p.spotifyId === cachedPl.spotifyId);
            if (!exists) {
                pm.playlists.push({ ...cachedPl, trackIds: [...(cachedPl.trackIds || [])] });
            }
        }
        for (const t of spotifyCache.tracks || []) {
            pm._setRegistryEntry(t.id, t);
        }
        this.lastSyncAt = spotifyCache.lastSyncAt || this.lastSyncAt;
        this.stats = spotifyCache.stats || this.stats;
    }

    getAllSpotifyRegistryEntries() {
        const pm = this.app.playlists;
        if (!pm) return [];
        const entries = [];
        for (const entry of pm.trackRegistry.values()) {
            if (entry.source === 'spotify') entries.push(entry);
        }
        return entries.sort((a, b) => (a.fullName || a.name).localeCompare(b.fullName || b.name));
    }

    openSpotifyTracksModal() {
        const pm = this.app.playlists;
        const pl = pm?.getActivePlaylist();
        if (!pl || pl.source !== 'mixed') return;

        const modal = document.getElementById('spotify-tracks-modal');
        const listEl = document.getElementById('spotify-tracks-picker-list');
        const searchEl = document.getElementById('spotify-tracks-search');
        if (!modal || !listEl) return;

        const entries = this.getAllSpotifyRegistryEntries();
        if (!entries.length) {
            MixMaster.Utils.showNotification('Sincronize playlists do Spotify primeiro', 'warning');
            return;
        }

        const render = (filter = '') => {
            const q = filter.toLowerCase();
            const filtered = q
                ? entries.filter(e => (e.fullName || e.name).toLowerCase().includes(q))
                : entries;

            listEl.innerHTML = filtered.length
                ? filtered.map(entry => {
                    const inPlaylist = pl.trackIds.includes(entry.id);
                    const img = entry.imageUrl
                        ? `<img src="${entry.imageUrl}" alt="">`
                        : `<div class="spotify-playlist-placeholder">${MixMaster.Utils.iconHtml('music', 'icon')}</div>`;
                    const status = entry.matchStatus === 'matched' ? 'Tocável' : 'Sem MP3 local';
                    return `
                        <label class="spotify-track-picker-item">
                            <input type="checkbox" value="${entry.id}" ${inPlaylist ? 'disabled checked' : ''}>
                            ${img}
                            <div class="spotify-track-picker-info">
                                <strong>${this._escape(entry.fullName || entry.name)}</strong>
                                <span>${status}${inPlaylist ? ' · já na playlist' : ''}</span>
                            </div>
                        </label>`;
                }).join('')
                : '<p class="modal-hint">Nenhuma faixa encontrada</p>';
        };

        render();
        if (searchEl) {
            searchEl.value = '';
            searchEl.oninput = () => render(searchEl.value);
        }

        modal.classList.remove('hidden');
    }

    closeSpotifyTracksModal() {
        document.getElementById('spotify-tracks-modal')?.classList.add('hidden');
    }

    addSelectedSpotifyTracksToMixed() {
        const pm = this.app.playlists;
        const pl = pm?.getActivePlaylist();
        if (!pl || pl.source !== 'mixed') return;

        const listEl = document.getElementById('spotify-tracks-picker-list');
        const selected = Array.from(listEl?.querySelectorAll('input[type="checkbox"]:checked:not(:disabled)') || [])
            .map(cb => parseInt(cb.value, 10));

        if (!selected.length) {
            MixMaster.Utils.showNotification('Selecione faixas para adicionar', 'warning');
            return;
        }

        let added = 0;
        for (const registryId of selected) {
            const entry = pm.trackRegistry.get(registryId);
            if (entry && !pl.trackIds.includes(registryId)) {
                pl.trackIds.push(registryId);
                added++;
            }
        }

        if (added) {
            pm._saveToStorage();
            pm._renderActivePlaylist();
            MixMaster.Utils.showNotification(`${added} faixa(s) adicionada(s)`, 'success');
        }
        this.closeSpotifyTracksModal();
    }

    _bindModals() {
        document.getElementById('spotify-modal-close')?.addEventListener('click', () => this.closePlaylistPickerModal());
        document.getElementById('spotify-modal-cancel')?.addEventListener('click', () => this.closePlaylistPickerModal());
        document.getElementById('spotify-modal-sync')?.addEventListener('click', () => this.syncSelected());
        document.getElementById('spotify-modal-select-all')?.addEventListener('click', () => {
            document.querySelectorAll('#spotify-playlist-picker-list input[type="checkbox"]')
                .forEach(cb => { cb.checked = true; });
        });
        document.getElementById('spotify-modal-select-none')?.addEventListener('click', () => {
            document.querySelectorAll('#spotify-playlist-picker-list input[type="checkbox"]')
                .forEach(cb => { cb.checked = false; });
        });

        document.getElementById('spotify-tracks-modal-close')?.addEventListener('click', () => this.closeSpotifyTracksModal());
        document.getElementById('spotify-tracks-modal-cancel')?.addEventListener('click', () => this.closeSpotifyTracksModal());
        document.getElementById('spotify-tracks-modal-add')?.addEventListener('click', () => this.addSelectedSpotifyTracksToMixed());

        document.getElementById('spotify-playlist-modal')?.addEventListener('click', (e) => {
            if (e.target.id === 'spotify-playlist-modal') this.closePlaylistPickerModal();
        });
        document.getElementById('spotify-tracks-modal')?.addEventListener('click', (e) => {
            if (e.target.id === 'spotify-tracks-modal') this.closeSpotifyTracksModal();
        });
    }

    _bindUI() {
        document.getElementById('btn-spotify-connect-sidebar')?.addEventListener('click', () => this.connect(true));
        document.getElementById('btn-spotify-disconnect-sidebar')?.addEventListener('click', () => this.disconnect());
        document.getElementById('btn-spotify-sync-sidebar')?.addEventListener('click', () => {
            if (this.connected) this.openPlaylistPickerModal();
            else MixMaster.Utils.showNotification('Conecte ao Spotify primeiro', 'warning');
        });

        const clientIdInput = document.getElementById('spotify-client-id');
        if (clientIdInput) {
            const stored = localStorage.getItem('mixmaster_spotify_client_id');
            if (stored) clientIdInput.value = stored;
            clientIdInput.addEventListener('change', () => this.setClientId(clientIdInput.value));
        }

        document.getElementById('btn-add-spotify-to-mixed')?.addEventListener('click', () => {
            this.openSpotifyTracksModal();
        });

        document.getElementById('btn-play-mixed-playlist')?.addEventListener('click', () => {
            const pm = this.app.playlists;
            const pl = pm?.getActivePlaylist();
            if (!pl || pl.source !== 'mixed' || !this.app.automix) return;

            const tracks = pm.getActiveTracks().filter(t => MixMaster.UI.isTrackPlayable(t))
                .map(t => t.audioBuffer ? t : this.app.library.tracks.find(lt => lt.id === t._spotifyEntry?.localTrackId || lt.id === t.id))
                .filter(Boolean);

            if (!tracks.length) {
                MixMaster.Utils.showNotification('Nenhuma faixa tocável na playlist mixada', 'warning');
                return;
            }

            this.app.automix.loadPlaylistToQueue(tracks, 0, {
                append: this.app.automix.queue.length > 0,
                autoPlay: true
            });
            MixMaster.Utils.showNotification(`Tocando "${pl.name}" com transições suaves`, 'success');
        });
    }

    _updateUI() {
        const connectedLabel = this.connected
            ? (this.displayName || 'Conectado')
            : 'Desconectado';

        const statusEl = document.getElementById('spotify-status');
        const statsEl = document.getElementById('spotify-stats');
        const sidebarStatus = document.getElementById('spotify-sidebar-status');
        const offlineHint = document.getElementById('spotify-offline-hint');
        const disconnectedRow = document.getElementById('spotify-sidebar-disconnected');
        const connectedRow = document.getElementById('spotify-sidebar-connected');
        const connectBtn = document.getElementById('btn-spotify-connect-sidebar');
        const syncBtn = document.getElementById('btn-spotify-sync-sidebar');
        const disconnectBtn = document.getElementById('btn-spotify-disconnect-sidebar');

        if (statusEl) {
            if (!this.isAvailable) {
                statusEl.textContent = 'Disponível apenas no app desktop (Electron)';
                statusEl.className = 'spotify-status disconnected';
            } else if (this.connected) {
                statusEl.textContent = `Conectado${this.displayName ? ` como ${this.displayName}` : ''}`;
                statusEl.className = 'spotify-status connected';
            } else {
                statusEl.textContent = 'Desconectado';
                statusEl.className = 'spotify-status disconnected';
            }
        }

        if (sidebarStatus) {
            sidebarStatus.textContent = connectedLabel;
            sidebarStatus.classList.toggle('connected', this.connected);
        }

        disconnectedRow?.classList.toggle('hidden', this.connected);
        connectedRow?.classList.toggle('hidden', !this.connected);

        if (statsEl) {
            if (this.lastSyncAt) {
                const date = new Date(this.lastSyncAt).toLocaleString('pt-BR');
                statsEl.textContent = `Última sync: ${date} — ${this.stats.playlists} playlists, ${this.stats.playable}/${this.stats.tracks} tocáveis`;
            } else {
                statsEl.textContent = 'Nenhuma sincronização ainda';
            }
        }

        if (connectBtn) connectBtn.disabled = this.syncing;
        if (syncBtn) syncBtn.disabled = this.syncing;
        if (disconnectBtn) disconnectBtn.disabled = this.syncing;

        if (offlineHint) {
            offlineHint.classList.toggle('hidden', this._online);
        }
    }

    _escape(str) {
        const div = document.createElement('div');
        div.textContent = str || '';
        return div.innerHTML;
    }

    _escapeAttr(str) {
        return String(str || '').replace(/"/g, '&quot;');
    }
};
