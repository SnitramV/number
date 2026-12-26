// ============================================================
// MixMaster DJ — Track Markers Persistence (track-markers.js)
// Hot Cues, Loops e Cue Point por faixa (IndexedDB)
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.TrackMarkers = class TrackMarkers {
    constructor(app) {
        this.app = app;
        this._cache = {};
        this._saveTimer = null;
        this._ready = this._loadFromStorage();
    }

    async init() {
        await this._ready;
    }

    async _loadFromStorage() {
        try {
            this._cache = await MixMaster.Storage.getTrackMarkers();
        } catch (err) {
            MixMaster.Logger.error('markers', 'Erro ao carregar markers', err);
            this._cache = {};
        }
    }

    getTrackKey(trackOrDeck) {
        if (!trackOrDeck) return null;
        if (trackOrDeck.filePath) return trackOrDeck.filePath;
        if (trackOrDeck.fullName) return trackOrDeck.fullName;
        if (trackOrDeck.fileName) return trackOrDeck.fileName;
        return null;
    }

    _readAll() {
        return this._cache;
    }

    _writeAll(data) {
        this._cache = data || {};
        this._scheduleSave();
    }

    _scheduleSave(delay = 300) {
        clearTimeout(this._saveTimer);
        this._saveTimer = setTimeout(() => {
            MixMaster.Storage.saveTrackMarkers(this._cache).catch(err => {
                MixMaster.Logger.error('markers', 'Erro ao salvar markers', err, true);
            });
        }, delay);
    }

    async flushStorage() {
        clearTimeout(this._saveTimer);
        await MixMaster.Storage.saveTrackMarkers(this._cache);
    }

    loadMarkers(key) {
        if (!key) return null;
        return this._cache[key] || null;
    }

    saveMarkers(key, data) {
        if (!key) return;
        this._cache[key] = data;
        this._scheduleSave();
    }

    saveMarkersDebounced(key, data, delay = 300) {
        if (!key) return;
        this._cache[key] = data;
        this._scheduleSave(delay);
    }

    captureFromDeck(deck) {
        const loop = deck._preAutoLoopState || deck;
        return {
            hotCues: deck.hotCues.map(c => c ? { time: c.time, color: c.color } : null),
            loopIn: loop.loopIn,
            loopOut: loop.loopOut,
            loopActive: loop.loopActive,
            loopBeats: loop.loopBeats,
            cuePoint: deck.cuePoint
        };
    }

    applyToDeck(deck, markers) {
        if (!markers) return;
        deck.resetMarkers();
        if (Array.isArray(markers.hotCues)) {
            markers.hotCues.forEach((cue, i) => {
                if (i < 8 && cue) deck.hotCues[i] = { time: cue.time, color: cue.color };
            });
        }
        if (markers.loopIn != null) deck.loopIn = markers.loopIn;
        if (markers.loopOut != null) deck.loopOut = markers.loopOut;
        if (markers.loopActive != null) deck.loopActive = markers.loopActive;
        if (markers.loopBeats != null) deck.loopBeats = markers.loopBeats;
        if (markers.cuePoint != null) deck.cuePoint = markers.cuePoint;
    }

    saveFromDeck(deck) {
        const key = this.getTrackKey(deck);
        if (!key || !deck.buffer) return;
        this.saveMarkersDebounced(key, this.captureFromDeck(deck));
    }

    restoreToDeck(deck, deckId) {
        const key = this.getTrackKey(deck);
        deck.resetMarkers();
        const markers = this.loadMarkers(key);
        if (markers) this.applyToDeck(deck, markers);

        if (this.app.ui) {
            this.app.ui._updateHotCueButtons(deckId);
            this.app.ui._updateLoopButtons(deckId);
        }
        if (this.app.waveform) {
            this.app.waveform.renderOverview(deckId);
        }
    }

    bindDeck(deck, deckId) {
        const persist = () => this.saveFromDeck(deck);
        deck.on('hotCueChange', persist);
        deck.on('loopChange', persist);
        deck.on('cueSet', persist);
    }

    async exportAll() {
        await this._ready;
        await this.flushStorage();
        return { ...this._cache };
    }

    async importAll(data, replace = true) {
        await this._ready;
        if (replace) {
            this._cache = data || {};
        } else {
            this._cache = { ...this._cache, ...(data || {}) };
        }
        await MixMaster.Storage.saveTrackMarkers(this._cache);
    }
};
