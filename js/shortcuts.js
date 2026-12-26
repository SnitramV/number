// ============================================================
// MixMaster DJ — Keyboard Shortcuts (shortcuts.js)
// Mapa central editável com persistência em IndexedDB
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.Shortcuts = class Shortcuts {
    constructor(app) {
        this.app = app;
        this.handlers = new Map();
        this.bindings = JSON.parse(JSON.stringify(MixMaster.Shortcuts.DEFAULT_BINDINGS));
        this.capturingAction = null;
        // Desligado por padrão: isto registra um atalho GLOBAL de verdade
        // (Electron globalShortcut, nível de SO) — enquanto registrado, a
        // tecla escolhida (Espaço, por padrão) é engolida pelo SO inteiro,
        // não só pelo app. Isso incluía o próprio MixMaster com foco: um
        // campo de texto (buscar, renomear playlist, etc.) nunca recebia o
        // espaço digitado, porque o SO já tinha entregado a tecla pro
        // atalho global antes de chegar no input. Com true por padrão, todo
        // usuário novo tinha a barra de espaço quebrada em QUALQUER
        // aplicativo (inclusive fora do MixMaster) assim que abria o app,
        // sem nunca ter pedido isso — agora é opt-in via Configurações.
        this.globalEnabled = false;
        this._saveTimer = null;
        this._ready = this._loadFromStorage();
        this._registerDefaultHandlers();
    }

    static DEFAULT_BINDINGS = {
        'deckA.playPause': { key: 'q', modifiers: [], label: 'Play/Pause Deck A', category: 'Deck A' },
        'deckA.cue': { key: 'w', modifiers: [], label: 'Cue Deck A', category: 'Deck A' },
        'deckA.sync': { key: 'e', modifiers: [], label: 'Sync Deck A', category: 'Deck A' },
        'deckA.hotCue1': { key: 'a', modifiers: [], label: 'Hot Cue 1 (A)', category: 'Deck A' },
        'deckA.hotCue2': { key: 's', modifiers: [], label: 'Hot Cue 2 (A)', category: 'Deck A' },
        'deckA.hotCue3': { key: 'd', modifiers: [], label: 'Hot Cue 3 (A)', category: 'Deck A' },
        'deckA.hotCue4': { key: 'f', modifiers: [], label: 'Hot Cue 4 (A)', category: 'Deck A' },
        'deckA.hotCue5': { key: 'z', modifiers: [], label: 'Hot Cue 5 (A)', category: 'Deck A' },
        'deckA.hotCue6': { key: 'x', modifiers: [], label: 'Hot Cue 6 (A)', category: 'Deck A' },
        'deckA.hotCue7': { key: 'c', modifiers: [], label: 'Hot Cue 7 (A)', category: 'Deck A' },
        'deckA.hotCue8': { key: 'v', modifiers: [], label: 'Hot Cue 8 (A)', category: 'Deck A' },
        'deckA.loopIn': { key: 'r', modifiers: [], label: 'Loop In (A)', category: 'Deck A' },
        'deckA.loopOut': { key: 't', modifiers: [], label: 'Loop Out (A)', category: 'Deck A' },
        'deckA.loop0.5': { key: '1', modifiers: [], label: 'Loop 0.5 beat (A)', category: 'Deck A' },
        'deckA.loop1': { key: '2', modifiers: [], label: 'Loop 1 beat (A)', category: 'Deck A' },
        'deckA.loop2': { key: '3', modifiers: [], label: 'Loop 2 beats (A)', category: 'Deck A' },
        'deckA.loop4': { key: '4', modifiers: [], label: 'Loop 4 beats (A)', category: 'Deck A' },
        'deckA.loop8': { key: '5', modifiers: [], label: 'Loop 8 beats (A)', category: 'Deck A' },
        'deckA.loop16': { key: '6', modifiers: [], label: 'Loop 16 beats (A)', category: 'Deck A' },
        'deckB.playPause': { key: 'u', modifiers: [], label: 'Play/Pause Deck B', category: 'Deck B' },
        'deckB.cue': { key: 'i', modifiers: [], label: 'Cue Deck B', category: 'Deck B' },
        'deckB.sync': { key: 'o', modifiers: [], label: 'Sync Deck B', category: 'Deck B' },
        'deckB.hotCue1': { key: 'h', modifiers: [], label: 'Hot Cue 1 (B)', category: 'Deck B' },
        'deckB.hotCue2': { key: 'j', modifiers: [], label: 'Hot Cue 2 (B)', category: 'Deck B' },
        'deckB.hotCue3': { key: 'k', modifiers: [], label: 'Hot Cue 3 (B)', category: 'Deck B' },
        'deckB.hotCue4': { key: 'l', modifiers: [], label: 'Hot Cue 4 (B)', category: 'Deck B' },
        'deckB.hotCue5': { key: 'b', modifiers: [], label: 'Hot Cue 5 (B)', category: 'Deck B' },
        'deckB.hotCue6': { key: 'n', modifiers: [], label: 'Hot Cue 6 (B)', category: 'Deck B' },
        'deckB.hotCue7': { key: 'm', modifiers: [], label: 'Hot Cue 7 (B)', category: 'Deck B' },
        'deckB.hotCue8': { key: ',', modifiers: [], label: 'Hot Cue 8 (B)', category: 'Deck B' },
        'deckB.loopIn': { key: 'y', modifiers: [], label: 'Loop In (B)', category: 'Deck B' },
        'deckB.loopOut': { key: 'p', modifiers: [], label: 'Loop Out (B)', category: 'Deck B' },
        'deckB.loop0.5': { key: '7', modifiers: [], label: 'Loop 0.5 beat (B)', category: 'Deck B' },
        'deckB.loop1': { key: '8', modifiers: [], label: 'Loop 1 beat (B)', category: 'Deck B' },
        'deckB.loop2': { key: '9', modifiers: [], label: 'Loop 2 beats (B)', category: 'Deck B' },
        'deckB.loop4': { key: '0', modifiers: [], label: 'Loop 4 beats (B)', category: 'Deck B' },
        'deckB.loop8': { key: '-', modifiers: [], label: 'Loop 8 beats (B)', category: 'Deck B' },
        'deckB.loop16': { key: '=', modifiers: [], label: 'Loop 16 beats (B)', category: 'Deck B' },
        'global.playPauseActive': { key: ' ', modifiers: [], label: 'Play/Pause deck ativo', category: 'Geral' },
        'global.crossfaderCenter': { key: 'Home', modifiers: [], label: 'Crossfader centro', category: 'Geral' },
        'global.crossfaderLeft': { key: 'ArrowLeft', modifiers: [], label: 'Crossfader esquerda', category: 'Geral' },
        'global.crossfaderRight': { key: 'ArrowRight', modifiers: [], label: 'Crossfader direita', category: 'Geral' },
        'global.toggleMode': { key: 'Tab', modifiers: [], label: 'Alternar modo', category: 'Geral' },
        'global.showShortcuts': { key: '?', modifiers: [], label: 'Mostrar atalhos', category: 'Geral' }
    };

    async _loadFromStorage() {
        const defaults = MixMaster.Shortcuts.DEFAULT_BINDINGS;
        try {
            const saved = await MixMaster.Storage.getShortcuts();
            this.bindings = {};
            for (const [action, def] of Object.entries(defaults)) {
                this.bindings[action] = { ...def, ...(saved?.[action] || {}) };
            }

            const globalEnabled = await MixMaster.Storage.getGlobalShortcutEnabled();
            if (globalEnabled != null) this.globalEnabled = globalEnabled;
        } catch (err) {
            MixMaster.Logger.error('shortcuts', 'Erro ao carregar atalhos', err);
            this.bindings = JSON.parse(JSON.stringify(defaults));
        }
    }

    _saveBindings() {
        clearTimeout(this._saveTimer);
        this._saveTimer = setTimeout(() => {
            const data = {};
            for (const [action, binding] of Object.entries(this.bindings)) {
                data[action] = { key: binding.key, modifiers: binding.modifiers || [] };
            }
            MixMaster.Storage.saveShortcuts(data).catch(err => {
                MixMaster.Logger.error('shortcuts', 'Erro ao salvar atalhos', err, true);
            });
        }, 150);
    }

    async flushStorage() {
        clearTimeout(this._saveTimer);
        const data = {};
        for (const [action, binding] of Object.entries(this.bindings)) {
            data[action] = { key: binding.key, modifiers: binding.modifiers || [] };
        }
        await MixMaster.Storage.saveShortcuts(data);
        await MixMaster.Storage.saveGlobalShortcutEnabled(this.globalEnabled);
    }

    register(action, handler) {
        this.handlers.set(action, handler);
    }

    getBinding(action) {
        return this.bindings[action] ? { ...this.bindings[action] } : null;
    }

    setBinding(action, key, modifiers = []) {
        if (!this.bindings[action]) return false;
        const conflict = this.findConflict(action, key, modifiers);
        if (conflict) return conflict;
        this.bindings[action].key = key;
        this.bindings[action].modifiers = modifiers;
        this._saveBindings();
        this._syncGlobalShortcut();
        return null;
    }

    resetToDefaults() {
        this.bindings = JSON.parse(JSON.stringify(MixMaster.Shortcuts.DEFAULT_BINDINGS));
        this._saveBindings();
        this._syncGlobalShortcut();
    }

    findConflict(excludeAction, key, modifiers = []) {
        for (const [action, binding] of Object.entries(this.bindings)) {
            if (action === excludeAction) continue;
            if (this._keysMatch(binding.key, key) && this._modifiersMatch(binding.modifiers, modifiers)) {
                return action;
            }
        }
        return null;
    }

    formatBinding(binding) {
        if (!binding) return '—';
        const parts = [];
        (binding.modifiers || []).forEach(m => {
            if (m === 'ctrl') parts.push('Ctrl');
            if (m === 'alt') parts.push('Alt');
            if (m === 'shift') parts.push('Shift');
        });
        const key = binding.key === ' ' ? 'Espaço'
            : binding.key === 'ArrowLeft' ? '←'
            : binding.key === 'ArrowRight' ? '→'
            : binding.key === 'Home' ? 'Home'
            : binding.key.length === 1 ? binding.key.toUpperCase()
            : binding.key;
        parts.push(key);
        return parts.join('+');
    }

    _normalizeKey(key) {
        return key.length === 1 ? key.toLowerCase() : key;
    }

    _keysMatch(a, b) {
        return this._normalizeKey(a) === this._normalizeKey(b);
    }

    _modifiersMatch(expected, actual) {
        const exp = expected || [];
        return JSON.stringify(exp.sort()) === JSON.stringify((actual || []).sort());
    }

    _eventModifiers(e) {
        const mods = [];
        if (e.ctrlKey || e.metaKey) mods.push('ctrl');
        if (e.altKey) mods.push('alt');
        if (e.shiftKey) mods.push('shift');
        return mods;
    }

    _bindingMatchesEvent(binding, e) {
        const bindingKey = binding.key.length === 1 ? binding.key.toLowerCase() : binding.key;
        let eventKey = e.key.length === 1 ? e.key.toLowerCase() : e.key;
        if (MixMaster.Utils.isSpaceKey(e) && (bindingKey === ' ' || binding.key === 'Spacebar')) {
            eventKey = ' ';
        }
        if (eventKey !== bindingKey && !(MixMaster.Utils.isSpaceKey(e) && bindingKey === ' ')) return false;

        const expected = binding.modifiers || [];
        const actual = this._eventModifiers(e);
        const expCtrl = expected.includes('ctrl');
        const expAlt = expected.includes('alt');
        const expShift = expected.includes('shift');
        const actCtrl = actual.includes('ctrl');
        const actAlt = actual.includes('alt');
        const actShift = actual.includes('shift');

        return expCtrl === actCtrl && expAlt === actAlt && expShift === actShift;
    }

    handleKeydown(e) {
        if (this.capturingAction) return false;

        for (const [action, binding] of Object.entries(this.bindings)) {
            if (!this._bindingMatchesEvent(binding, e)) continue;
            const handler = this.handlers.get(action);
            if (handler) {
                handler(e);
                return true;
            }
        }
        return false;
    }

    executeAction(action) {
        const handler = this.handlers.get(action);
        if (handler) handler({});
    }

    _registerDefaultHandlers() {
        const ui = () => this.app.ui;
        const deckA = () => this.app.deckA;
        const deckB = () => this.app.deckB;

        this.register('deckA.playPause', () => deckA().buffer && deckA().togglePlay());
        this.register('deckA.cue', () => {
            if (!deckA().buffer) return;
            if (deckA().isPlaying) { deckA().pause(); deckA().setCue(); }
            else deckA().gotoCue();
        });
        this.register('deckA.sync', () => document.getElementById('deck-a-sync')?.click());
        for (let i = 0; i < 8; i++) {
            const idx = i;
            this.register(`deckA.hotCue${idx + 1}`, () => {
                if (!deckA().buffer) return;
                deckA().setHotCue(idx);
                ui()?._updateHotCueButtons('A');
            });
        }
        this.register('deckA.loopIn', () => deckA().buffer && deckA().setLoopIn());
        this.register('deckA.loopOut', () => deckA().buffer && deckA().setLoopOut());
        [0.5, 1, 2, 4, 8, 16].forEach(beats => {
            const key = beats === 0.5 ? '0.5' : String(beats);
            this.register(`deckA.loop${key}`, () => {
                if (deckA().buffer && deckA().bpm) deckA().setAutoLoop(beats);
            });
        });

        this.register('deckB.playPause', () => deckB().buffer && deckB().togglePlay());
        this.register('deckB.cue', () => {
            if (!deckB().buffer) return;
            if (deckB().isPlaying) { deckB().pause(); deckB().setCue(); }
            else deckB().gotoCue();
        });
        this.register('deckB.sync', () => document.getElementById('deck-b-sync')?.click());
        for (let i = 0; i < 8; i++) {
            const idx = i;
            this.register(`deckB.hotCue${idx + 1}`, () => {
                if (!deckB().buffer) return;
                deckB().setHotCue(idx);
                ui()?._updateHotCueButtons('B');
            });
        }
        this.register('deckB.loopIn', () => deckB().buffer && deckB().setLoopIn());
        this.register('deckB.loopOut', () => deckB().buffer && deckB().setLoopOut());
        [0.5, 1, 2, 4, 8, 16].forEach(beats => {
            const key = beats === 0.5 ? '0.5' : String(beats);
            this.register(`deckB.loop${key}`, () => {
                if (deckB().buffer && deckB().bpm) deckB().setAutoLoop(beats);
            });
        });

        this.register('global.playPauseActive', (e) => {
            const live = ui()?._getLiveDeck();
            if (live?.buffer) live.togglePlay();
            return true;
        });

        this.register('global.crossfaderCenter', () => {
            const cf = document.getElementById('crossfader');
            if (cf) { cf.value = 50; this.app.mixer.setCrossfader(50, { manual: true }); }
        });

        this.register('global.crossfaderLeft', (e) => {
            const cf = document.getElementById('crossfader');
            if (cf) { cf.value = Math.max(0, parseInt(cf.value) - 5); this.app.mixer.setCrossfader(parseInt(cf.value), { manual: true }); }
            return true;
        });

        this.register('global.crossfaderRight', (e) => {
            const cf = document.getElementById('crossfader');
            if (cf) { cf.value = Math.min(100, parseInt(cf.value) + 5); this.app.mixer.setCrossfader(parseInt(cf.value), { manual: true }); }
            return true;
        });

        this.register('global.toggleMode', (e) => {
            document.getElementById('btn-mode-toggle')?.click();
            return true;
        });

        this.register('global.showShortcuts', () => {
            document.getElementById('shortcuts-overlay')?.classList.toggle('hidden');
        });

        this._syncGlobalShortcut();
    }

    async initUI() {
        await this._ready;
        this._renderSettingsList();
        this._bindSettingsControls();
        this._bindMenuIPC();
        this._syncGlobalShortcut();
    }

    _bindMenuIPC() {
        if (!window.electronAPI?.onMenuDeckAction) return;
        window.electronAPI.onMenuDeckAction((deck, action) => {
            if (action === 'play') {
                const d = deck === 'A' ? this.app.deckA : this.app.deckB;
                if (d?.buffer) d.togglePlay();
            }
        });
        window.electronAPI.onMenuShowShortcuts?.(() => {
            document.getElementById('shortcuts-overlay')?.classList.remove('hidden');
        });
    }

    _syncGlobalShortcut() {
        if (!window.electronAPI?.setGlobalShortcut) return;
        if (!this.globalEnabled) {
            window.electronAPI.setGlobalShortcut(null);
            return;
        }
        const binding = this.getBinding('global.playPauseActive');
        if (binding) {
            window.electronAPI.setGlobalShortcut({
                key: binding.key,
                modifiers: binding.modifiers || []
            });
        }
        if (!this._globalListenerBound && window.electronAPI.onGlobalShortcutPlayPause) {
            this._globalListenerBound = true;
            window.electronAPI.onGlobalShortcutPlayPause(() => {
                this.executeAction('global.playPauseActive');
            });
        }
    }

    setGlobalEnabled(enabled) {
        this.globalEnabled = enabled;
        MixMaster.Storage.saveGlobalShortcutEnabled(enabled).catch(err => {
            MixMaster.Logger.warn('shortcuts', 'Não foi possível salvar preferência de atalho global', err);
        });
        this._syncGlobalShortcut();
    }

    async loadGlobalEnabled() {
        try {
            const val = await MixMaster.Storage.getGlobalShortcutEnabled();
            if (val != null) this.globalEnabled = val;
        } catch (err) {
            MixMaster.Logger.warn('shortcuts', 'Não foi possível carregar preferência de atalho global', err);
        }
    }

    _renderSettingsList() {
        const list = document.getElementById('shortcuts-settings-list');
        if (!list) return;

        const categories = ['Deck A', 'Deck B', 'Geral'];
        list.innerHTML = '';

        categories.forEach(cat => {
            const group = document.createElement('div');
            group.className = 'shortcuts-settings-group';
            group.innerHTML = `<h4>${cat}</h4>`;

            Object.entries(this.bindings)
                .filter(([, b]) => b.category === cat)
                .forEach(([action, binding]) => {
                    const row = document.createElement('div');
                    row.className = 'shortcut-settings-row';
                    row.innerHTML = `
                        <span class="shortcut-settings-label">${binding.label}</span>
                        <button type="button" class="shortcut-settings-key" data-action="${action}">${this.formatBinding(binding)}</button>
                    `;
                    group.appendChild(row);
                });
            list.appendChild(group);
        });

        list.querySelectorAll('.shortcut-settings-key').forEach(btn => {
            btn.addEventListener('click', () => this._startCapture(btn.dataset.action, btn));
        });
    }

    _bindSettingsControls() {
        const resetBtn = document.getElementById('btn-reset-shortcuts');
        if (resetBtn) {
            resetBtn.addEventListener('click', () => {
                this.resetToDefaults();
                this._renderSettingsList();
                MixMaster.Utils.showNotification('Atalhos restaurados ao padrão', 'info');
            });
        }

        const globalToggle = document.getElementById('setting-global-shortcut');
        if (globalToggle) {
            globalToggle.checked = this.globalEnabled;
            globalToggle.addEventListener('change', () => {
                this.setGlobalEnabled(globalToggle.checked);
            });
        }
    }

    _startCapture(action, btn) {
        this.capturingAction = action;
        btn.classList.add('capturing');
        btn.textContent = 'Pressione uma tecla…';

        const onKey = (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'Escape') {
                cleanup();
                btn.textContent = this.formatBinding(this.getBinding(action));
                return;
            }
            const modifiers = this._eventModifiers(e);
            const conflict = this.setBinding(action, e.key, modifiers);
            cleanup();
            if (conflict) {
                MixMaster.Utils.showNotification(
                    `Conflito com "${this.bindings[conflict].label}"`, 'warning'
                );
                btn.textContent = this.formatBinding(this.getBinding(action));
            } else {
                btn.textContent = this.formatBinding(this.getBinding(action));
                MixMaster.Utils.showNotification('Atalho atualizado', 'success');
            }
        };

        const cleanup = () => {
            this.capturingAction = null;
            btn.classList.remove('capturing');
            window.removeEventListener('keydown', onKey, true);
        };

        window.addEventListener('keydown', onKey, true);
    }

    exportAll() {
        return {
            bindings: Object.fromEntries(
                Object.entries(this.bindings).map(([a, b]) => [a, { key: b.key, modifiers: b.modifiers || [] }])
            ),
            globalEnabled: this.globalEnabled
        };
    }

    importAll(data, replace = true) {
        if (!data?.bindings) return;
        if (replace) {
            for (const [action, binding] of Object.entries(data.bindings)) {
                if (this.bindings[action]) {
                    this.bindings[action].key = binding.key;
                    this.bindings[action].modifiers = binding.modifiers || [];
                }
            }
        }
        if (data.globalEnabled != null) this.globalEnabled = data.globalEnabled;
        this._saveBindings();
        MixMaster.Storage.saveGlobalShortcutEnabled(this.globalEnabled).catch(err => {
            MixMaster.Logger.warn('shortcuts', 'Erro ao salvar preferência global após importação', err);
        });
        this._syncGlobalShortcut();
        this._renderSettingsList();
        const toggle = document.getElementById('setting-global-shortcut');
        if (toggle) toggle.checked = this.globalEnabled;
    }
};
