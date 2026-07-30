// ============================================================
// MixMaster DJ — Spotify Manager (spotify.js)
// Conexão, sync de playlists e cache offline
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
    }

    get isAvailable() {
        return !!window.electronAPI?.spotify;
    }

    async init() {
        if (!this.isAvailable) return;

        window.addEventListener('online', () => { this._online = true; this._updateUI(); });
        window.addEventListener('offline', () => { this._online = false; this._updateUI(); });

        await this._loadClientIdFromStorage();
        await this.refreshStatus();
        await this._loadCacheIntoPlaylists();
        this._bindUI();
        this._updateUI();
    }

    async _loadClientIdFromStorage() {
        const stored = localStorage.getItem('mixmaster_spotify_client_id');
        if (stored) {
            await window.electronAPI.spotify.setClientId(stored);
        } else {
            const fromMain = await window.electronAPI.spotify.getClientId();
            if (fromMain) localStorage.setItem('mixmaster_spotify_client_id', fromMain);
        }
    }

    async setClientId(clientId) {
        if (!this.isAvailable) return;
        const trimmed = (clientId || '').trim();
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

    async connect() {
        if (!this.isAvailable) {
            MixMaster.Utils.showNotification('Spotify disponível apenas no app desktop', 'warning');
            return false;
        }

        const clientIdInput = document.getElementById('spotify-client-id');
        if (clientIdInput?.value.trim()) {
            await this.setClientId(clientIdInput.value.trim());
        }

        const result = await window.electronAPI.spotify.startAuth();
        if (!result.ok) {
            MixMaster.Utils.showNotification(result.error || 'Falha ao conectar Spotify', 'error');
            return false;
        }

        await this.refreshStatus();
        MixMaster.Utils.showNotification(`Spotify conectado${result.displayName ? `: ${result.displayName}` : ''}`, 'success');
        return true;
    }

    async disconnect() {
        if (!this.isAvailable) return;
        await window.electronAPI.spotify.logout();
        this.connected = false;
        this.displayName = null;
        this._updateUI();
        MixMaster.Utils.showNotification('Spotify desconectado', 'info');
    }

    async syncAll() {
        if (!this.isAvailable) return;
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
        MixMaster.Utils.showNotification('Sincronizando playlists do Spotify...', 'info', 5000);

        try {
            const plResult = await window.electronAPI.spotify.getPlaylists();
            if (!plResult.ok) throw new Error(plResult.error);

            const playlists = plResult.data || [];
            const pm = this.app.playlists;
            if (!pm) throw new Error('Gerenciador de playlists indisponível');

            for (const spPl of playlists) {
                await this._syncPlaylist(spPl, pm);
            }

            await this._syncLikedSongs(pm);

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
            pm.trackRegistry.set(entry.id, entry);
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
                name: '♥ Liked Songs',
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
            pm.trackRegistry.set(entry.id, entry);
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
        if (!trackIds.length) return map;

        const result = await window.electronAPI.spotify.getAudioFeatures(trackIds);
        if (!result.ok) return map;

        for (const f of result.data || []) {
            if (f?.id) map[f.id] = f;
        }
        return map;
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
            let pl = pm.playlists.find(p => p.source === 'spotify' && p.spotifyId === cachedPl.spotifyId);
            if (!pl) {
                pl = { ...cachedPl, trackIds: [...(cachedPl.trackIds || [])] };
                if (pl.id >= pm.nextId) pm.nextId = pl.id + 1;
                pm.playlists.push(pl);
            } else {
                Object.assign(pl, cachedPl, { trackIds: [...(cachedPl.trackIds || [])] });
            }
        }

        for (const t of cache.tracks || []) {
            pm.trackRegistry.set(t.id, t);
            if (t.id >= pm.nextId) pm.nextId = t.id + 1;
            this._tryMatch(t, pm);
        }

        pm._saveToStorage();
        pm._renderSidebar();
        pm._renderActivePlaylist();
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
            pm.trackRegistry.set(t.id, t);
            if (t.id >= pm.nextId) pm.nextId = t.id + 1;
        }
        this.lastSyncAt = spotifyCache.lastSyncAt || this.lastSyncAt;
        this.stats = spotifyCache.stats || this.stats;
    }

    _bindUI() {
        const btnConnect = document.getElementById('btn-spotify-connect');
        const btnDisconnect = document.getElementById('btn-spotify-disconnect');
        const btnSync = document.getElementById('btn-spotify-sync');
        const clientIdInput = document.getElementById('spotify-client-id');

        if (btnConnect) btnConnect.addEventListener('click', () => this.connect());
        if (btnDisconnect) btnDisconnect.addEventListener('click', () => this.disconnect());
        if (btnSync) btnSync.addEventListener('click', () => this.syncAll());

        if (clientIdInput) {
            const stored = localStorage.getItem('mixmaster_spotify_client_id');
            if (stored) clientIdInput.value = stored;
            clientIdInput.addEventListener('change', () => this.setClientId(clientIdInput.value));
        }
    }

    _updateUI() {
        const statusEl = document.getElementById('spotify-status');
        const statsEl = document.getElementById('spotify-stats');
        const btnConnect = document.getElementById('btn-spotify-connect');
        const btnDisconnect = document.getElementById('btn-spotify-disconnect');
        const btnSync = document.getElementById('btn-spotify-sync');
        const offlineHint = document.getElementById('spotify-offline-hint');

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

        if (statsEl) {
            if (this.lastSyncAt) {
                const date = new Date(this.lastSyncAt).toLocaleString('pt-BR');
                statsEl.textContent = `Última sync: ${date} — ${this.stats.playlists} playlists, ${this.stats.playable}/${this.stats.tracks} tocáveis`;
            } else {
                statsEl.textContent = 'Nenhuma sincronização ainda';
            }
        }

        if (btnConnect) btnConnect.disabled = this.connected || this.syncing;
        if (btnDisconnect) btnDisconnect.disabled = !this.connected || this.syncing;
        if (btnSync) {
            btnSync.disabled = this.syncing || (!this.connected && !this.lastSyncAt);
            btnSync.textContent = this.syncing ? 'Sincronizando...' : 'Sincronizar tudo';
        }

        if (offlineHint) {
            offlineHint.classList.toggle('hidden', this._online);
        }
    }
};
