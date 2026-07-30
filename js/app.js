// ============================================================
// MixMaster DJ — Main Application (app.js)
// Inicializa e integra todos os módulos do sistema
// ============================================================
window.MixMaster = window.MixMaster || {};

MixMaster.App = class App {
    constructor() {
        this.engine = null;
        this.deckA = null;
        this.deckB = null;
        this.mixer = null;
        this.effects = null;
        this.waveform = null;
        this.ui = null;
        this.library = null;
        this.playlists = null;
        this.automix = null;
        this.assistant = null;
        this.learning = null;
        this.isInitialized = false;
    }

    async init() {
        console.log('%c🎧 MixMaster DJ — Iniciando...', 'color: #00d4ff; font-size: 16px; font-weight: bold;');

        try {
            // 1. Motor de áudio e decks
            this.engine = new MixMaster.AudioEngine();
            await this.engine.init();
            await this.engine.resume();

            this.deckA = new MixMaster.Deck(this.engine, 'A');
            this.deckB = new MixMaster.Deck(this.engine, 'B');

            this.mixer = new MixMaster.Mixer(this.engine);
            this.mixer.registerDeck('A', this.deckA.chain);
            this.mixer.registerDeck('B', this.deckB.chain);
            this.mixer.setCrossfader(50);

            this.effects = new MixMaster.Effects(this.engine);
            this.effects.registerDeck('A', this.deckA.chain);
            this.effects.registerDeck('B', this.deckB.chain);
            this.effects.initEffects('A');
            this.effects.initEffects('B');

            this.waveform = new MixMaster.WaveformRenderer();
            this.waveform.init(
                document.getElementById('waveform-overview-a'),
                document.getElementById('waveform-overview-b'),
                document.getElementById('waveform-detail-a'),
                document.getElementById('waveform-detail-b')
            );
            this.waveform.startAnimation();

            // 2. UI PRIMEIRO — garante que botões funcionem imediatamente
            this.ui = new MixMaster.UI(this);
            this.ui.init();
            this.ui.startUpdateLoop();

            // 3. Módulos auxiliares (leves)
            this.assistant = new MixMaster.DJAssistant(this);
            this.learning = new MixMaster.LearningMode(this);
            await this.learning.init();

            this.library = new MixMaster.Library(this);
            this.library.init();

            this.trackMarkers = new MixMaster.TrackMarkers(this);
            await this.trackMarkers.init();
            this._bindMarkerPersistence();

            this.shortcuts = new MixMaster.Shortcuts(this);
            await this.shortcuts.initUI();

            this.backup = new MixMaster.Backup(this);
            this.backup.initUI();

            this.automix = new MixMaster.AutomixEngine(this);
            this.automix.init();

            this._bindDeckEvents();
            this._bindSettings();

            window.MixMaster.app = this;
            this.isInitialized = true;

            console.log('%c🎧 MixMaster DJ — Pronto!',
                'color: #00ff88; font-size: 14px; font-weight: bold;');

            MixMaster.Utils.showNotification(
                window.electronAPI?.isDesktop
                    ? '🎧 MixMaster DJ pronto! Crie playlists e comece a mixar.'
                    : '🎧 MixMaster DJ pronto!',
                'success', 4000
            );

            // 4. Playlists em background (não bloqueia a UI)
            this.playlists = new MixMaster.PlaylistManager(this);
            await this.playlists.init().catch(err => {
                console.warn('Playlists init:', err);
            });

            this.spotify = new MixMaster.SpotifyManager(this);
            await this.spotify.init().catch(err => {
                console.warn('Spotify init:', err);
            });

        } catch (error) {
            console.error('❌ Erro ao inicializar MixMaster DJ:', error);
            MixMaster.Utils.showNotification(
                'Erro ao inicializar: ' + error.message,
                'error', 10000
            );
        }
    }

    _bindMarkerPersistence() {
        if (!this.trackMarkers) return;
        this.trackMarkers.bindDeck(this.deckA, 'A');
        this.trackMarkers.bindDeck(this.deckB, 'B');
    }

    _bindDeckEvents() {
        ['A', 'B'].forEach(id => {
            const deck = id === 'A' ? this.deckA : this.deckB;
            if (!deck) return;
            deck.on('ended', () => {
                if (this.automix?.enabled && this.automix.activeDeck === id) {
                    this.automix.skipToNext();
                }
            });
        });
    }

    _bindSettings() {
        const quantizeSelect = document.getElementById('setting-quantize');
        if (quantizeSelect) {
            quantizeSelect.addEventListener('change', () => {
                MixMaster.Utils.showNotification(`Quantização: ${quantizeSelect.value}`, 'info');
            });
        }

        const aiLevelSelect = document.getElementById('setting-ai-level');
        if (aiLevelSelect) {
            aiLevelSelect.addEventListener('change', () => {
                if (this.assistant) {
                    this.assistant.setLevel(aiLevelSelect.value);
                    MixMaster.Utils.showNotification(`IA: ${aiLevelSelect.value}`, 'info');
                }
            });
        }

        const crossfadeDefault = document.getElementById('setting-crossfade-default');
        if (crossfadeDefault) {
            crossfadeDefault.addEventListener('change', () => {
                const val = parseInt(crossfadeDefault.value);
                if (this.automix) this.automix.crossfadeDuration = val;
                const slider = document.getElementById('crossfade-duration');
                if (slider) slider.value = val;
                const label = document.getElementById('crossfade-duration-label');
                if (label) label.textContent = `${val}s`;
            });
        }

        const transitionDefault = document.getElementById('setting-transition-default');
        if (transitionDefault) {
            transitionDefault.addEventListener('change', () => {
                if (this.automix) this.automix.transitionMode = transitionDefault.value;
                const modeSelect = document.getElementById('transition-mode');
                if (modeSelect) modeSelect.value = transitionDefault.value;
            });
        }
    }
};

document.addEventListener('DOMContentLoaded', async () => {
    if (window.electronAPI?.isDesktop) {
        document.body.classList.add('is-desktop');
    }

    const app = new MixMaster.App();
    try {
        await app.init();
        setTimeout(() => window.dispatchEvent(new Event('resize')), 150);
    } catch (error) {
        console.error('Erro na inicialização:', error);
    }
});
