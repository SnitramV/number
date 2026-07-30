// ============================================================
// MixMaster DJ — Backup Export/Import (backup.js)
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.Backup = class Backup {
    constructor(app) {
        this.app = app;
        this.version = 2;
    }

    validateBackup(data) {
        if (!data || typeof data !== 'object') return { ok: false, error: 'Arquivo inválido' };
        if (data.version !== 1 && data.version !== 2) {
            return { ok: false, error: `Versão incompatível: ${data.version}` };
        }
        if (!data.playlists) return { ok: false, error: 'Backup sem dados de playlists' };
        return { ok: true };
    }

    async buildBackupData() {
        let playlists = MixMaster.Storage.emptyPlaylistsData();
        try {
            if (this.app.playlists) {
                await this.app.playlists.flushStorage?.();
            }
            playlists = await MixMaster.Storage.getPlaylistsData();
        } catch (err) {
            MixMaster.Logger.warn('backup', 'Não foi possível ler playlists do IndexedDB', err);
        }

        let learning = null;
        try {
            learning = await MixMaster.Storage.getLearning();
        } catch (err) {
            MixMaster.Logger.warn('backup', 'Não foi possível ler progresso do modo aprendizado', err);
        }

        let markers = {};
        try {
            if (this.app.trackMarkers?.exportAll) {
                markers = await this.app.trackMarkers.exportAll();
            } else {
                markers = await MixMaster.Storage.getTrackMarkers();
            }
        } catch (err) {
            MixMaster.Logger.warn('backup', 'Não foi possível ler track markers', err);
        }

        let shortcuts = null;
        try {
            if (this.app.shortcuts?.flushStorage) {
                await this.app.shortcuts.flushStorage();
            }
            const bindings = await MixMaster.Storage.getShortcuts();
            const globalEnabled = await MixMaster.Storage.getGlobalShortcutEnabled();
            if (bindings) {
                shortcuts = { bindings, globalEnabled: globalEnabled ?? true };
            } else if (this.app.shortcuts) {
                shortcuts = this.app.shortcuts.exportAll();
            }
        } catch (err) {
            MixMaster.Logger.warn('backup', 'Não foi possível ler atalhos', err);
            if (this.app.shortcuts) shortcuts = this.app.shortcuts.exportAll();
        }

        const spotifyCache = this.app.spotify?.getCacheSnapshot?.() || null;

        return {
            version: this.version,
            exportedAt: new Date().toISOString(),
            playlists,
            spotifyCache,
            history: this.app.library?.getHistory() || [],
            markers,
            shortcuts,
            learning
        };
    }

    async exportBackup() {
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
    }

    async importBackup(file, mode = 'replace') {
        const text = await file.text();
        let data;
        try {
            data = JSON.parse(text);
        } catch (err) {
            MixMaster.Logger.error('backup', 'Arquivo JSON inválido', err);
            MixMaster.Utils.showNotification('Arquivo JSON inválido', 'error');
            return false;
        }

        const validation = this.validateBackup(data);
        if (!validation.ok) {
            MixMaster.Utils.showNotification(validation.error, 'error');
            return false;
        }

        if (mode === 'replace') {
            try {
                const snapshot = await this.buildBackupData();
                await MixMaster.Storage.savePreImportBackup(snapshot);
            } catch (err) {
                MixMaster.Logger.warn(
                    'backup',
                    'Não foi possível guardar cópia de segurança antes da importação',
                    err,
                    true
                );
            }
        }

        await this._applyBackup(data, mode);
        MixMaster.Utils.showNotification('Backup importado com sucesso', 'success');
        return true;
    }

    async _applyBackup(data, mode) {
        if (mode === 'replace') {
            await MixMaster.Storage.savePlaylistsData(data.playlists);
            if (data.markers) {
                if (this.app.trackMarkers?.importAll) {
                    await this.app.trackMarkers.importAll(data.markers, true);
                } else {
                    await MixMaster.Storage.saveTrackMarkers(data.markers);
                }
            }
            if (data.shortcuts) {
                if (this.app.shortcuts?.importAll) {
                    this.app.shortcuts.importAll(data.shortcuts, true);
                    await this.app.shortcuts.flushStorage?.();
                } else {
                    if (data.shortcuts.bindings) {
                        await MixMaster.Storage.saveShortcuts(data.shortcuts.bindings);
                    }
                    if (data.shortcuts.globalEnabled != null) {
                        await MixMaster.Storage.saveGlobalShortcutEnabled(data.shortcuts.globalEnabled);
                    }
                }
            }
            if (data.learning) {
                await MixMaster.Storage.saveLearning(data.learning);
            }
            if (this.app.library) {
                this.app.library.history = data.history || [];
                this.app.library._renderHistory();
            }
            if (data.spotifyCache && this.app.spotify && this.app.playlists) {
                this.app.spotify.applyCacheFromBackup(data.spotifyCache, this.app.playlists);
                if (window.electronAPI?.spotify?.cacheSave) {
                    window.electronAPI.spotify.cacheSave(data.spotifyCache).catch(err => {
                        MixMaster.Logger.warn('backup', 'Falha ao salvar cache Spotify após importação', err);
                    });
                }
            }
        } else {
            let current = MixMaster.Storage.emptyPlaylistsData();
            try {
                current = await MixMaster.Storage.getPlaylistsData();
            } catch (err) {
                MixMaster.Logger.warn('backup', 'Não foi possível ler playlists atuais para mesclagem', err);
            }
            const merged = this._mergePlaylists(current, data.playlists);
            await MixMaster.Storage.savePlaylistsData(merged);
            if (data.markers) {
                if (this.app.trackMarkers?.importAll) {
                    await this.app.trackMarkers.importAll(data.markers, false);
                } else {
                    const existing = await MixMaster.Storage.getTrackMarkers();
                    await MixMaster.Storage.saveTrackMarkers({ ...existing, ...data.markers });
                }
            }
            if (data.shortcuts) {
                this.app.shortcuts?.importAll(data.shortcuts, false);
                await this.app.shortcuts?.flushStorage?.();
            }
            if (data.history?.length && this.app.library) {
                this.app.library.history = [...data.history, ...this.app.library.history].slice(0, 50);
                this.app.library._renderHistory();
            }
            if (data.spotifyCache && this.app.spotify && this.app.playlists) {
                this.app.spotify.applyCacheFromBackup(data.spotifyCache, this.app.playlists);
            }
        }

        if (this.app.playlists) {
            await this.app.playlists._loadMetadataFromStorage();
            this.app.playlists._renderSidebar();
            this.app.playlists._renderActivePlaylist();
            this.app.playlists._reloadAudioFromDisk().catch(err => {
                MixMaster.Logger.warn('backup', 'Falha ao recarregar áudio após importação', err);
            });
        }

        if (this.app.learning) {
            await this.app.learning._loadProgress?.();
            this.app.learning._updateProgress?.();
        }

        if (this.app.shortcuts) {
            await this.app.shortcuts._loadFromStorage?.();
            this.app.shortcuts._renderSettingsList?.();
            this.app.shortcuts._syncGlobalShortcut?.();
        }
    }

    _mergePlaylists(current, incoming) {
        const trackMap = new Map();
        (current.tracks || []).forEach(t => trackMap.set(t.fullName, t));
        (incoming.tracks || []).forEach(t => {
            if (!trackMap.has(t.fullName)) trackMap.set(t.fullName, t);
        });

        let nextId = Math.max(current.nextId || 1, incoming.nextId || 1);
        const playlists = [...(current.playlists || [])];
        (incoming.playlists || []).forEach(pl => {
            const copy = { ...pl, id: nextId++, trackIds: [...(pl.trackIds || [])] };
            playlists.push(copy);
        });

        return {
            playlists,
            activePlaylistId: current.activePlaylistId || incoming.activePlaylistId,
            nextId,
            tracks: Array.from(trackMap.values())
        };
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
                await this.importBackup(file, replace ? 'replace' : 'merge');
                fileInput.value = '';
            });
        }
    }
};
