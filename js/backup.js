// ============================================================
// MixMaster DJ — Backup Export/Import (backup.js)
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.Backup = class Backup {
    constructor(app) {
        this.app = app;
        this.version = 2;
        this.busy = false;
    }

    validateBackup(data) {
        if (!data || typeof data !== 'object') return { ok: false, error: 'Arquivo inválido' };
        if (data.version !== 1 && data.version !== 2) {
            return { ok: false, error: `Versão incompatível: ${data.version}` };
        }
        const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
        const validId = v => Number.isSafeInteger(v) && v > 0;
        const safe = (value, depth = 0) => {
            if (depth > 32) return false;
            if (typeof value === 'number') return Number.isFinite(value);
            if (!value || typeof value !== 'object') return true;
            if (Array.isArray(value)) return value.length <= 100000 && value.every(v => safe(v, depth + 1));
            return Object.entries(value).every(([key, v]) => !['__proto__', 'constructor', 'prototype'].includes(key) && safe(v, depth + 1));
        };
        if (!safe(data)) return { ok: false, error: 'Dados inválidos ou inseguros' };
        const p = data.playlists;
        if (!record(p) || !Array.isArray(p.playlists) || !Array.isArray(p.tracks)) return { ok: false, error: 'Estrutura de playlists inválida' };
        if (p.nextId != null && !validId(p.nextId)) return { ok: false, error: 'Contador de IDs inválido' };
        const trackIds = new Set();
        for (const t of p.tracks) {
            if (!record(t) || !validId(t.id) || trackIds.has(t.id) || typeof t.fullName !== 'string') return { ok: false, error: 'Faixa inválida ou ID duplicado' };
            trackIds.add(t.id);
            if (t.name != null && typeof t.name !== 'string') return { ok: false, error: 'Nome de faixa inválido' };
            if (t.keyConfidence != null && !Number.isFinite(t.keyConfidence)) return { ok: false, error: 'Confiança de tonalidade inválida' };
            if (t.filePath != null && typeof t.filePath !== 'string') return { ok: false, error: 'Caminho inválido' };
            if (t.key != null && !/^(--|(?:[1-9]|1[0-2])[AB])$/.test(t.key)) return { ok: false, error: 'Tom inválido' };
            if (['bpm', 'duration', 'energy', 'introBpm', 'outroBpm'].some(k => t[k] != null && (typeof t[k] !== 'number' || t[k] < 0))) return { ok: false, error: 'Metadados inválidos' };
            if (t.embedding != null && (!Array.isArray(t.embedding) || !t.embedding.every(Number.isFinite))) return { ok: false, error: 'Embedding inválido' };
        }
        const playlistIds = new Set();
        for (const pl of p.playlists) {
            if (!record(pl) || !validId(pl.id) || playlistIds.has(pl.id) || typeof pl.name !== 'string' || !Array.isArray(pl.trackIds) || pl.trackIds.some(id => !trackIds.has(id))) return { ok: false, error: 'Playlist inválida ou faixa ausente' };
            playlistIds.add(pl.id);
            if (pl.coverUrl != null && typeof pl.coverUrl !== 'string') return { ok: false, error: 'Capa inválida' };
            if (pl.color != null && !/^#(?:[a-f0-9]{3}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(pl.color)) return { ok: false, error: 'Cor inválida' };
            if (pl.addedAt != null && (!record(pl.addedAt) || Object.values(pl.addedAt).some(t => !Number.isFinite(t)))) return { ok: false, error: 'Datas de adição inválidas' };
            if (pl.defaultOrder != null && (!Array.isArray(pl.defaultOrder) || pl.defaultOrder.some(id => !trackIds.has(id)))) return { ok: false, error: 'Ordem de playlist inválida' };
            if (pl.transitions != null && !record(pl.transitions)) return { ok: false, error: 'Transições inválidas' };
            for (const [key, config] of Object.entries(pl.transitions || {})) if (!/^\d+::\d+$/.test(key) || key.split('::').some(id => !trackIds.has(Number(id))) || !record(config)) return { ok: false, error: 'Transição inválida' };
        }
        if (p.activePlaylistId != null && !playlistIds.has(p.activePlaylistId)) return { ok: false, error: 'Playlist ativa inexistente' };
        for (const t of p.tracks) if (t.localTrackId != null && !trackIds.has(t.localTrackId)) return { ok: false, error: 'Referência local inválida' };
        for (const field of ['markers', 'manualOverrides', 'shortcuts', 'learning', 'learnedTransitions', 'spotifyCache']) if (data[field] != null && !record(data[field])) return { ok: false, error: `Dados inválidos: ${field}` };
        if (data.history != null && (!Array.isArray(data.history) || data.history.some(t => !record(t) || typeof t.name !== 'string'))) return { ok: false, error: 'Histórico inválido' };
        if (data.shortcuts?.bindings != null) {
            if (!record(data.shortcuts.bindings)) return { ok: false, error: 'Atalhos inválidos' };
            for (const binding of Object.values(data.shortcuts.bindings)) if (!record(binding) || typeof binding.key !== 'string' || (binding.modifiers != null && (!Array.isArray(binding.modifiers) || binding.modifiers.some(m => !['ctrl', 'alt', 'shift', 'meta'].includes(m))))) return { ok: false, error: 'Atalho inválido' };
        }
        if (data.shortcuts?.globalEnabled != null && typeof data.shortcuts.globalEnabled !== 'boolean') return { ok: false, error: 'Preferência de atalho inválida' };
        if (data.learning?.lessons != null && (!record(data.learning.lessons) || Object.values(data.learning.lessons).some(lesson => !record(lesson) || typeof lesson.completed !== 'boolean' || !Number.isFinite(lesson.score)))) return { ok: false, error: 'Progresso de aprendizado inválido' };
        if (data.learning?.score != null && !Number.isFinite(data.learning.score)) return { ok: false, error: 'Pontuação inválida' };
        if (data.learnedTransitions && !record(data.learnedTransitions.entries)) return { ok: false, error: 'Transições aprendidas inválidas' };
        for (const entry of Object.values(data.learnedTransitions?.entries || {})) {
            if (!record(entry) || typeof entry.id !== 'string' || !/^[\w-]+$/.test(entry.id)) return { ok: false, error: 'Exemplo de transição inválido' };
            if (entry.curves?.volume && ['out', 'in'].some(side => !Array.isArray(entry.curves.volume[side]) || entry.curves.volume[side].some(v => !Number.isFinite(v) || v < 0 || v > 1))) return { ok: false, error: 'Curva de transição inválida' };
        }
        for (const markers of Object.values(data.markers || {})) if (!record(markers) || (markers.hotCues != null && (!Array.isArray(markers.hotCues) || markers.hotCues.length > 8 || markers.hotCues.some(c => c != null && (!record(c) || !Number.isFinite(c.time) || c.time < 0))))) return { ok: false, error: 'Marcadores inválidos' };
        for (const markers of Object.values(data.markers || {})) if (['cuePoint', 'loopIn', 'loopOut'].some(k => markers[k] != null && (!Number.isFinite(markers[k]) || markers[k] < 0))) return { ok: false, error: 'Posição de marcador inválida' };
        for (const override of Object.values(data.manualOverrides || {})) if (!record(override) || (override.bpm != null && (!Number.isFinite(override.bpm) || override.bpm <= 0)) || (override.key != null && !/^(?:[1-9]|1[0-2])[AB]$/.test(override.key))) return { ok: false, error: 'Correção manual inválida' };
        return { ok: true };
    }

    async buildBackupData() {
        const s = MixMaster.Storage;
        await Promise.all([
            this.app.playlists?.flushStorage?.(), this.app.trackMarkers?.flushStorage?.(),
            this.app.shortcuts?.flushStorage?.(), this.app.learning?.flushStorage?.()
        ]);
        const [playlists, learning, markers, bindings, globalEnabled, learnedTransitions, manualOverrides] = await Promise.all([
            s.getPlaylistsData(), s.getLearning(), s.getTrackMarkers(), s.getShortcuts(),
            s.getGlobalShortcutEnabled(), s.getLearnedTransitions(), s.getManualTrackOverrides()
        ]);
        return {
            version: this.version, exportedAt: new Date().toISOString(), playlists,
            spotifyCache: this.app.spotify?.getCacheSnapshot?.() || null,
            history: this.app.library?.getHistory() || [], markers,
            shortcuts: bindings ? { bindings, globalEnabled: globalEnabled ?? false } : this.app.shortcuts?.exportAll() || null,
            learning, learnedTransitions, manualOverrides
        };
    }

    async exportBackup() {
        try {
        const data = await this.buildBackupData();
        const json = JSON.stringify(data, null, 2);
        const filename = `mixmaster-backup-${new Date().toISOString().slice(0, 10)}.json`;

        if (window.electronAPI?.saveBackupFile) {
            const result = await window.electronAPI.saveBackupFile(json, filename);
            if (result?.ok) {
                MixMaster.Utils.showNotification('Backup exportado com sucesso', 'success');
            } else if (!result?.canceled) {
                MixMaster.Utils.showNotification('Erro ao exportar backup', 'error');
            }
            return;
        }

        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
        MixMaster.Utils.showNotification('Backup exportado com sucesso', 'success');
        } catch (error) {
            MixMaster.Logger.error('backup', 'Falha na exportação', error);
            MixMaster.Utils.showNotification(`Backup não exportado: ${error.message}`, 'error');
        }
    }

    async importBackup(file, mode = 'replace') {
        if (this.busy) return false;
        this.busy = true;
        try {
            if (!['replace', 'merge'].includes(mode)) throw new Error('Modo de importação inválido');
            const data = JSON.parse(await file.text());
            const validation = this.validateBackup(data);
            if (!validation.ok) throw new Error(validation.error);
            const snapshot = await this.buildBackupData();
            if (mode === 'replace') await MixMaster.Storage.savePreImportBackup(snapshot);
            await this._applyBackup(data, mode, snapshot);
            MixMaster.Utils.showNotification('Backup importado com sucesso', 'success');
            return true;
        } catch (err) {
            MixMaster.Logger.error('backup', 'Falha na importação', err);
            MixMaster.Utils.showNotification(`Backup não importado: ${err.message}`, 'error');
            return false;
        } finally { this.busy = false; }
    }

    async _applyBackup(data, mode, snapshot = null) {
        const s = MixMaster.Storage;
        const current = snapshot || await this.buildBackupData();
        const replace = mode === 'replace';
        const playlists = replace ? data.playlists : this._mergePlaylists(current.playlists, data.playlists);
        playlists.nextId = playlists.tracks.concat(playlists.playlists).reduce((n, item) => Math.max(n, item.id + 1), playlists.nextId || 1);
        const mergeObject = field => replace ? (data[field] || {}) : { ...current[field], ...data[field] };
        const markers = mergeObject('markers');
        const manualOverrides = mergeObject('manualOverrides');
        const shortcuts = replace ? data.shortcuts : (current.shortcuts || data.shortcuts);
        const learning = replace ? (data.learning || null) : current.learning;
        const learnedTransitions = replace ? (data.learnedTransitions || s.emptyLearnedTransitionsData()) : {
            version: 1, entries: { ...current.learnedTransitions?.entries, ...data.learnedTransitions?.entries }
        };
        const pm = this.app.playlists;
        const library = this.app.library;
        const history = replace ? (data.history || []) : [...(data.history || []), ...current.history].slice(0, 50);
        if (this.app.spotify?.syncing) throw new Error('Aguarde a sincronização do Spotify terminar');
        // Invalidate asynchronous imports before committing the new snapshot.
        if (pm) { clearTimeout(pm._saveTimer); pm._reloadGeneration = (pm._reloadGeneration || 0) + 1; pm._reloadingAudio = true; }
        if (library) library._revision++;
        MixMaster.embeddingEngine?.cancelPending?.();
        clearTimeout(this.app.trackMarkers?._saveTimer);
        clearTimeout(this.app.shortcuts?._saveTimer);
        clearTimeout(this.app.learning?._saveTimer);
        try {
            await s.setMany({
                [s.KEY_PLAYLISTS]: playlists, [s.KEY_MARKERS]: markers,
                [s.KEY_MANUAL_TRACK_OVERRIDES]: manualOverrides,
                [s.KEY_SHORTCUTS]: shortcuts?.bindings || null,
                [s.KEY_GLOBAL_SHORTCUT]: shortcuts?.globalEnabled ?? false,
                [s.KEY_LEARNING]: learning, [s.KEY_LEARNED_TRANSITIONS]: learnedTransitions,
                [s.KEY_HISTORY]: history
            });
        } catch (error) {
            if (pm) pm._reloadingAudio = false;
            throw error;
        }
        this.app.automix?.clearQueue();
        this.app.deckA?.clear(); this.app.deckB?.clear();
        if (library) {
            library.tracks = []; library.nextId = 1; library.manualOverrides = manualOverrides;
            library.history = history;
            library._renderTrackList(); library._renderHistory();
            const dropZone = document.getElementById('drop-zone');
            if (dropZone) dropZone.style.display = '';
        }
        if (this.app.trackMarkers) this.app.trackMarkers._cache = markers;
        if (pm) {
            pm._reloadingAudio = false;
            await pm._loadMetadataFromStorage(); pm._renderSidebar(); pm._renderActivePlaylist();
        }
        if (this.app.spotify && pm) {
            // Rebuild cache using the remapped IDs instead of applying stale cache IDs.
            this.app.spotify._analysisCache?.clear();
            this.app.spotify.lastSyncAt = data.spotifyCache?.lastSyncAt || null;
            this.app.spotify._computeStats(pm);
            try { await this.app.spotify._saveCache(pm); }
            catch (err) { MixMaster.Logger.warn('backup', 'Não foi possível atualizar o cache Spotify', err); }
            this.app.spotify._updateUI();
        }
        if (this.app.learning) { await this.app.learning._loadProgress(); this.app.learning._updateProgress(); }
        if (this.app.shortcuts) {
            this.app.shortcuts.globalEnabled = false;
            await this.app.shortcuts._loadFromStorage(); this.app.shortcuts._renderSettingsList();
            this.app.shortcuts._syncGlobalShortcut();
        }
        await MixMaster.LearnedTransitions?.reload?.();
        if (pm) await pm._reloadAudioFromDisk();
    }

    _mergePlaylists(current, incoming) {
        const tracks = (current.tracks || []).map(t => ({ ...t }));
        const playlists = (current.playlists || []).map(p => ({ ...p }));
        let nextId = tracks.concat(playlists).reduce((n, item) => Math.max(n, item.id + 1), current.nextId || 1);
        const identity = t => t.spotifyId ? `spotify:${t.spotifyId}` : t.filePath ? `path:${t.filePath.replace(/\\/g, '/').toLowerCase()}` : `name:${t.fullName}`;
        const byIdentity = new Map(tracks.map(t => [identity(t), t]));
        const trackIds = new Map();
        const added = [];
        for (const t of incoming.tracks || []) {
            let target = byIdentity.get(identity(t));
            if (!target) {
                target = { ...t, id: nextId++ }; tracks.push(target); added.push(target); byIdentity.set(identity(t), target);
            }
            trackIds.set(t.id, target.id);
        }
        for (const t of added) if (t.localTrackId != null) t.localTrackId = trackIds.get(t.localTrackId) ?? null;
        const playlistIds = new Map();
        for (const pl of incoming.playlists || []) {
            const newId = nextId++;
            playlistIds.set(pl.id, newId);
            const transitions = {};
            for (const [key, config] of Object.entries(pl.transitions || {})) {
                const [from, to] = key.split('::').map(Number).map(t => trackIds.get(t));
                if (from != null && to != null) transitions[`${from}::${to}`] = { ...config };
            }
            const addedAt = {};
            for (const [key, value] of Object.entries(pl.addedAt || {})) if (trackIds.has(Number(key))) addedAt[trackIds.get(Number(key))] = value;
            playlists.push({ ...pl, id: newId, trackIds: [...new Set(pl.trackIds.map(t => trackIds.get(t)))],
                defaultOrder: [...new Set((pl.defaultOrder || pl.trackIds).map(t => trackIds.get(t)))], transitions, addedAt });
        }
        return { playlists, tracks, nextId, activePlaylistId: current.activePlaylistId ?? playlistIds.get(incoming.activePlaylistId) ?? playlists[0]?.id ?? null };
    }

    initUI() {
        const exportBtn = document.getElementById('btn-export-backup');
        const importBtn = document.getElementById('btn-import-backup');
        const fileInput = document.getElementById('backup-file-input');

        if (exportBtn) {
            exportBtn.addEventListener('click', () => this.exportBackup());
        }

        if (importBtn && fileInput) {
            importBtn.addEventListener('click', () => fileInput.click());
            fileInput.addEventListener('change', async (e) => {
                const file = e.target.files[0];
                if (!file) return;
                const replace = confirm(
                    'Substituir todos os dados?\n\nOK = Substituir tudo\nCancelar = Mesclar playlists'
                );
                try { await this.importBackup(file, replace ? 'replace' : 'merge'); }
                finally { fileInput.value = ''; }
            });
        }
    }
};

