// ============================================================
// MixMaster DJ — IndexedDB Storage (storage.js)
// Persistência assíncrona para playlists, markers, atalhos e aprendizado
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.Storage = {
    DB_NAME: 'MixmasterDJ',
    DB_VERSION: 1,
    STORE_KV: 'kv',
    STORE_META: 'meta',

    KEY_PLAYLISTS: 'playlists_data',
    KEY_BACKUP_PRE_IMPORT: 'backup_pre_import',
    KEY_MARKERS: 'track_markers',
    KEY_MANUAL_TRACK_OVERRIDES: 'manual_track_overrides',
    KEY_SHORTCUTS: 'shortcuts',
    KEY_LEARNING: 'learning',
    KEY_HISTORY: 'history',
    KEY_GLOBAL_SHORTCUT: 'global_shortcut_enabled',
    // Transições aprendidas com exemplos reais que o usuário ensina ao
    // Automix (ver js/learned-transitions.js). Nome deliberadamente diferente
    // de KEY_LEARNING acima — aquela é o progresso do modo tutorial
    // (js/learning.js), sem relação nenhuma com isto.
    KEY_LEARNED_TRANSITIONS: 'learned_transitions',

    META_MIGRATED_PLAYLISTS: 'migrated_playlists_v1',
    META_MIGRATED_MARKERS: 'migrated_markers_v1',
    META_MIGRATED_SHORTCUTS: 'migrated_shortcuts_v1',
    META_MIGRATED_LEARNING: 'migrated_learning_v1',
    META_MIGRATED_GLOBAL_SHORTCUT: 'migrated_global_shortcut_v1',

    _dbPromise: null,

    _openDB() {
        if (this._dbPromise) return this._dbPromise;

        this._dbPromise = new Promise((resolve, reject) => {
            if (!window.indexedDB) {
                reject(new Error('IndexedDB não disponível neste ambiente'));
                return;
            }

            const request = indexedDB.open(this.DB_NAME, this.DB_VERSION);

            request.onupgradeneeded = (event) => {
                const db = event.target.result;
                if (!db.objectStoreNames.contains(this.STORE_KV)) {
                    db.createObjectStore(this.STORE_KV);
                }
                if (!db.objectStoreNames.contains(this.STORE_META)) {
                    db.createObjectStore(this.STORE_META);
                }
            };

            request.onsuccess = () => {
                const db = request.result;
                db.onversionchange = () => { db.close(); this._dbPromise = null; };
                resolve(db);
            };
            request.onerror = () => reject(request.error);
        });

        this._dbPromise = this._dbPromise.catch(error => {
            this._dbPromise = null;
            throw error;
        });
        return this._dbPromise;
    },

    async get(storeName, key) {
        const db = await this._openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(storeName, 'readonly');
            const req = tx.objectStore(storeName).get(key);
            req.onsuccess = () => resolve(req.result ?? null);
            req.onerror = () => reject(req.error);
        });
    },

    async set(storeName, key, value) {
        const db = await this._openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(storeName, 'readwrite');
            tx.objectStore(storeName).put(value, key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error || new Error('Gravação cancelada'));
        });
    },

    async remove(storeName, key) {
        const db = await this._openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(storeName, 'readwrite');
            tx.objectStore(storeName).delete(key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error || new Error('Exclusão cancelada'));
        });
    },

    async _migrateJsonFromLocalStorage(metaKey, localKey, idbKey, label) {
        const migrated = await this.get(this.STORE_META, metaKey);
        if (migrated) return;

        const raw = localStorage.getItem(localKey);
        let data;
        if (raw != null) {
            try { data = JSON.parse(raw); }
            catch (err) {
                // Preserve malformed legacy data for recovery, but allow IDB reads.
                MixMaster.Logger?.error('storage', `JSON legado inválido em ${label}; cópia preservada`, err, true);
                await this.set(this.STORE_META, metaKey, Date.now());
                return;
            }
            // Storage failures must propagate without deleting the only copy.
            if (await this.get(this.STORE_KV, idbKey) == null) {
                await this.set(this.STORE_KV, idbKey, data);
            }
        }
        await this.set(this.STORE_META, metaKey, Date.now());
        if (raw != null) localStorage.removeItem(localKey);
    },

    async setMany(values) {
        const db = await this._openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(this.STORE_KV, 'readwrite');
            const store = tx.objectStore(this.STORE_KV);
            tx.oncomplete = () => resolve();
            tx.onerror = tx.onabort = () => reject(tx.error || new Error('Restauração cancelada'));
            try {
                for (const [key, value] of Object.entries(values)) store.put(value, key);
            } catch (error) {
                tx.abort(); reject(error);
            }
        });
    },

    emptyPlaylistsData() {
        return { playlists: [], activePlaylistId: null, nextId: 1, tracks: [] };
    },

    async migratePlaylistsFromLocalStorage() {
        await this._migrateJsonFromLocalStorage(
            this.META_MIGRATED_PLAYLISTS,
            'mixmaster_playlists_data',
            this.KEY_PLAYLISTS,
            'Playlists'
        );
    },

    async getPlaylistsData() {
        await this.migratePlaylistsFromLocalStorage();
        const data = await this.get(this.STORE_KV, this.KEY_PLAYLISTS);
        return data || this.emptyPlaylistsData();
    },

    async savePlaylistsData(data) {
        await this.set(this.STORE_KV, this.KEY_PLAYLISTS, data);
    },

    async savePreImportBackup(data) {
        await this.set(this.STORE_KV, this.KEY_BACKUP_PRE_IMPORT, data);
    },

    async migrateMarkersFromLocalStorage() {
        await this._migrateJsonFromLocalStorage(
            this.META_MIGRATED_MARKERS,
            'mixmaster_track_markers',
            this.KEY_MARKERS,
            'Track markers'
        );
    },

    async getTrackMarkers() {
        await this.migrateMarkersFromLocalStorage();
        const data = await this.get(this.STORE_KV, this.KEY_MARKERS);
        return data && typeof data === 'object' ? data : {};
    },

    async saveTrackMarkers(data) {
        await this.set(this.STORE_KV, this.KEY_MARKERS, data);
    },

    // Correções manuais de tom/BPM feitas pelo usuário na biblioteca (ver
    // library.js:_promptKeyEdit/_promptBpmEdit). Indexado por caminho/nome
    // de arquivo (não por track.id, que é reatribuído a cada sessão) — ver
    // library.js:_trackOverrideKey. Feature nova, sem dado legado em
    // localStorage pra migrar.
    async getManualTrackOverrides() {
        const data = await this.get(this.STORE_KV, this.KEY_MANUAL_TRACK_OVERRIDES);
        return data && typeof data === 'object' ? data : {};
    },

    async saveManualTrackOverrides(data) {
        await this.set(this.STORE_KV, this.KEY_MANUAL_TRACK_OVERRIDES, data);
    },

    async getHistory() {
        const data = await this.get(this.STORE_KV, this.KEY_HISTORY);
        return Array.isArray(data) ? data.slice(0, 50) : [];
    },

    async saveHistory(data) {
        await this.set(this.STORE_KV, this.KEY_HISTORY, data.slice(0, 50));
    },

    async migrateShortcutsFromLocalStorage() {
        await this._migrateJsonFromLocalStorage(
            this.META_MIGRATED_SHORTCUTS,
            'mixmaster_shortcuts',
            this.KEY_SHORTCUTS,
            'Atalhos'
        );
    },

    async getShortcuts() {
        await this.migrateShortcutsFromLocalStorage();
        return await this.get(this.STORE_KV, this.KEY_SHORTCUTS);
    },

    async saveShortcuts(data) {
        await this.set(this.STORE_KV, this.KEY_SHORTCUTS, data);
    },

    async migrateLearningFromLocalStorage() {
        await this._migrateJsonFromLocalStorage(
            this.META_MIGRATED_LEARNING,
            'mixmaster_learning',
            this.KEY_LEARNING,
            'Modo aprendizado'
        );
    },

    async getLearning() {
        await this.migrateLearningFromLocalStorage();
        return await this.get(this.STORE_KV, this.KEY_LEARNING);
    },

    async saveLearning(data) {
        await this.set(this.STORE_KV, this.KEY_LEARNING, data);
    },

    async migrateGlobalShortcutFromLocalStorage() {
        await this._migrateJsonFromLocalStorage(
            this.META_MIGRATED_GLOBAL_SHORTCUT,
            'mixmaster_global_shortcut',
            this.KEY_GLOBAL_SHORTCUT,
            'Preferência de atalho global'
        );
    },

    async getGlobalShortcutEnabled() {
        await this.migrateGlobalShortcutFromLocalStorage();
        const val = await this.get(this.STORE_KV, this.KEY_GLOBAL_SHORTCUT);
        return val;
    },

    async saveGlobalShortcutEnabled(enabled) {
        await this.set(this.STORE_KV, this.KEY_GLOBAL_SHORTCUT, enabled);
    },

    emptyLearnedTransitionsData() {
        return { version: 1, entries: {} };
    },

    // Transições aprendidas (print do editor de crossfade + trecho de áudio
    // de uma transição real que o usuário gostou) — ver
    // js/learned-transitions.js. Feature nova, sem dado legado em
    // localStorage pra migrar (mesmo caso de manual_track_overrides acima).
    // Cada instalação nova do app começa vazia; viaja entre computadores
    // pelo backup (js/backup.js), junto com playlists/atalhos/etc.
    async getLearnedTransitions() {
        const data = await this.get(this.STORE_KV, this.KEY_LEARNED_TRANSITIONS);
        return (data && typeof data === 'object' && data.entries) ? data : this.emptyLearnedTransitionsData();
    },

    async saveLearnedTransitions(data) {
        await this.set(this.STORE_KV, this.KEY_LEARNED_TRANSITIONS, data);
    }
};
