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
    KEY_SHORTCUTS: 'shortcuts',
    KEY_LEARNING: 'learning',
    KEY_GLOBAL_SHORTCUT: 'global_shortcut_enabled',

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

            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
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
        });
    },

    async remove(storeName, key) {
        const db = await this._openDB();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(storeName, 'readwrite');
            tx.objectStore(storeName).delete(key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    },

    async _migrateJsonFromLocalStorage(metaKey, localKey, idbKey, label) {
        const migrated = await this.get(this.STORE_META, metaKey);
        if (migrated) return;

        try {
            const raw = localStorage.getItem(localKey);
            if (raw != null) {
                const data = JSON.parse(raw);
                await this.set(this.STORE_KV, idbKey, data);
                localStorage.removeItem(localKey);
                MixMaster.Logger?.info('storage', `${label} migrado do localStorage para IndexedDB`);
            }
        } catch (err) {
            MixMaster.Logger?.error('storage', `Falha na migração de ${label}`, err, true);
            throw err;
        }

        await this.set(this.STORE_META, metaKey, Date.now());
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
    }
};
